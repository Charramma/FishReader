'use strict';

const fs = require('fs');
const path = require('path');

/** 进度记录保留上限，防止用久了无限膨胀 */
const MAX_PROGRESS_ENTRIES = 60;

const DEFAULTS = {
  theme: 'dark',
  fontSize: 17,
  lineHeight: 1.9,
  opacity: 1,
  alwaysOnTop: true,
  bounds: null,
  lastBook: null,
  hotkeyToggle: 'Alt+`',
  progress: {}
};

/**
 * 极简 JSON 配置存储，直接落在 userData/config.json，
 * 免安装绿色版也只在 %APPDATA% 下留一个文件。
 */
class ConfigStore {
  constructor(userDataDir) {
    this.file = path.join(userDataDir, 'config.json');
    this.cache = { ...DEFAULTS };
    this.writeTimer = null;
    this.load();
  }

  load() {
    try {
      const raw = fs.readFileSync(this.file, 'utf8');
      const parsed = JSON.parse(raw);
      this.cache = { ...DEFAULTS, ...parsed };
      this.cache.progress = { ...(parsed.progress || {}) };
      // 老版本的默认老板键要两只手，遇到未被用户改过的旧默认值就升级掉
      if (this.cache.hotkeyToggle === 'CommandOrControl+Shift+H') {
        this.cache.hotkeyToggle = DEFAULTS.hotkeyToggle;
      }
    } catch {
      // progress 必须给独立对象，否则后续读写会污染模块级的 DEFAULTS
      this.cache = { ...DEFAULTS, progress: {} };
    }
  }

  get(key) {
    return this.cache[key];
  }

  getAll() {
    return JSON.parse(JSON.stringify(this.cache));
  }

  /** 合并写入，200ms 内的连续修改合并成一次落盘 */
  set(patch) {
    Object.assign(this.cache, patch);
    this.scheduleWrite();
  }

  /** 记录某本书的阅读位置（页 + 页内偏移；pageHeight 用于排版变化后按比例换算） */
  saveProgress(bookPath, pageIndex, offset, pageHeight, meta) {
    if (!bookPath) return;
    const progress = this.cache.progress;
    const prev = progress[bookPath] || {};
    const record = {
      ...prev,
      pageIndex,
      offset,
      pageHeight: pageHeight || 0,
      updatedAt: Date.now()
    };
    if (meta) {
      if (meta.title) record.title = String(meta.title);
      if (meta.type) record.type = String(meta.type);
      if (Number.isFinite(meta.percent)) record.percent = Math.max(0, Math.min(100, Math.round(meta.percent)));
    }
    progress[bookPath] = record;
    this.trimProgress();
    this.scheduleWrite();
  }

  /** 书架列表：全部进度记录，按最近阅读倒序 */
  shelfList() {
    const progress = this.cache.progress;
    return Object.keys(progress)
      .map((bookPath) => ({ path: bookPath, ...progress[bookPath] }))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  /** 只做新增：已存在的书保留原进度，不覆盖、不重置 */
  addToShelf(bookPath, meta) {
    if (!bookPath) return false;
    const progress = this.cache.progress;
    if (progress[bookPath]) return false;
    progress[bookPath] = {
      pageIndex: 0,
      offset: 0,
      pageHeight: 0,
      percent: 0,
      title: (meta && meta.title) || '',
      type: (meta && meta.type) || '',
      updatedAt: Date.now()
    };
    this.trimProgress();
    this.scheduleWrite();
    return true;
  }

  /** 只删记录，不碰磁盘文件；删的若是上次打开的书，顺手清掉 lastBook */
  removeFromShelf(bookPath) {
    if (!bookPath) return false;
    const progress = this.cache.progress;
    if (!progress[bookPath]) return false;
    delete progress[bookPath];
    if (this.cache.lastBook === bookPath) this.cache.lastBook = null;
    // 移除是低频的用户动作，立刻落盘：被强杀时也不会因为还没到防抖时间而“复活”
    this.flush();
    return true;
  }

  /** 进度条目上限，超出按最久未读淘汰 */
  trimProgress() {
    const progress = this.cache.progress;
    const keys = Object.keys(progress);
    if (keys.length <= MAX_PROGRESS_ENTRIES) return;
    keys
      .sort((a, b) => (progress[a].updatedAt || 0) - (progress[b].updatedAt || 0))
      .slice(0, keys.length - MAX_PROGRESS_ENTRIES)
      .forEach((k) => delete progress[k]);
  }

  scheduleWrite() {
    if (this.writeTimer) return;
    this.writeTimer = setTimeout(() => {
      this.writeTimer = null;
      this.flush();
    }, 200);
  }

  flush() {
    if (this.writeTimer) {
      clearTimeout(this.writeTimer);
      this.writeTimer = null;
    }
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      // 先写临时文件再改名，避免崩溃时留下半截 JSON
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.cache, null, 2), 'utf8');
      fs.renameSync(tmp, this.file);
    } catch (err) {
      console.error('[config] 写入失败', err);
    }
  }
}

module.exports = { ConfigStore };
