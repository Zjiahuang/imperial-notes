'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  load: () => ipcRenderer.invoke('store:load'),
  save: (patch) => ipcRenderer.invoke('store:save', patch),
  // 任务变更走操作型 IPC：主进程在当前数据上应用，避免两个窗口整包互相覆盖
  taskOp: (op) => ipcRenderer.send('store:task-op', op),
  flush: (patch) => ipcRenderer.sendSync('store:flush', patch),

  minimize: () => ipcRenderer.send('win:minimize'),
  hide: () => ipcRenderer.send('win:hide'),
  close: () => ipcRenderer.send('win:close'),
  togglePin: () => ipcRenderer.invoke('win:toggle-pin'),

  setAutoLaunch: (v) => ipcRenderer.invoke('settings:auto-launch', v),
  setThemeMode: (mode) => ipcRenderer.invoke('app:set-theme-mode', mode),
  systemDark: () => ipcRenderer.invoke('app:system-dark'),

  exportFile: (payload) => ipcRenderer.invoke('file:save', payload),
  importJson: () => ipcRenderer.invoke('file:open-json'),
  openBackupDir: () => ipcRenderer.invoke('app:open-backup-dir'),
  backupList: () => ipcRenderer.invoke('app:backup-list'),
  backupNow: () => ipcRenderer.invoke('app:backup-now'),

  // 迷你窗
  toggleMini: () => ipcRenderer.invoke('mini:toggle'),
  hideMini: () => ipcRenderer.send('mini:hide'),
  expandFromMini: () => ipcRenderer.send('mini:expand'),
  miniBounds: () => ipcRenderer.invoke('mini:bounds'),
  resizeMini: (delta) => ipcRenderer.send('mini:resize', delta),
  sizeMini: (size) => ipcRenderer.invoke('mini:size', size),
  resetMini: () => ipcRenderer.invoke('mini:reset'),
  pinMini: (next) => ipcRenderer.invoke('mini:pin', next),

  // 和大人桌宠
  petConfig: () => ipcRenderer.invoke('pet:config'),
  petProgress: () => ipcRenderer.invoke('pet:progress'),
  togglePet: () => ipcRenderer.invoke('pet:toggle'),
  showPet: () => ipcRenderer.invoke('pet:show'),
  hidePet: () => ipcRenderer.invoke('pet:hide'),
  petSetScale: (scale) => ipcRenderer.invoke('pet:set-scale', scale),
  petStepScale: (dir) => ipcRenderer.invoke('pet:step-scale', dir),
  petSetPinned: (next) => ipcRenderer.invoke('pet:set-pinned', next),
  petSetBubble: (next) => ipcRenderer.invoke('pet:set-bubble', next),
  petResetPos: () => ipcRenderer.invoke('pet:reset-pos'),
  petHover: (hit) => ipcRenderer.send('pet:hover', hit),
  petHitRects: (rects) => ipcRenderer.send('pet:hit-rects', rects),
  petDrag: (pos) => ipcRenderer.send('pet:drag', pos),
  petDragEnd: () => ipcRenderer.send('pet:drag-end'),
  petDragStats: (stats) => ipcRenderer.send('pet:drag-stats', stats),
  petMenu: () => ipcRenderer.send('pet:menu'),
  petEvent: (type, payload) => ipcRenderer.send('pet:event', { type, payload }),
  onPetSync: (cb) => ipcRenderer.on('pet:sync', (_e, d) => cb(d)),
  onPetEvent: (cb) => ipcRenderer.on('pet:event', (_e, d) => cb(d)),
  onPetClip: (cb) => ipcRenderer.on('pet:clip', (_e, px) => cb(px)),
  onPetCfg: (cb) => ipcRenderer.on('pet:cfg', (_e, d) => cb(d)),

  // 自动更新
  checkUpdates: () => ipcRenderer.invoke('app:check-updates'),
  installUpdate: () => ipcRenderer.send('app:install-update'),
  onUpdateAvailable: (cb) => ipcRenderer.on('app:update-available', (_e, data) => cb(data)),
  onUpdateDownloaded: (cb) => ipcRenderer.on('app:update-downloaded', (_e, data) => cb(data)),

  // 广播
  onStoreChanged: (cb) => ipcRenderer.on('store:changed', (_e, data) => cb(data)),
  onGotoToday: (cb) => ipcRenderer.on('app:goto-today', () => cb()),
  onFocusInput: (cb) => ipcRenderer.on('app:focus-input', () => cb()),
  onMiniRefresh: (cb) => ipcRenderer.on('mini:refresh', () => cb()),
});
