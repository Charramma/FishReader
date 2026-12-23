'use strict';

window.Fish = window.Fish || {};

/**
 * 书架抽屉：读的是 config.progress 里的阅读记录。
 * 只做「展示 / 切换 / 移除记录」三件事，绝不移动、拷贝或删除磁盘上的书。
 */
Fish.shelf = (() => {
  /** 移除按钮变成「确认移除」后，多久恢复原样 */
  const CONFIRM_MS = 3000;

  let panel = null;
  let listEl = null;
  let countEl = null;
  let emptyEl = null;

  let entries = [];
  let currentPath = '';
  let confirmPath = '';
  let confirmTimer = null;
  let onOpen = () => {};
  let onRemoving = () => {};
  let onRemoveCanceled = () => {};
  let onRemoved = () => {};

  function init(nodes) {
    panel = nodes.panel;
    listEl = nodes.list;
    countEl = nodes.count;
    emptyEl = nodes.empty;
    if (nodes.onOpen) onOpen = nodes.onOpen;
    if (nodes.onRemoving) onRemoving = nodes.onRemoving;
    if (nodes.onRemoveCanceled) onRemoveCanceled = nodes.onRemoveCanceled;
    if (nodes.onRemoved) onRemoved = nodes.onRemoved;

    listEl.addEventListener('click', (e) => {
      const del = e.target.closest('.shelf-del');
      if (del) {
        e.preventDefault();
        e.stopPropagation();
        askRemove(del.dataset.del);
        return;
      }
      const row = e.target.closest('.shelf-item');
      if (row) onOpen(row.dataset.path);
    });

    // 行是 role="button"，键盘也要能打开；删除按钮交给原生 click 处理
    listEl.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      if (e.target.closest('.shelf-del')) return;
      const row = e.target.closest('.shelf-item');
      if (!row) return;
      e.preventDefault();
      onOpen(row.dataset.path);
    });

    // 和目录抽屉一样，吃掉滚轮避免穿透到正文
    panel.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });
  }

  /* ---------------- 展示 ---------------- */

  function timeAgo(ts) {
    if (!ts) return '';
    const diff = Date.now() - ts;
    if (diff < 0) return '刚刚';
    if (diff < 60 * 1000) return '刚刚';
    if (diff < 60 * 60 * 1000) return `${Math.floor(diff / 60000)} 分钟前`;

    const date = new Date(ts);
    const now = new Date();
    if (date.toDateString() === now.toDateString()) {
      return `${Math.floor(diff / 3600000)} 小时前`;
    }
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    if (date.toDateString() === yesterday.toDateString()) return '昨天';
    return `${date.getMonth() + 1} 月 ${date.getDate()} 日`;
  }

  function isRead(item) {
    return (item.percent || 0) > 0 || (item.pageIndex || 0) > 0 || (item.offset || 0) > 0;
  }

  function titleOf(item) {
    if (item.title) return item.title;
    // 老记录没有 title：回退到文件名去扩展名
    const base = String(item.path).split(/[\\/]/).pop() || String(item.path);
    return base.replace(/\.[a-z0-9]+$/i, '');
  }

  function render() {
    countEl.textContent = `书架 · ${entries.length} 本`;
    const isEmpty = entries.length === 0;
    emptyEl.hidden = !isEmpty;
    listEl.hidden = isEmpty;
    // 重建会丢掉滚动位置，二次确认这类局部更新不该让列表跳回顶部
    const keepTop = listEl.scrollTop;
    listEl.textContent = '';
    if (isEmpty) return;

    const frag = document.createDocumentFragment();
    for (const item of entries) {
      const percent = Math.max(0, Math.min(100, Math.round(item.percent || 0)));
      const row = document.createElement('div');
      row.className = 'shelf-item';
      row.dataset.path = item.path;
      row.setAttribute('role', 'button');
      row.tabIndex = 0;
      if (item.path === currentPath) row.classList.add('cur');
      if (item.exists === false) row.classList.add('missing');

      const head = document.createElement('div');
      head.className = 'shelf-head';

      const title = document.createElement('span');
      title.className = 'shelf-title';
      title.textContent = titleOf(item);
      title.title = item.exists === false ? `${item.path}\n文件不存在或已移动` : item.path;
      head.appendChild(title);

      if (item.path === currentPath) {
        const badge = document.createElement('span');
        badge.className = 'shelf-badge';
        badge.textContent = '在读';
        head.appendChild(badge);
      }

      const pct = document.createElement('span');
      pct.className = 'shelf-percent';
      pct.textContent = isRead(item) ? `${percent}%` : '未读';
      head.appendChild(pct);
      row.appendChild(head);

      const meta = document.createElement('div');
      meta.className = 'shelf-meta';
      const when = document.createElement('span');
      when.textContent = timeAgo(item.updatedAt);
      meta.appendChild(when);

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'shelf-del' + (confirmPath === item.path ? ' confirm' : '');
      del.dataset.del = item.path;
      del.textContent = confirmPath === item.path ? '确认移除' : '移除';
      del.title = confirmPath === item.path ? '再点一次只删记录，不删文件' : '从书架移除（不删文件）';
      meta.appendChild(del);
      row.appendChild(meta);

      const bar = document.createElement('div');
      bar.className = 'shelf-bar';
      const fill = document.createElement('i');
      fill.style.width = `${isRead(item) ? percent : 0}%`;
      bar.appendChild(fill);
      row.appendChild(bar);

      frag.appendChild(row);
    }
    listEl.appendChild(frag);
    listEl.scrollTop = keepTop;
  }

  async function refresh() {
    try {
      entries = await window.fish.shelfList();
    } catch {
      entries = [];
    }
    render();
    return entries;
  }

  /* ---------------- 移除 ---------------- */

  function askRemove(path) {
    if (!path) return;
    if (confirmPath !== path) {
      confirmPath = path;
      if (confirmTimer) clearTimeout(confirmTimer);
      confirmTimer = setTimeout(() => {
        confirmTimer = null;
        confirmPath = '';
        render();
      }, CONFIRM_MS);
      render();
      return;
    }

    if (confirmTimer) clearTimeout(confirmTimer);
    confirmTimer = null;
    confirmPath = '';
    // 先通知外部“这就要移除”，再发 IPC：
    // 否则在 IPC 往返的这几毫秒里，一个正在防抖等待的进度保存会把记录又写回来
    onRemoving(path);
    window.fish
      .shelfRemove(path)
      .then((ok) => {
        if (!ok) {
          onRemoveCanceled(path);
        } else {
          onRemoved(path);
        }
        return refresh();
      })
      .catch(() => {
        onRemoveCanceled(path);
        render();
      });
  }

  /* ---------------- 抽屉 ---------------- */

  function show() {
    panel.classList.add('on');
    panel.setAttribute('aria-hidden', 'false');
    refresh();
  }

  function hide() {
    panel.classList.remove('on');
    panel.setAttribute('aria-hidden', 'true');
    confirmPath = '';
    if (confirmTimer) {
      clearTimeout(confirmTimer);
      confirmTimer = null;
    }
  }

  function toggle() {
    if (panel.classList.contains('on')) hide();
    else show();
  }

  function setCurrent(bookPath) {
    currentPath = bookPath || '';
    if (panel.classList.contains('on')) refresh();
  }

  return {
    init,
    refresh,
    show,
    hide,
    toggle,
    setCurrent,
    isOpen: () => !!panel && panel.classList.contains('on')
  };
})();
