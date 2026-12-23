'use strict';

/**
 * epub 目录解析回归用例。
 * 覆盖：EPUB2 多级 NCX、EPUB3 nav 优先级、目录不足两条时回退 spine、
 * 以及章节文件名里带裸 % 时不应因为解码失败打不开。
 */

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const JSZip = require('jszip');

const { openEpub } = require('../src/main/books/epub.js');

const roots = [];

function tmpDir(tag) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `fishreader-${tag}-`));
  roots.push(dir);
  return dir;
}

after(() => {
  for (const dir of roots) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* 临时目录清理失败不影响结论 */
    }
  }
});

const CONTAINER = `<?xml version="1.0" encoding="utf-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

function opfXml({ title = '测试书', items, spine }) {
  const manifest = items
    .map((i) => {
      const props = i.props ? ` properties="${i.props}"` : '';
      return `    <item id="${i.id}" href="${i.href}" media-type="${i.type || 'application/xhtml+xml'}"${props}/>`;
    })
    .join('\n');
  const spineXml = spine.map((id) => `    <itemref idref="${id}"/>`).join('\n');
  return `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>${title}</dc:title>
  </metadata>
  <manifest>
${manifest}
  </manifest>
  <spine>
${spineXml}
  </spine>
</package>`;
}

function xhtml(name) {
  return `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <head><title>${name}</title></head>
  <body><h1>${name}</h1><p>正文内容。</p></body>
</html>`;
}

function ncxXml(points) {
  return `<?xml version="1.0" encoding="utf-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <navMap>
${points}
  </navMap>
</ncx>`;
}

async function makeEpub(files) {
  const zip = new JSZip();
  zip.file('META-INF/container.xml', CONTAINER);
  for (const [name, content] of Object.entries(files)) zip.file(name, content);
  const dir = tmpDir('epub');
  const file = path.join(dir, 'book.epub');
  fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }));
  return file;
}

test('EPUB2 多级 NCX：子章节也要出现在目录里', async () => {
  const ncx = ncxXml(`    <navPoint id="v1">
      <navLabel><text>第一卷</text></navLabel>
      <content src="c1.xhtml"/>
      <navPoint id="n2">
        <navLabel><text>第 1 章</text></navLabel>
        <content src="c2.xhtml"/>
      </navPoint>
    </navPoint>`);

  const file = await makeEpub({
    'OEBPS/content.opf': opfXml({
      items: [
        { id: 'c1', href: 'c1.xhtml' },
        { id: 'c2', href: 'c2.xhtml' },
        { id: 'ncx', href: 'toc.ncx', type: 'application/x-dtbncx+xml' }
      ],
      spine: ['c1', 'c2']
    }),
    'OEBPS/c1.xhtml': xhtml('第一卷'),
    'OEBPS/c2.xhtml': xhtml('第 1 章'),
    'OEBPS/toc.ncx': ncx
  });

  const book = await openEpub(file);
  assert.equal(book.tocSource, 'ncx');
  assert.deepEqual(
    book.chapters.map((c) => c.title),
    ['第一卷', '第 1 章']
  );
  assert.deepEqual(
    book.chapters.map((c) => c.depth),
    [0, 1]
  );
  assert.deepEqual(
    book.chapters.map((c) => c.pageIndex),
    [0, 1]
  );
});

test('EPUB3 nav 优先于 NCX', async () => {
  const nav = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
  <head><title>目录</title></head>
  <body>
    <nav epub:type="toc">
      <ol>
        <li><a href="c1.xhtml">第一章</a></li>
        <li><a href="c2.xhtml">第二章</a></li>
      </ol>
    </nav>
  </body>
</html>`;
  const ncx = ncxXml(`    <navPoint id="old">
      <navLabel><text>旧目录条目</text></navLabel>
      <content src="c1.xhtml"/>
    </navPoint>`);

  const file = await makeEpub({
    'OEBPS/content.opf': opfXml({
      items: [
        { id: 'c1', href: 'c1.xhtml' },
        { id: 'c2', href: 'c2.xhtml' },
        { id: 'nav', href: 'nav.xhtml', props: 'nav' },
        { id: 'ncx', href: 'toc.ncx', type: 'application/x-dtbncx+xml' }
      ],
      spine: ['c1', 'c2']
    }),
    'OEBPS/c1.xhtml': xhtml('第一章'),
    'OEBPS/c2.xhtml': xhtml('第二章'),
    'OEBPS/nav.xhtml': nav,
    'OEBPS/toc.ncx': ncx
  });

  const book = await openEpub(file);
  assert.equal(book.tocSource, 'nav');
  assert.deepEqual(
    book.chapters.map((c) => c.title),
    ['第一章', '第二章']
  );
});

test('目录不足两条时回退到 spine 文件名', async () => {
  const ncx = ncxXml(`    <navPoint id="only">
      <navLabel><text>唯一一条</text></navLabel>
      <content src="c1.xhtml"/>
    </navPoint>`);

  const file = await makeEpub({
    'OEBPS/content.opf': opfXml({
      items: [
        { id: 'c1', href: 'c1.xhtml' },
        { id: 'c2', href: 'c2.xhtml' },
        { id: 'ncx', href: 'toc.ncx', type: 'application/x-dtbncx+xml' }
      ],
      spine: ['c1', 'c2']
    }),
    'OEBPS/c1.xhtml': xhtml('一'),
    'OEBPS/c2.xhtml': xhtml('二'),
    'OEBPS/toc.ncx': ncx
  });

  const book = await openEpub(file);
  assert.equal(book.tocSource, 'spine');
  assert.equal(book.chapters.length, 2);
  assert.deepEqual(
    book.chapters.map((c) => c.title),
    ['c1', 'c2']
  );
});

test('章节文件名带裸 % 时也能正常打开', async () => {
  const file = await makeEpub({
    'OEBPS/content.opf': opfXml({
      items: [
        { id: 'c1', href: 'c1.xhtml' },
        { id: 'pct', href: '100%25_done.xhtml' }
      ],
      spine: ['c1', 'pct']
    }),
    'OEBPS/c1.xhtml': xhtml('第一章'),
    'OEBPS/100%_done.xhtml': xhtml('完成了')
  });

  const book = await openEpub(file);
  assert.equal(book.pages.length, 2);
  assert.equal(book.tocSource, 'spine');
  assert.ok(
    book.chapters.some((c) => c.title.includes('100%')),
    `目录标题应保留原始文件名，实际为 ${JSON.stringify(book.chapters.map((c) => c.title))}`
  );
});
