'use strict';

(function () {
  const util = Fish.util;
  const $ = util.$;

  const els = {
    toolbar: $('toolbar'),
    scroller: $('scroller'),
    pages: $('pages'),
    phantomTop: $('phantomTop'),
    phantomBottom: $('phantomBottom'),
    empty: $('empty'),
    loading: $('loading'),
    toc: $('toc'),
    tocList: $('tocList'),
    tocCount: $('tocCount'),
    shelf: $('shelf'),
    shelfList: $('shelfList'),
    shelfCount: $('shelfCount'),
    shelfEmpty: $('shelfEmpty'),
    statusbar: $('statusbar'),
    chapterName: $('chapterName'),
    percent: $('percent'),
    bookTitle: $('bookTitle')
  };

  const config = {
    theme: 'dark',
    fontSize: 17,
    lineHeight: 1.9,
    opacity: 1,
    alwaysOnTop: true,
    hotkeyToggle: 'CommandOrControl+Shift+H'
  };

  let book = null;
  let started = false;
  let pendingOpened = null;
  /** 刚从书架移除的那本：仍可继续读，但本次不再为它写进度，避免又被加回书架 */
  let shelfSuppressed = '';

  // 主进程可能在我们启动过程中就推送了打开事件，先挂监听避免漏掉
  const offOpened = window.fish.on('book:opened', (meta) => {
    if (started) applyBook(meta);
    else pendingOpened = meta;
  });
  const offError = window.fish.on('book:error', (message) => util.toast(message || '打开失败'));

  /* ---------------- 外观 ---------------- */

  function applyTheme(theme) {
    config.theme = theme === 'light' ? 'light' : 'dark';
    document.documentElement.dataset.theme = config.theme;
    markButton('theme', config.theme === 'light');
  }

  function applyTypography() {
    const root = document.documentElement;
    root.style.setProperty('--read-size', `${config.fontSize}px`);
    root.style.setProperty('--read-lh', String(config.lineHeight));
  }

  function markButton(act, on) {
    const btn = els.toolbar.querySelector(`[data-act="${act}"]`);
    if (btn) btn.classList.toggle('on', !!on);
  }

  function patchConfig(patch) {
    Object.assign(config, patch);
    applyTypography();
    return window.fish.setConfig(patch).then((res) => {
      if (res && res.config) Object.assign(config, res.config);
      if (res && typeof res.hotkeyOk === 'boolean' && !res.hotkeyOk) {
        util.toast('老板键被其他程序占用了');
      }
      return res;
    });
  }

  function setOpacity(value) {
    const next = util.clamp(Math.round(value * 100) / 100, 0.35, 1);
    config.opacity = next;
    return window.fish.setConfig({ opacity: next }).then(() => {
      markButton('opacity-', next < 1);
      util.toast(`透明度 ${Math.round(next * 100)}%`, 1200);
    });
  }

  function toggleOnTop() {
    config.alwaysOnTop = !config.alwaysOnTop;
    return window.fish.setConfig({ alwaysOnTop: config.alwaysOnTop }).then(() => {
      markButton('ontop', config.alwaysOnTop);
      util.toast(config.alwaysOnTop ? '已置顶' : '取消置顶', 1000);
    });
  }

  /* ---------------- 工具条 ---------------- */

  const actions = {
    open: () => pickFile(),
    shelf: () => toggleShelf(),
    'shelf-close': () => {
      Fish.shelf.hide();
      markButton('shelf', false);
    },
    'shelf-import': () => importToShelf(),
    toc: () => toggleToc(),
    'toc-close': () => {
      Fish.toc.hide();
      markButton('toc', false);
    },
    theme: () => {
      const next = config.theme === 'dark' ? 'light' : 'dark';
      applyTheme(next);
      window.fish.setConfig({ theme: next });
    },
    'font+': () => patchConfig({ fontSize: util.clamp(config.fontSize + 1, 12, 34) }),
    'font-': () => patchConfig({ fontSize: util.clamp(config.fontSize - 1, 12, 34) }),
    'line+': () => patchConfig({ lineHeight: util.clamp(round2(config.lineHeight + 0.1), 1.3, 2.6) }),
    'line-': () => patchConfig({ lineHeight: util.clamp(round2(config.lineHeight - 0.1), 1.3, 2.6) }),
    'opacity-': () => setOpacity(config.opacity <= 0.6 ? 1 : config.opacity - 0.1),
    ontop: () => toggleOnTop(),
    hide: () => window.fish.toggleVisible(),
    quit: () => window.fish.quit()
  };

  function round2(n) {
    return Math.round(n * 100) / 100;
  }

  function bindToolbar() {
    document.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      const fn = actions[btn.dataset.act];
      if (fn) {
        e.preventDefault();
        fn();
      }
    });
  }

  /* ---------------- 目录 / 书架抽屉（互斥） ---------------- */

  function toggleToc() {
    if (Fish.shelf.isOpen()) Fish.shelf.hide();
    Fish.toc.toggle();
    markButton('shelf', Fish.shelf.isOpen());
    markButton('toc', Fish.toc.isOpen());
  }

  function toggleShelf() {
    if (Fish.toc.isOpen()) Fish.toc.hide();
    Fish.shelf.toggle();
    markButton('toc', Fish.toc.isOpen());
    markButton('shelf', Fish.shelf.isOpen());
  }

  function importToShelf() {
    return window.fish
      .shelfImport()
      .then((result) => {
        if (!result || result.canceled) return;
        const added = result.added.length;
        const skipped = result.skipped.length;
        if (added && skipped) util.toast(`导入 ${added} 本，${skipped} 本已在书架或不可用`, 2000);
        else if (added) util.toast(`已导入 ${added} 本`, 1600);
        else if (skipped) util.toast('都在书架里了', 1600);
        return Fish.shelf.refresh();
      })
      .catch(() => util.toast('导入失败'));
  }

  function openFromShelf(bookPath) {
    if (!bookPath) return;
    window.fish
      .openBook(bookPath)
      .then((meta) => {
        Fish.shelf.hide();
        markButton('shelf', false);
        return applyBook(meta);
      })
      .catch(() => util.toast('文件不存在或已移动', 2000));
  }

  /* ---------------- 悬停浮现 chrome ---------------- */

  let lastPointerY = -1;

  // 工具条和状态条各自独立，显示与否只看指针此刻停在哪一条上：
  // 停在上面就显示，移开就立刻消失，没有任何定时器会把它自己关掉。
  const CHROME_PAD = 4;

  function syncChrome() {
    const resizing = document.body.classList.contains('resizing');
    const topLimit = els.toolbar.offsetHeight + CHROME_PAD;
    const bottomLimit = window.innerHeight - els.statusbar.offsetHeight - CHROME_PAD;
    const inTop = !resizing && lastPointerY >= 0 && lastPointerY <= topLimit;
    const inBottom = !resizing && lastPointerY >= bottomLimit;
    document.body.classList.toggle('chrome-top', inTop);
    document.body.classList.toggle('chrome-bottom', inBottom);
  }

  function bindChrome() {
    window.addEventListener('mousemove', (e) => {
      lastPointerY = e.clientY;
      syncChrome();
    });
    window.addEventListener('focus', syncChrome);
    window.addEventListener('resize', syncChrome);
    document.addEventListener('mouseleave', () => {
      lastPointerY = -1;
      syncChrome();
    });
  }

  /* ---------------- 拖动窗口 ---------------- */

  // 工具条空白处按下即可拖窗口。这里不用 CSS 的 app-region: drag：
  // 那会让工具条变成系统标题栏，鼠标停在上面时网页收不到 mousemove，
  // 悬停显示/隐藏就会来回抖，光标也会变回正文的 I 形。
  function bindDrag() {
    els.toolbar.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.target.closest('.tb-btn')) return;
      e.preventDefault();
      try {
        els.toolbar.setPointerCapture(e.pointerId);
      } catch {
        /* 拿不到 capture 时靠 pointerup 兜底 */
      }
      document.body.classList.add('dragging');
      window.fish.dragStart();
    });
    const stop = () => {
      if (!document.body.classList.contains('dragging')) return;
      document.body.classList.remove('dragging');
      window.fish.dragStop();
    };
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
    window.addEventListener('blur', stop);
  }

  /* ---------------- 窗口缩放 ---------------- */

  function bindResize() {
    document.querySelectorAll('.rz').forEach((zone) => {
      const edge = zone.dataset.edge;
      zone.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        try {
          zone.setPointerCapture(e.pointerId);
        } catch {
          /* 某些情况下拿不到 capture，靠 pointerup 兜底 */
        }
        document.body.classList.add('resizing');
        window.fish.resizeStart(edge);
      });
      const stop = (e) => {
        if (!document.body.classList.contains('resizing')) return;
        try {
          zone.releasePointerCapture(e.pointerId);
        } catch {
          /* ignore */
        }
        document.body.classList.remove('resizing');
        window.fish.resizeStop();
      };
      zone.addEventListener('pointerup', stop);
      zone.addEventListener('pointercancel', stop);
    });

    // 缩放中失去焦点（Alt+Tab、系统弹窗）时收不到指针事件，主动收尾，
    // 否则主进程的轮询会一直跟着光标改窗口大小
    window.addEventListener('blur', () => {
      if (!document.body.classList.contains('resizing')) return;
      document.body.classList.remove('resizing');
      window.fish.resizeStop();
    });

    // 尺寸变化后重新落位：虚拟高度是按旧宽度量的，沿用会让回滚位置错开
    window.addEventListener(
      'resize',
      util.debounce(() => Fish.reader.reflow(), 240)
    );
  }

  /* ---------------- 快捷键 ---------------- */

  function bindHotkeys() {
    window.addEventListener(
      'keydown',
      (e) => {
        const key = (e.key || '').toLowerCase();
        const ctrl = e.ctrlKey || e.metaKey;

        if (key === 'escape') {
          if (Fish.shelf.isOpen()) {
            Fish.shelf.hide();
            markButton('shelf', false);
          }
          if (Fish.toc.isOpen()) {
            Fish.toc.hide();
            markButton('toc', false);
          }
          return;
        }
        if (ctrl && key === 'q') {
          e.preventDefault();
          window.fish.quit();
          return;
        }
        if (ctrl && key === 'o') {
          e.preventDefault();
          pickFile();
          return;
        }
        if (ctrl && key === 't') {
          e.preventDefault();
          toggleToc();
          return;
        }
        if (ctrl && key === 'b') {
          e.preventDefault();
          toggleShelf();
          return;
        }
        if (ctrl && (key === 'arrowright' || key === 'pagedown')) {
          e.preventDefault();
          Fish.reader.nextChapter();
          return;
        }
        if (ctrl && (key === 'arrowleft' || key === 'pageup')) {
          e.preventDefault();
          Fish.reader.prevChapter();
          return;
        }
        if (ctrl && (key === '-' || key === '_')) {
          e.preventDefault();
          setOpacity(config.opacity - 0.1);
          return;
        }
        if (ctrl && (key === '=' || key === '+')) {
          e.preventDefault();
          setOpacity(config.opacity + 0.1);
          return;
        }
        if (ctrl && key === '0') {
          e.preventDefault();
          setOpacity(1);
          return;
        }
        if (ctrl || e.altKey) return;

        switch (key) {
          case 't':
            actions.theme();
            break;
          case 'p':
            toggleOnTop();
            break;
          case '+':
          case '=':
            actions['font+']();
            break;
          case '-':
          case '_':
            actions['font-']();
            break;
          case '[':
            actions['line-']();
            break;
          case ']':
            actions['line+']();
            break;
          case 'arrowdown':
            e.preventDefault();
            Fish.reader.scrollBy(64);
            break;
          case 'arrowup':
            e.preventDefault();
            Fish.reader.scrollBy(-64);
            break;
          case 'pagedown':
            e.preventDefault();
            Fish.reader.scrollBy(els.scroller.clientHeight * 0.9);
            break;
          case 'pageup':
            e.preventDefault();
            Fish.reader.scrollBy(-els.scroller.clientHeight * 0.9);
            break;
          case 'home':
            e.preventDefault();
            els.scroller.scrollTo({ top: 0 });
            break;
          case 'end':
            e.preventDefault();
            els.scroller.scrollTo({ top: els.scroller.scrollHeight });
            break;
          default:
            break;
        }
      },
      true
    );
  }

  /* ---------------- 打开文件 ---------------- */

  function pickFile() {
    return window.fish
      .openDialog()
      .then((result) => {
        if (!result || result.canceled) return null;
        return applyBook(result.meta);
      })
      .catch((err) => util.toast(err && err.message ? err.message : '打开失败'));
  }

  function bindDrop() {
    ['dragenter', 'dragover'].forEach((type) =>
      window.addEventListener(type, (e) => {
        e.preventDefault();
        document.body.classList.add('dragover');
      })
    );
    ['dragleave', 'dragend'].forEach((type) =>
      window.addEventListener(type, (e) => {
        e.preventDefault();
        document.body.classList.remove('dragover');
      })
    );
    window.addEventListener('drop', (e) => {
      e.preventDefault();
      document.body.classList.remove('dragover');
      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (!file) {
        util.toast('只能拖文件进来');
        return;
      }
      window.fish
        .openDroppedFile(file)
        .then((meta) => applyBook(meta))
        .catch((err) => util.toast(err && err.message ? err.message : '无法打开这个文件'));
    });
  }

  /** 防抖保存的最新一组参数：换书 / 关闭窗口时用它补一次落盘 */
  let pendingSave = null;

  function writeProgress(bookPath, snapshot, sync) {
    // 防抖定时器可能在切书之后才触发，按书路径校验，避免把旧书进度写进新书；
    // 刚从书架移除的书本次不再回写，否则防抖保存又会把它加回书架
    if (!book || book.path !== bookPath || bookPath === shelfSuppressed) return;
    const payload = {
      // 带上书路径：换书后主进程的 currentBook 已经变了，用快照自己的路径才写得对
      bookPath,
      pageIndex: snapshot.page,
      offset: snapshot.offset,
      pageHeight: snapshot.pageHeight,
      percent: snapshot.percent,
      title: book.title,
      type: book.type
    };
    if (sync) window.fish.saveProgressNow(payload);
    else window.fish.saveProgress(payload);
  }

  const saveProgress = util.debounce((bookPath, snapshot) => {
    pendingSave = null;
    writeProgress(bookPath, snapshot);
  }, 700);

  function queueProgress(bookPath, snapshot) {
    pendingSave = { bookPath, snapshot };
    saveProgress(bookPath, snapshot);
  }

  /**
   * 立刻把待写进度落盘。窗口销毁前走同步 IPC：
   * 异步 invoke 可能还没到主进程，渲染进程就已经被销毁了。
   */
  function flushProgress(sync) {
    saveProgress.cancel();
    const pending = pendingSave;
    pendingSave = null;
    if (pending) writeProgress(pending.bookPath, pending.snapshot, sync);
  }

  function applyBook(meta) {
    flushProgress();
    book = meta;
    // 走到这里说明是「明确打开了一本书」：解除上一次的移除抑制。
    // 否则移除后又从磁盘打开同一本，整场会话都不会写进度，白读
    shelfSuppressed = '';
    els.empty.hidden = true;
    els.bookTitle.textContent = meta.title;
    // 悬停标题即显示完整路径，不用把路径常驻在 380px 宽的工具条上
    els.bookTitle.title = meta.path;
    els.loading.classList.add('on');
    Fish.toc.render(meta);
    Fish.shelf.setCurrent(meta.path);
    markButton('toc', Fish.toc.isOpen());
    return window.fish
      .getProgress(meta.path)
      .then((progress) => Fish.reader.restore(meta, progress))
      .then(() => {
        util.toast(`${meta.title} · ${meta.chapters.length} 章`, 1600);
      })
      .catch((err) => util.toast(err && err.message ? err.message : '读取失败'))
      .finally(() => els.loading.classList.remove('on'));
  }

  function onReaderUpdate(state) {
    if (!state || state.empty) return;
    // 换书间隙渲染层已切到新书、reader 还持有旧书，此时的状态一律丢弃
    if (!book || !Fish.reader.book || Fish.reader.book.path !== book.path) return;
    els.chapterName.textContent = state.chapterTitle || '';
    els.percent.textContent = `${state.percent}%`;
    if (state.chapter >= 0) Fish.toc.highlight(state.chapter);
    queueProgress(book.path, state);
  }

  /* ---------------- 启动 ---------------- */

  function boot() {
    Fish.toc.init({ panel: els.toc, list: els.tocList, count: els.tocCount });
    Fish.shelf.init({
      panel: els.shelf,
      list: els.shelfList,
      count: els.shelfCount,
      empty: els.shelfEmpty,
      onOpen: openFromShelf,
      onRemoving: (bookPath) => {
        // 在 IPC 发出前就抑制：防抖中的保存不会抢在删除之后把记录写回来
        if (book && book.path === bookPath) shelfSuppressed = bookPath;
      },
      onRemoveCanceled: (bookPath) => {
        if (shelfSuppressed === bookPath) shelfSuppressed = '';
      },
      onRemoved: () => util.toast('已从书架移除（文件未删除）', 1800)
    });
    Fish.reader.init({
      scroller: els.scroller,
      pages: els.pages,
      phantomTop: els.phantomTop,
      phantomBottom: els.phantomBottom
    });
    Fish.reader.onUpdater = onReaderUpdate;
    bindToolbar();
    bindChrome();
    bindDrag();
    bindResize();
    bindHotkeys();
    bindDrop();

    return window.fish
      .getState()
      .then((state) => {
        Object.assign(config, state.config || {});
        applyTheme(config.theme);
        applyTypography();
        // 老板键被占用时这里给一次提示，否则用户只会觉得按键没反应
        if (!state.hotkeyOk) util.toast('老板键注册失败，可能被其他程序占用', 2600);
        markButton('ontop', config.alwaysOnTop);
        markButton('opacity-', config.opacity < 1);
        started = true;

        if (pendingOpened) {
          const meta = pendingOpened;
          pendingOpened = null;
          return applyBook(meta);
        }
        if (state.book) return applyBook(state.book);
        if (config.lastBook) {
          return window.fish
            .openBook(config.lastBook)
            .then((meta) => applyBook(meta))
            .catch(() => {
              els.empty.hidden = false;
            });
        }
        els.empty.hidden = false;
        return null;
      })
      .then(() => {
        syncChrome();
        if (!book) els.empty.hidden = false;
      })
      .catch((err) => {
        els.empty.hidden = false;
        util.toast(err && err.message ? err.message : '初始化失败');
      });
  }

  window.addEventListener('unload', () => {
    flushProgress(true);
    offOpened();
    offError();
  });

  boot();
})();
