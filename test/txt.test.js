'use strict';

/**
 * txt 分章回归用例。
 * 只用 Node 自带的 node:test 与 assert，不引入任何测试框架：
 *   npm test
 * 覆盖历史上真实踩过的坑：伪标题、零正文章节、单章文件、孤立命中、
 * 兜底切段丢尾部、书首目录块，以及解析缓存与分章结果的一致性。
 */

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const iconv = require('iconv-lite');

const { openTxt } = require('../src/main/books/txt.js');
const { BookCache } = require('../src/main/cache.js');

const roots = [];

/** 建一个临时目录，测试结束统一删掉 */
function tmpDir(tag) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `fishreader-${tag}-`));
  roots.push(dir);
  return dir;
}

/** 以指定编码写一个 txt，返回绝对路径 */
function makeTxt(content, { encoding = 'utf8', name = 'book.txt', dir } = {}) {
  const base = dir || tmpDir('txt');
  const file = path.join(base, name);
  if (encoding === 'utf8') fs.writeFileSync(file, content, 'utf8');
  else fs.writeFileSync(file, iconv.encode(content, encoding));
  return file;
}

/** 生成不含任何章节标题的平铺长文本 */
function plainText(chars) {
  const line = '他抬起头，看见窗外的雨还在下，街灯把水洼照成一片模糊的光。';
  const lines = [];
  let total = 0;
  while (total < chars) {
    lines.push(line);
    total += line.length + 1;
  }
  return lines.join('\n');
}

const titles = (book) => book.pages.map((p) => p.title);

after(() => {
  for (const dir of roots) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* 临时目录清理失败不影响结论 */
    }
  }
});

test('正文里的“第三回合”不算章节标题', async () => {
  const file = makeTxt(
    '第一章 甲\n正文甲。\n第三回合又将会开始。\n正文丙。\n第二章 乙\n正文乙。\n'
  );
  const book = await openTxt(file);
  assert.equal(book.strategy, 'regex');
  assert.deepEqual(titles(book), ['第一章 甲', '第二章 乙']);
  // “第三回合”那句话应留在第一章正文里
  const first = book.text.slice(book.pages[0].start, book.pages[0].end);
  assert.ok(first.includes('第三回合又将会开始。'));
});

test('标题后一个字都没有的命中被丢弃，文字留在开篇', async () => {
  const file = makeTxt('第一章 甲\n第二章 乙\n这里是第二章正文。\n');
  const book = await openTxt(file);
  assert.ok(!titles(book).includes('第一章 甲'));
  assert.deepEqual(titles(book), ['开篇', '第二章 乙']);
  assert.equal(book.pages[0].start, 0);
  assert.ok(book.text.slice(0, book.pages[0].end).includes('第一章 甲'));
});

test('单章文件：开头唯一的标题会被采纳，而不是退化成“第 N 段”', async () => {
  const file = makeTxt('第2章 标题\n正文第一行。\n正文第二行。\n');
  const book = await openTxt(file);
  assert.equal(book.strategy, 'regex');
  assert.deepEqual(titles(book), ['第2章 标题']);
  // 没有“开篇”页时首页从标题行之后开始，偏移不能是 0（缓存校验曾在这里误判）
  assert.ok(book.pages[0].start > 0);
  assert.equal(book.pages[book.pages.length - 1].end, book.text.length);
});

test('深处孤立出现的标题当噪声丢弃，整篇一页', async () => {
  const head = plainText(4000);
  const tail = plainText(4000);
  const file = makeTxt(`${head}\n第一章 偶然\n${tail}\n`);
  const book = await openTxt(file);
  assert.equal(book.strategy, 'single');
  assert.deepEqual(titles(book), ['全文']);
  assert.equal(book.pages[0].end, book.text.length);
});

test('书首目录块不会变成章节', async () => {
  const file = makeTxt(
    [
      '第一章 起点',
      '第二章 起点',
      '第三章 起点',
      '',
      '第一章 起点',
      '正文A。',
      '第二章 起点',
      '正文B。',
      ''
    ].join('\n')
  );
  const book = await openTxt(file);
  assert.equal(book.strategy, 'regex');
  assert.deepEqual(titles(book), ['开篇', '第一章 起点', '第二章 起点']);
  // 目录块的三行都留在开篇里，不丢字也不重复成章节
  const front = book.text.slice(0, book.pages[0].end);
  assert.ok(front.includes('第三章 起点'));
  assert.equal(front.split('第一章 起点').length - 1, 1);
});

