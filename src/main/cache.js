'use strict';

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');

/** 缓存格式版本，解析逻辑变化时自增，旧缓存会自然失效 */
const FORMAT = 1;
/** 缓存目录总体积上限，超出按最久未用淘汰 */
const MAX_TOTAL_BYTES = 32 * 1024 * 1024;
/** 单条上限，超大书的索引不值得缓存 */
const MAX_ENTRY_BYTES = 8 * 1024 * 1024;
/** 条数上限，避免小书把目录塞满 */
const MAX_ENTRIES = 40;

/**
 * 按「绝对路径 + 文件大小 + 修改时间」缓存解析结果。
 * 只存目录与页区间这类索引（几 KB 到几 MB 的 JSON），不存正文本身。
 */
class BookCache {
  constructor(dir) {
    this.dir = dir;
    this.pending = new Set();
  }

  keyFor(filePath) {
    // Windows 路径大小写不敏感，统一小写后再哈希，避免同一本书生成两份缓存
    return crypto.createHash('sha1').update(String(filePath).toLowerCase()).digest('hex');
  }

  pathFor(filePath) {
    return path.join(this.dir, `${this.keyFor(filePath)}.json`);
  }

  /** 同步读并校验；命中返回 data，未命中或校验失败返回 null */
  read(filePath, stat) {
    const file = this.pathFor(filePath);
    try {
      const entry = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!entry || entry.format !== FORMAT) return null;
      // 键已忽略大小写，这里也按大小写不敏感比对，避免用不同大小写打开同一本书时白跑一次全量解析
      if (String(entry.path).toLowerCase() !== String(filePath).toLowerCase()) return null;
      if (entry.size !== stat.size) return null;
      if (entry.mtimeMs !== Math.round(stat.mtimeMs)) return null;
      // 访问时间用于淘汰排序，失败不影响命中
      const now = new Date();
      try {
        fs.utimesSync(file, now, now);
      } catch {
        /* ignore */
      }
      return entry.data;
    } catch {
      return null;
    }
  }

  /** 异步落盘，不阻塞打开流程；同一文件只允许一个写入在途 */
  write(filePath, stat, data) {
    let json;
    try {
      json = JSON.stringify({
        format: FORMAT,
        path: filePath,
        size: stat.size,
        mtimeMs: Math.round(stat.mtimeMs),
        data
      });
    } catch {
      return;
    }
    if (json.length > MAX_ENTRY_BYTES) return;

    const file = this.pathFor(filePath);
    if (this.pending.has(file)) return;
    this.pending.add(file);

    const tmp = `${file}.${process.pid}.tmp`;
    fsp
      .mkdir(this.dir, { recursive: true })
      .then(() => fsp.writeFile(tmp, json, 'utf8'))
      .then(() => fsp.rename(tmp, file))
      .then(() => this.trim())
      .catch(() => {})
      .finally(() => this.pending.delete(file));
  }

  /** 超限时按最后访问时间从旧到新删 */
  async trim() {
    let names;
    try {
      names = await fsp.readdir(this.dir);
    } catch {
      return;
    }
    const items = [];
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const file = path.join(this.dir, name);
      try {
        const st = await fsp.stat(file);
        items.push({ file, size: st.size, at: st.mtimeMs });
      } catch {
        /* 文件可能已被并发删除 */
      }
    }
    items.sort((a, b) => b.at - a.at);
    let total = 0;
    for (let i = 0; i < items.length; i += 1) {
      total += items[i].size;
      const over = i >= MAX_ENTRIES || total > MAX_TOTAL_BYTES;
      if (over) {
        try {
          await fsp.unlink(items[i].file);
        } catch {
          /* ignore */
        }
      }
    }
  }
}

module.exports = { BookCache };
