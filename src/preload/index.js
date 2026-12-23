'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

/** 只暴露渲染层需要的最小 API，路径与事件都在这一层收口 */
const api = {
  getState: () => ipcRenderer.invoke('state:get'),
  setConfig: (patch) => ipcRenderer.invoke('config:set', patch),

  openDialog: () => ipcRenderer.invoke('book:dialog'),
  openBook: (filePath) => ipcRenderer.invoke('book:open', { path: filePath }),
  openDroppedFile: (file) => {
    const real = webUtils.getPathForFile(file);
    return real ? ipcRenderer.invoke('book:drop', real) : Promise.reject(new Error('无法读取文件路径'));
  },
  readPage: (index) => ipcRenderer.invoke('book:page', index),

  saveProgress: (payload) => ipcRenderer.invoke('progress:save', payload),
  // 关闭窗口前用同步 IPC 兜底：异步 invoke 可能还没到主进程，渲染进程就销毁了
  saveProgressNow: (payload) => ipcRenderer.sendSync('progress:save-sync', payload),
  getProgress: (bookPath) => ipcRenderer.invoke('progress:get', bookPath),

  shelfList: () => ipcRenderer.invoke('shelf:list'),
  shelfImport: () => ipcRenderer.invoke('shelf:import'),
  shelfRemove: (bookPath) => ipcRenderer.invoke('shelf:remove', bookPath),

  resizeStart: (edge) => ipcRenderer.invoke('win:resize-start', edge),
  resizeStop: () => ipcRenderer.invoke('win:resize-stop'),
  dragStart: () => ipcRenderer.invoke('win:drag-start'),
  dragStop: () => ipcRenderer.invoke('win:drag-stop'),
  setAlwaysOnTop: (flag) => ipcRenderer.invoke('win:always-on-top', flag),
  setOpacity: (value) => ipcRenderer.invoke('win:opacity', value),
  toggleVisible: () => ipcRenderer.invoke('win:toggle-visible'),
  quit: () => ipcRenderer.invoke('app:quit'),

  on: (channel, handler) => {
    const allowed = ['book:opened', 'book:error'];
    if (!allowed.includes(channel)) return () => {};
    const listener = (_event, payload, extra) => handler(payload, extra);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  }
};

contextBridge.exposeInMainWorld('fish', api);
