'use strict';

const path = require('path');
const { app } = require('electron');
const { BookCache } = require('./cache');
const { openTxt, pageParagraphs } = require('./books/txt');
const { openEpub, pageHtml, readResource } = require('./books/epub');

/** 同一时刻只驻留一本书，换书时释放旧的解码结果 */
let current = null;

/** 解析结果缓存放在 userData 下，换版本或清空目录都不会影响书本身 */
let bookCache = null;
function cache() {
  if (!bookCache) bookCache = new BookCache(path.join(app.getPath('userData'), 'cache', 'books'));
  return bookCache;
}

function metaOf(book) {
  const meta = {
    type: book.type,
    path: book.path,
    title: book.title,
    chapters: book.chapters.map((c) => ({
      index: c.index,
      title: c.title,
      depth: c.depth || 0,
      pageIndex: c.pageIndex,
      anchor: c.anchor || ''
    })),
    pageCount: book.pages.length,
    pageLabels: book.pages.map((p) => p.label || ''),
    // 每页的正文长度，渲染层据此换算全书阅读进度（epub 的页没有 length，按 1 计）
    weights: book.pages.map((p) => p.length || 1),
    startPage: book.startPage || 0
  };
  if (book.type === 'txt') {
    meta.encoding = book.encoding;
    meta.strategy = book.strategy;
    meta.chars = book.totalLength;
  } else {
    meta.author = book.author;
    meta.tocSource = book.tocSource;
  }
  return meta;
}

async function open(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  let book;
  if (ext === '.epub') {
    book = await openEpub(filePath);
  } else if (ext === '.txt') {
    book = await openTxt(filePath, cache());
  } else {
    throw new Error(`不支持的文件类型：${ext || '未知'}`);
  }
  if (current && current.zip) current.zip = null;
  current = book;
  return metaOf(book);
}

function currentBook() {
  return current;
}

async function readPage(index) {
  if (!current) throw new Error('尚未打开文件');
  if (current.type === 'txt') {
    return { index, kind: 'txt', paragraphs: pageParagraphs(current, index) };
  }
  const page = current.pages[index] || {};
  return { index, kind: 'epub', doc: page.doc || '', html: await pageHtml(current, index) };
}

/** 相对当前页文档目录解析资源路径（epub 图片常写成 ../images/x.png） */
async function resource(bookPath, relPath) {
  if (!current || current.path !== bookPath) throw new Error('文件已关闭');
  const found = await readResource(current, relPath);
  if (!found) throw new Error('资源不存在');
  return found;
}

module.exports = { open, currentBook, readPage, resource, metaOf };