test('无标题巨量文本兜底切段：区间连续、尾部不丢字', async () => {
  const text = plainText(250000);
  const file = makeTxt(text);
  const book = await openTxt(file);
  assert.equal(book.strategy, 'fallback');
  assert.ok(book.pages.length > 1);
  assert.equal(book.pages.length, Math.ceil(text.length / 2000));
  // 逐页连续，末页收在文本末尾
  for (let i = 1; i < book.pages.length; i += 1) {
    assert.equal(book.pages[i].start, book.pages[i - 1].end, `第 ${i} 页与上一页不连续`);
  }
  assert.equal(book.pages.at(-1).end, text.length);
  assert.equal(
    book.pages.reduce((sum, p) => sum + (p.end - p.start), 0),
    text.length,
    '兜底切段不应丢字'
  );
});

test('纯数字编号标题在没有任何章节标题时才启用', async () => {
  const file = makeTxt('1、第一件事\n正文一。\n2、第二件事\n正文二。\n3、第三件事\n正文三。\n');
  const book = await openTxt(file);
  assert.equal(book.strategy, 'regex');
  assert.deepEqual(titles(book), ['1、第一件事', '2、第二件事', '3、第三件事']);
});

test('GB18030 文本能正确探测编码并分章', async () => {
  const file = makeTxt('第一章 雨夜\n外面的雨下得很大。\n第二章 天亮\n雨停了。\n', {
    encoding: 'GB18030'
  });
  const book = await openTxt(file);
  assert.equal(book.encoding, 'GB18030');
  assert.deepEqual(titles(book), ['第一章 雨夜', '第二章 天亮']);
  assert.ok(book.text.includes('外面的雨下得很大。'));
});

test('带 BOM 的 UTF-8 会被剥掉，不影响首页偏移', async () => {
  const file = makeTxt('\uFEFF第一章 起\n正文。\n');
  const book = await openTxt(file);
  assert.equal(book.encoding, 'utf-8');
  assert.equal(book.text.charCodeAt(0), '第'.charCodeAt(0));
  assert.deepEqual(titles(book), ['第一章 起']);
});

test('解析缓存：冷热两次结果完全一致，且能写入缓存文件', async () => {
  const dir = tmpDir('cache');
  const file = makeTxt('第一章 甲\n正文甲。\n第二章 乙\n正文乙。\n', { dir });
  const cache = new BookCache(path.join(dir, 'cache'));

  const cold = await openTxt(file, cache);
  const coldSig = JSON.stringify({ pages: cold.pages, text: cold.text, strategy: cold.strategy, encoding: cold.encoding });

  // 等异步写入落盘
  await new Promise((r) => setTimeout(r, 300));
  const files = fs.readdirSync(path.join(dir, 'cache'));
  assert.equal(files.length, 1, '首次打开应写入一条缓存');

  const warm = await openTxt(file, cache);
  const warmSig = JSON.stringify({ pages: warm.pages, text: warm.text, strategy: warm.strategy, encoding: warm.encoding });
  assert.equal(warmSig, coldSig, '缓存命中结果必须与全量解析一致');
});

test('解析缓存：大小或修改时间变化后失效', async () => {
  const dir = tmpDir('cache-invalid');
  const file = makeTxt('第一章 甲\n正文甲。\n', { dir });
  const cacheDir = path.join(dir, 'cache');
  const cache = new BookCache(cacheDir);

  await openTxt(file, cache);
  await new Promise((r) => setTimeout(r, 300));
  const cacheFile = path.join(cacheDir, fs.readdirSync(cacheDir)[0]);
  const entry = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
  const stat = fs.statSync(file);

  // 尺寸一致时按修改时间判定
  assert.equal(await cache.read(file, { size: stat.size, mtimeMs: stat.mtimeMs + 5000 }), null);
  // 修改时间一致时按大小判定
  assert.equal(await cache.read(file, { size: stat.size + 1, mtimeMs: stat.mtimeMs }), null);
  // 都对得上才命中
  assert.ok(await cache.read(file, { size: stat.size, mtimeMs: stat.mtimeMs }));

  // 文件内容变化（大小变了）后重新解析，分章跟着更新
  fs.writeFileSync(file, '第一章 甲\n正文甲。\n第二章 乙\n正文乙。\n', 'utf8');
  const again = await openTxt(file, cache);
  assert.deepEqual(titles(again), ['第一章 甲', '第二章 乙']);
  assert.equal(again.pages.at(-1).end, again.text.length);
  assert.equal(entry.data.pages.length, 1);
});
