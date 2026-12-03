'use strict';

const {
  app, BrowserWindow, ipcMain, screen, dialog, shell,
  Tray, Menu, globalShortcut, nativeTheme,
} = require('electron');
const path = require('path');
const fs = require('fs');

// ---------------------------------------------------------------------------
// 自动更新：生产环境才启用；开发态即使没装依赖也不影响启动
// ---------------------------------------------------------------------------
let autoUpdater = null;
try {
  autoUpdater = require('electron-updater').autoUpdater;
} catch (_) {}

function broadcastUpdate(type, payload = {}) {
  for (const w of [win, miniWin, petWin]) {
    try {
      if (w && !w.isDestroyed()) w.webContents.send(type, payload);
    } catch (_) {}
  }
}

function setupAutoUpdater() {
  if (!autoUpdater || !app.isPackaged) return; // 开发态不联网检查
  try {
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.allowPrerelease = false;

    autoUpdater.on('update-available', (info) => {
      broadcastUpdate('app:update-available', { version: (info && info.version) || '' });
    });

    autoUpdater.on('update-downloaded', (info) => {
      broadcastUpdate('app:update-downloaded', { version: (info && info.version) || '' });
    });

    // 国内网络连不上 GitHub 是常态：只在控制台留痕，绝不弹窗打扰用户
    autoUpdater.on('error', (err) => {
      console.warn('[auto-update] 检查更新失败（已静默忽略）:', (err && err.message) || err);
    });

    // 启动 5 秒后再检查，不拖慢首屏
    setTimeout(() => {
      try {
        autoUpdater.checkForUpdates().catch(() => {});
      } catch (_) {}
    }, 5000);
  } catch (err) {
    console.warn('[auto-update] 初始化失败（已静默忽略）:', (err && err.message) || err);
  }
}

// ---------------------------------------------------------------------------
// 基础配置
// ---------------------------------------------------------------------------
const APP_ID = 'com.zouzhe.daily';
app.setAppUserModelId(APP_ID);

// 开机自启标记：写入登录项参数，Windows 下 Electron 的 wasOpenedAtLogin 仅 macOS 有效，
// 因此用显式启动参数作为跨平台（尤其 Windows）的可靠判据。
const LOGIN_ARG = '--opened-at-login';

// 实验开关：用来对比「硬件加速开/关」对透明窗口拖拽的影响（默认保持硬件加速）
if (process.env.ZOUZHE_NO_GPU === '1') app.disableHardwareAcceleration();

// 固定数据目录，保证开发态与安装版读写同一份数据（改名后仍沿用，老数据不丢）
const DATA_DIR = path.join(app.getPath('appData'), 'NotePad');
const DATA_FILE = path.join(DATA_DIR, 'data.json');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const BACKUP_KEEP = 7;
const LAST_GOOD = path.join(BACKUP_DIR, 'last-good.json');

const PALETTE = ['#cf6644', '#5b8fd6', '#5f9e76', '#9b6fc4', '#c95f8a', '#c99a3f', '#4fa3a3'];

let store = null;
let win = null;
let tray = null;
let miniWin = null;
let isQuitting = false;
let trayHintShown = false;

/* ---------------- 和大人桌宠（独立配置，与待办数据隔离） ---------------- */
const PET_FILE = path.join(DATA_DIR, 'pet.json');
const PET_CANVAS = { w: 278, h: 306 };  // 原项目动画画布
const PET_BUBBLE_H = 96;                // 窗口顶部留给气泡的高度
const PET_SCALE_MIN = 0.5;
const PET_SCALE_MAX = 1.5;

let petWin = null;
let petSaveTimer = null;
let petHitRects = null;   // 渲染层上报的命中矩形（相对窗口，DIP）
let petHeadTopPx = 0;     // 渲染层上报的头顶位置（相对窗口，DIP），用于贴顶夹取
let petIgnoring = true;   // 当前是否整窗穿透
let petTopClip = 0;       // 窗口探出屏幕上沿的像素（气泡据此下移，避免被裁掉）
let petDragging = false;
let petIgnoreTimer = null;
let petDragDeadline = 0;   // 看门狗截止时间（在 16ms 的 poll 里检查，不额外建定时器）
let petDragArea = null;    // 拖拽期间缓存的工作区
let petDragMoves = 0;
let petDragCost = 0;
let petDragW = 0;
let petDragH = 0;
let petDragHeadTop = 0;
let petDragLastX = null;
let petDragLastY = null;
let petSnapTimer = null;
let petCfg = {
  x: null,
  y: null,
  scale: 1,
  visible: false,
  userHidden: false, // 用户是否手动关闭过；开机静默启动时据此决定是否自动唤出
  pinned: false,
  bubble: true,
};

function loadPetCfg() {
  let raw = null;
  try {
    raw = JSON.parse(fs.readFileSync(PET_FILE, 'utf8'));
  } catch (_) {}
  if (raw && typeof raw === 'object') {
    for (const k of Object.keys(petCfg)) {
      if (raw[k] !== undefined) petCfg[k] = raw[k];
    }
    // 迁移老配置：以前只有 visible，没有「是否被用户关掉」的记录。
    // 已有配置且处于隐藏状态 → 视为用户手动关闭过，开机时尊重这个选择；
    // 首次运行（无配置文件）→ 未关闭过，开机自动唤出。
    if (raw.userHidden === undefined) petCfg.userHidden = petCfg.visible === false;
  }
  petCfg.scale = Math.max(PET_SCALE_MIN, Math.min(PET_SCALE_MAX, Number(petCfg.scale) || 1));
}

function savePetCfg() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = `${PET_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(petCfg, null, 2));
    fs.renameSync(tmp, PET_FILE);
  } catch (_) {}
}

function schedulePetSave() {
  // 拖拽松手后合并写盘：500ms 内的连续微调只落一次
  clearTimeout(petSaveTimer);
  petSaveTimer = setTimeout(savePetCfg, 500);
}

/** 按缩放比例算窗口尺寸：内容区 = 画布 × 比例，顶部再留气泡高度 */
function petTheme() {
  const mode = store && store.settings ? store.settings.themeMode : 'system';
  const dark = mode === 'dark' || (mode === 'system' && nativeTheme.shouldUseDarkColors);
  return { accent: (store && store.settings && store.settings.accent) || 'royal', dark };
}

function petBox(scale) {
  const cw = Math.round(PET_CANVAS.w * scale);
  const ch = Math.round(PET_CANVAS.h * scale);
  return { w: Math.max(cw + 24, 260), h: ch + PET_BUBBLE_H, cw, ch };
}

// 位置约束：左右和底部不出工作区；顶部允许窗口探出屏幕，好让「角色本体」顶到屏幕最上沿。
// 角色在窗口里不是贴着顶的：顶部 96px 是气泡区；画布内 idle 帧可见像素的顶边在 y=43
// （renderer/pet/animations/layout.json 的 top，实测离屏渲染色 alpha 包围盒一致）。
const PET_HEAD_OFFSET = 43;

/** 角色头顶在窗口内的位置（DIP，随缩放变化） */
function petHeadTop(scale) {
  const s = scale || 1;
  // 渲染层上报的真实值优先（见 pet:hit-rects），它已经把 DPI 凑整算进去了
  if (petHeadTopPx > 0) return petHeadTopPx;
  let h = petBox(s).h;
  if (petWin && !petWin.isDestroyed()) {
    const b = petWin.getBounds();
    if (Number.isFinite(b.height) && b.height > 0) h = b.height;
  }
  // 画布 306 高、可见像素顶边在 43，底部对齐窗口底 → 头顶距窗口底 263*scale
  return Math.max(PET_BUBBLE_H, h - Math.round((PET_CANVAS.h - PET_HEAD_OFFSET) * s));
}

function unionArea(a, b) {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const right = Math.max(a.x + a.width, b.x + b.width);
  const bottom = Math.max(a.y + a.height, b.y + b.height);
  return { x, y, width: right - x, height: bottom - y };
}

function clampPetXY(x, y, w, h, area, headTop = 0) {
  // minY 允许为负：把窗口往上推，让角色头顶正好贴住屏幕最上沿
  const minY = area.y - headTop;
  const maxY = area.y + area.height - h;
  const minX = area.x;
  const maxX = area.x + area.width - w;
  const nx = Math.round(Math.max(minX, Math.min(maxX, x)));
  // 屏幕比窗口还矮时以顶部边界为准，保证不会把窗口推到屏幕外
  const ny = Math.round(maxY < minY ? minY : Math.max(minY, Math.min(maxY, y)));
  return { x: nx, y: ny };
}

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const pad = (n) => String(n).padStart(2, '0');
const dateKey = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

// ---------------------------------------------------------------------------
// 数据结构
// ---------------------------------------------------------------------------
function defaultStore() {
  return {
    version: 2,
    categories: [
      { id: 'cat_work', name: '工作', color: PALETTE[0], order: 0 },
      { id: 'cat_life', name: '生活', color: PALETTE[1], order: 1 },
      { id: 'cat_study', name: '学习', color: PALETTE[2], order: 2 },
    ],
    tasks: {},
    settings: {
      autoLaunch: true,
      accent: 'royal',
      themeMode: 'system',
      onboarded: false,
      lastAddCat: 'cat_work',
      alwaysOnTop: false,
      collapsed: {},
      miniBlurHide: true,
      miniPin: false,
      miniVisible: true,
    },
    mini: { x: null, y: null },
    window: { width: 424, height: 812, x: null, y: null },
  };
}

function isValidStore(d) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) return false;
  const { tasks } = d;
  if (!tasks || typeof tasks !== 'object' || Array.isArray(tasks)) return false;
  for (const key of Object.keys(tasks)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return false;
    if (!Array.isArray(tasks[key])) return false;
    for (const t of tasks[key]) {
      if (!t || typeof t !== 'object') return false;
      if (typeof t.id !== 'string' || typeof t.text !== 'string') return false;
    }
  }
  if (d.categories != null && !Array.isArray(d.categories)) return false;
  return true;
}

// v1 → v2 迁移 + 字段补全
function normalize(raw) {
  const base = defaultStore();
  const src = raw && typeof raw === 'object' ? raw : {};
  const out = {
    version: 2,
    categories: Array.isArray(src.categories) && src.categories.length
      ? src.categories.map((c, i) => ({
          id: String(c.id || uid()),
          name: String(c.name || '未命名'),
          color: typeof c.color === 'string' ? c.color : PALETTE[i % PALETTE.length],
          order: Number.isFinite(c.order) ? c.order : i,
        }))
      : base.categories,
    tasks: {},
    settings: Object.assign({}, base.settings, src.settings || {}),
    mini: Object.assign({}, base.mini, src.mini || {}),
    window: Object.assign({}, base.window, src.window || {}),
  };
  out.settings.collapsed =
    out.settings.collapsed && typeof out.settings.collapsed === 'object' ? out.settings.collapsed : {};

  const tasks = src.tasks && typeof src.tasks === 'object' ? src.tasks : {};
  for (const key of Object.keys(tasks)) {
    if (!Array.isArray(tasks[key])) continue;
    out.tasks[key] = tasks[key].map((t, i) => {
      const task = {
        id: String(t.id || uid()),
        text: String(t.text || ''),
        done: !!t.done,
        createdAt: Number(t.createdAt) || Date.now(),
        categoryId: t.categoryId ? String(t.categoryId) : null,
        order: Number.isFinite(t.order) ? t.order : i,
      };
      if (t.doneAt) task.doneAt = Number(t.doneAt);
      return task;
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// 数据读写（原子写入 + 损坏检测 + 自动备份）
// ---------------------------------------------------------------------------
function saveStore() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = `${DATA_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8');
    fs.renameSync(tmp, DATA_FILE);
    touchLastGood();
    return true;
  } catch (err) {
    console.error('[store] 写入失败:', err.message);
    return false;
  }
}

/**
 * 每次成功写入后刷新「最近一次好数据」快照。
 * 每日备份只在当天首次启动时留一份，若靠它恢复会丢掉当天新增的内容，
 * 所以恢复顺序是：last-good（至多丢一次保存）→ 最近 7 天的每日备份。
 */
function touchLastGood() {
  try {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    const tmp = `${LAST_GOOD}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(store), 'utf8');
    fs.renameSync(tmp, LAST_GOOD);
  } catch (err) {
    console.error('[backup] last-good 失败:', err.message);
  }
}

function listBackups() {
  try {
    return fs.readdirSync(BACKUP_DIR)
      .filter((f) => /^data-\d{4}-\d{2}-\d{2}\.json$/.test(f))
      .sort()
      .map((f) => ({ file: f, date: f.slice(5, 15), path: path.join(BACKUP_DIR, f) }));
  } catch (_) {
    return [];
  }
}

function newestBackup() {
  const list = listBackups();
  return list.length ? list[list.length - 1] : null;
}

/** 每天启动时备份一次，只保留最近 7 份 */
function backupDaily() {
  try {
    if (!fs.existsSync(DATA_FILE)) return;
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    const target = path.join(BACKUP_DIR, `data-${dateKey()}.json`);
    if (!fs.existsSync(target)) fs.copyFileSync(DATA_FILE, target);
    const files = listBackups();
    while (files.length > BACKUP_KEEP) {
      const old = files.shift();
      try { fs.unlinkSync(old.path); } catch (_) {}
    }
  } catch (err) {
    console.error('[backup] 失败:', err.message);
  }
}

function backupNow() {
  try {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    const target = path.join(BACKUP_DIR, `data-${dateKey()}.json`);
    if (fs.existsSync(DATA_FILE)) fs.copyFileSync(DATA_FILE, target);
    return true;
  } catch (_) {
    return false;
  }
}

function loadStore() {
  let raw = null;
  try {
    raw = fs.readFileSync(DATA_FILE, 'utf8');
  } catch (_) {
    // 文件不存在不一定是首次运行：也可能被误删/被清理软件移走。
    // 只要还有最近一次好数据或每日备份，就先恢复，不能直接重置成空白。
    const candidates = [];
    try { candidates.push({ file: 'last-good.json', date: '最近一次保存', path: LAST_GOOD }); } catch (_) {}
    for (const b of listBackups().reverse()) candidates.push(b);
    for (const c of candidates) {
      try {
        const data = normalize(JSON.parse(fs.readFileSync(c.path, 'utf8')));
        if (!isValidStore(data)) continue;
        store = data;
        saveStore();
        return { recovered: { from: c.date } };
      } catch (_) {}
    }
    store = defaultStore();
    saveStore();
    return { fresh: true };
  }

  let parsed = null;
  try {
    parsed = JSON.parse(raw);
  } catch (_) {
    parsed = null;
  }

  if (!isValidStore(parsed)) {
    // 损坏：先留证据，再按「最近一次好数据 → 每日备份（新→旧）」的顺序恢复
    try {
      fs.renameSync(DATA_FILE, path.join(DATA_DIR, `data.corrupt-${Date.now()}.json`));
    } catch (_) {}
    const candidates = [];
    try {
      candidates.push({ file: 'last-good.json', date: '最近一次保存', path: LAST_GOOD });
    } catch (_) {}
    for (const b of listBackups().reverse()) candidates.push(b);

    for (const c of candidates) {
      try {
        const data = normalize(JSON.parse(fs.readFileSync(c.path, 'utf8')));
        store = data;
        saveStore();
        return { recovered: { from: c.date } };
      } catch (_) {}
    }
    store = defaultStore();
    saveStore();
    return { recovered: null, lost: true };
  }

  store = normalize(parsed);
  saveStore();
  return {};
}

function mergePatch(patch) {
  if (!patch || typeof patch !== 'object') return;
  // 普通保存不再整包替换 tasks，避免主窗/迷你窗并发时互相覆盖。
  // 只有「覆盖导入」显式带 replaceTasks 才允许整体替换。
  if (patch.replaceTasks && patch.tasks && typeof patch.tasks === 'object' && !Array.isArray(patch.tasks)) {
    store.tasks = patch.tasks;
  }
  if (Array.isArray(patch.categories)) store.categories = patch.categories;
  if (patch.settings && typeof patch.settings === 'object') {
    store.settings = Object.assign(store.settings, patch.settings);
  }
}

const validTaskKey = (k) => typeof k === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(k);

function cleanTask(t, i = 0) {
  return {
    id: String(t.id || uid()),
    text: String(t.text || ''),
    done: !!t.done,
    createdAt: Number(t.createdAt) || Date.now(),
    categoryId: t.categoryId ? String(t.categoryId) : null,
    order: Number.isFinite(t.order) ? t.order : i,
    ...(t.doneAt ? { doneAt: Number(t.doneAt) } : {}),
  };
}

/** 在主进程当前数据上应用一个任务操作，保证多个窗口的并发变更不会互相覆盖 */
function applyTaskOp(op) {
  if (!op || typeof op !== 'object') return false;

  if (op.type === 'uncategorize') {
    if (typeof op.categoryId !== 'string') return false;
    for (const arr of Object.values(store.tasks)) {
      if (!Array.isArray(arr)) continue;
      for (const t of arr) if (t.categoryId === op.categoryId) t.categoryId = null;
    }
    return true;
  }

  if (op.type === 'import') {
    if (!op.tasks || typeof op.tasks !== 'object' || Array.isArray(op.tasks)) return false;
    for (const key of Object.keys(op.tasks)) {
      if (!validTaskKey(key) || !Array.isArray(op.tasks[key])) continue;
      let arr = store.tasks[key];
      for (const t of op.tasks[key]) {
        if (!t || typeof t.text !== 'string') continue;
        const id = String(t.id || uid());
        if (!arr) arr = store.tasks[key] = [];
        if (arr.some((x) => x.id === id)) continue;
        arr.push(cleanTask({ ...t, id }));
      }
    }
    return true;
  }

  if (!validTaskKey(op.key)) return false;
  const key = op.key;

  if (op.type === 'add') {
    if (!op.task || typeof op.task.id !== 'string' || typeof op.task.text !== 'string') return false;
    const arr = store.tasks[key] || (store.tasks[key] = []);
    if (arr.some((t) => t.id === op.task.id)) return false;
    arr.push(cleanTask(op.task, arr.length));
    return true;
  }

  const arr = store.tasks[key];
  if (!Array.isArray(arr)) return false;

  if (op.type === 'update') {
    const task = arr.find((t) => t.id === op.id);
    const p = op.patch;
    if (!task || !p || typeof p !== 'object') return false;
    if (typeof p.text === 'string') task.text = p.text;
    if (typeof p.done === 'boolean') task.done = p.done;
    if (p.doneAt === null) delete task.doneAt;
    else if (Number.isFinite(p.doneAt)) task.doneAt = p.doneAt;
    if (p.categoryId === null || typeof p.categoryId === 'string') task.categoryId = p.categoryId;
    if (Number.isFinite(p.order)) task.order = p.order;
    return true;
  }

  if (op.type === 'delete') {
    const idx = arr.findIndex((t) => t.id === op.id);
    if (idx < 0) return false;
    arr.splice(idx, 1);
    if (!arr.length) delete store.tasks[key];
    return true;
  }

  if (op.type === 'restore') {
    if (!op.task || typeof op.task.id !== 'string' || typeof op.task.text !== 'string') return false;
    if (arr.some((t) => t.id === op.task.id)) return false;
    const list = store.tasks[key] || (store.tasks[key] = []);
    const idx = Math.max(0, Math.min(Number.isFinite(op.index) ? op.index : list.length, list.length));
    list.splice(idx, 0, cleanTask(op.task, idx));
    return true;
  }

  if (op.type === 'reorder') {
    if (!Array.isArray(op.ids)) return false;
    op.ids.forEach((id, i) => {
      const task = arr.find((t) => t.id === id);
      if (task) task.order = i;
    });
    return true;
  }

  return false;
}

/** 把最新数据推给其它窗口（主窗 ↔ 迷你窗实时同步） */
function broadcastStore(senderId) {
  const payload = {
    tasks: store.tasks,
    categories: store.categories,
    settings: store.settings,
  };
  for (const w of BrowserWindow.getAllWindows()) {
    if (w.isDestroyed()) continue;
    if (senderId && w.webContents.id === senderId) continue;
    try { w.webContents.send('store:changed', payload); } catch (_) {}
  }
}

// ---------------------------------------------------------------------------
// 开机自启
// ---------------------------------------------------------------------------
function setAutoLaunch(enabled) {
  store.settings.autoLaunch = !!enabled;
  saveStore();
  if (!app.isPackaged) return false; // 开发态不写注册表
  try {
    app.setLoginItemSettings({
      openAtLogin: !!enabled,
      path: process.execPath,
      // 关闭时也要传同样的参数，Electron 才能精确移除旧的登录项
      args: [LOGIN_ARG],
    });
    return true;
  } catch (err) {
    console.error('[autolaunch] 失败:', err.message);
    return false;
  }
}

function syncAutoLaunchOnBoot() {
  if (!app.isPackaged) return;
  // 每次启动都重写一次，顺带把老版本遗留的「无启动参数」登录项迁移到带标记的版本。
  if (store.settings.autoLaunch) {
    try {
      app.setLoginItemSettings({
        openAtLogin: true,
        path: process.execPath,
        args: [LOGIN_ARG],
      });
    } catch (_) {}
  }
}

/** 是否为开机自动拉起（ macOS 用系统字段，Windows 用我们写入登录项的启动参数 ） */
function isLoginLaunch() {
  try {
    if (app.getLoginItemSettings().wasOpenedAtLogin) return true;
  } catch (_) {}
  try {
    return process.argv.slice(1).includes(LOGIN_ARG);
  } catch (_) {
    return false;
  }
}

// ---------------------------------------------------------------------------
// 窗口
// ---------------------------------------------------------------------------
/** show=false 用于开机静默启动：窗口照常加载但不弹出，等托盘/快捷键触发时再显示 */
function createWindow({ show = true } = {}) {
  const { workAreaSize } = screen.getPrimaryDisplay();
  const width = Math.min(store.window.width || 424, workAreaSize.width - 40);
  const height = Math.min(store.window.height || 812, workAreaSize.height - 60);

  const options = {
    width,
    height,
    minWidth: 360,
    minHeight: 620,
    frame: false,
    show: false,
    resizable: true,
    maximizable: false,
    fullscreenable: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1b1917' : '#f6f2ec',
    title: '奏折',
    icon: path.join(__dirname, 'assets', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  };

  const { x, y } = store.window;
  if (Number.isInteger(x) && Number.isInteger(y)) {
    const visible = screen.getAllDisplays().some((d) => {
      const b = d.workArea;
      return x < b.x + b.width - 100 && x + width > b.x + 100
        && y < b.y + b.height - 60 && y + height > b.y;
    });
    if (visible) {
      options.x = x;
      options.y = y;
    }
  }

  win = new BrowserWindow(options);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.once('ready-to-show', () => {
    if (!show || !win || win.isDestroyed()) return;
    win.show();
    if (store.settings.alwaysOnTop) win.setAlwaysOnTop(true, 'floating');
  });

  win.on('close', (e) => {
    if (!isQuitting && tray) {
      e.preventDefault();
      saveWindowBounds();
      win.hide();
      if (!trayHintShown) {
        trayHintShown = true;
        try {
          tray.displayBalloon({
            title: '奏折还在运行',
            content: '奏折已收进托盘，右键托盘图标可以退出。',
            iconType: 'info',
          });
        } catch (_) {}
      }
      return;
    }
    saveWindowBounds();
    // 托盘创建失败时不能把窗口藏起来，否则用户只能去任务管理器结束进程。
    if (!isQuitting && !tray) {
      isQuitting = true;
      app.quit();
    }
  });

  win.on('closed', () => { win = null; });
}

function saveWindowBounds() {
  try {
    if (!win || win.isDestroyed()) return;
    const b = win.getBounds();
    store.window = { width: b.width, height: b.height, x: b.x, y: b.y };
    saveStore();
  } catch (_) {}
}

function showWindow() {
  if (!win) {
    createWindow();
    return;
  }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// ---------------------------------------------------------------------------
// 今日奏折（迷你小窗）
// ---------------------------------------------------------------------------
const MINI_W = 320;
const MINI_H = 432;
const MINI_MIN = { w: 280, h: 320 };
const MINI_MAX = { w: 520, h: 700 };
const MINI_PRESETS = [
  { w: 300, h: 380 },
  { w: 380, h: 500 },
  { w: 460, h: 620 },
];
let miniSaveTimer = null;
let miniGeom = null; // 缓存的窗口几何，避免每次拖拽都同步 getBounds
let miniDragTimer = null;
let miniDragging = false; // 拖拽尺寸期间以 miniGeom 为准，避免事件回读造成抖动
let keepMiniVisible = false; // 展示主窗口时临时豁免失焦自动隐藏，小窗保持显示

/** 记住小窗的开关状态，供下次启动还原；失焦自动隐藏不算用户关闭，不调用这里 */
function setMiniVisible(next) {
  const value = !!next;
  if (store.settings.miniVisible === value) return;
  store.settings.miniVisible = value;
  saveStore();
}

const clampMini = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function syncMiniGeom() {
  try {
    if (miniWin && !miniWin.isDestroyed()) miniGeom = miniWin.getBounds();
  } catch (_) {}
  return miniGeom;
}

function markMiniDragging() {
  miniDragging = true;
  clearTimeout(miniDragTimer);
  miniDragTimer = setTimeout(() => {
    miniDragging = false;
    syncMiniGeom();
  }, 260);
}

function saveMiniBounds() {
  clearTimeout(miniSaveTimer);
  miniSaveTimer = setTimeout(() => {
    try {
      if (!miniWin || miniWin.isDestroyed()) return;
      const b = miniWin.getBounds();
      store.mini = { x: b.x, y: b.y, w: b.width, h: b.height };
      saveStore();
    } catch (_) {}
  }, 350);
}

function createMiniWindow() {
  const { workArea } = screen.getPrimaryDisplay();
  const mb = store.mini || {};
  const w = clampMini(Number(mb.w) || MINI_W, MINI_MIN.w, MINI_MAX.w);
  const h = clampMini(Number(mb.h) || MINI_H, MINI_MIN.h, MINI_MAX.h);
  let x = Number.isInteger(mb.x) ? mb.x : workArea.x + workArea.width - w - 18;
  let y = Number.isInteger(mb.y) ? mb.y : workArea.y + workArea.height - h - 18;
  if (Number.isInteger(mb.x) && Number.isInteger(mb.y)) {
    // 记住的位置可能属于已拔掉的显示器，或换分辨率后落到屏幕外。
    // 拉回离它最近的显示器工作区，避免小窗「消失」。
    const area = screen.getDisplayMatching({ x: mb.x, y: mb.y, width: w, height: h }).workArea;
    x = clampMini(x, area.x, area.x + area.width - w);
    y = clampMini(y, area.y, area.y + area.height - h);
  }
  const onTop = store.settings.miniPin === true;

  miniWin = new BrowserWindow({
    width: w,
    height: h,
    x,
    y,
    minWidth: MINI_MIN.w,
    minHeight: MINI_MIN.h,
    maxWidth: MINI_MAX.w,
    maxHeight: MINI_MAX.h,
    frame: false,
    transparent: true,
    resizable: true,
    thickFrame: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: onTop,
    show: false,
    hasShadow: false,
    backgroundColor: '#00000000',
    title: '今日奏折',
    icon: path.join(__dirname, 'assets', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });

  if (onTop) miniWin.setAlwaysOnTop(true, 'floating');
  miniWin.loadFile(path.join(__dirname, 'renderer', 'mini.html'));

  miniWin.once('ready-to-show', () => {
    if (!miniWin || miniWin.isDestroyed()) return;
    miniWin.show();
    miniWin.focus();
    setMiniVisible(true);
    miniWin.webContents.send('mini:refresh');
  });

  miniGeom = { x, y, width: w, height: h };
  miniWin.on('moved', () => { if (!miniDragging) syncMiniGeom(); saveMiniBounds(); });
  miniWin.on('resize', () => { if (!miniDragging) syncMiniGeom(); saveMiniBounds(); });

  miniWin.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault();
      miniWin.hide();
    }
  });

  miniWin.on('blur', () => {
    if (keepMiniVisible) return;
    if (store.settings.miniBlurHide) miniWin?.hide();
  });

  miniWin.on('focus', () => { keepMiniVisible = false; });

  miniWin.on('closed', () => { miniWin = null; miniGeom = null; });
}

function hideMini() {
  if (miniWin && !miniWin.isDestroyed()) miniWin.hide();
  setMiniVisible(false);
}

function toggleMini() {
  if (!miniWin || miniWin.isDestroyed()) {
    createMiniWindow();
    return true;
  }
  if (miniWin.isVisible()) {
    hideMini();
    return false;
  }
  miniWin.show();
  miniWin.focus();
  setMiniVisible(true);
  miniWin.webContents.send('mini:refresh');
  return true;
}

function expandMini() {
  // 「展示主窗口」不再收起小窗。主窗抢焦点会触发小窗 blur，
  // 先临时豁免失焦自动隐藏，否则小窗还是会「消失」。
  keepMiniVisible = true;
  showWindow();
  if (win) win.webContents.send('app:goto-today');
  setTimeout(() => { keepMiniVisible = false; }, 1200);
}

// ---------------------------------------------------------------------------
// 托盘
// ---------------------------------------------------------------------------
function trayTemplate() {
  return [
    { label: '打开奏折', click: showWindow },
    { label: '显示小窗', click: () => toggleMini() },
    {
      label: '新建折子',
      click: () => {
        showWindow();
        if (win) win.webContents.send('app:focus-input');
      },
    },
    { type: 'separator' },
    {
      label: petCfg.visible ? '隐藏和大人' : '唤出和大人',
      click: () => togglePet(),
    },
    {
      label: petCfg.pinned ? '和大人：取消置顶' : '和大人：置顶',
      enabled: petCfg.visible,
      click: () => setPetPinned(!petCfg.pinned),
    },
    { type: 'separator' },
    {
      label: '退出',
      click: () => {
        isQuitting = true;
        saveWindowBounds();
        savePetCfg();
        app.quit();
      },
    },
  ];
}

function refreshTrayMenu() {
  if (!tray || tray.isDestroyed()) return;
  try {
    tray.setContextMenu(Menu.buildFromTemplate(trayTemplate()));
  } catch (_) {}
}

function createTray() {
  try {
    tray = new Tray(path.join(__dirname, 'assets', 'tray.ico'));
    tray.setToolTip('奏折');
    refreshTrayMenu();
    tray.on('click', () => toggleMini());
    tray.on('double-click', showWindow);
  } catch (err) {
    tray = null;
    console.error('[tray] 创建失败:', err.message);
  }
}

// ---------------------------------------------------------------------------
// 和大人桌宠：透明无边框小窗 + 动画 + 气泡
// ---------------------------------------------------------------------------
function petAnchor() {
  if (!petWin || petWin.isDestroyed()) return null;
  const b = petWin.getBounds();
  return { footX: b.x + Math.round(b.width / 2), footY: b.y + b.height };
}

/* ---------------- 命中 / 穿透 ----------------
 * Windows + transparent 窗口下 setIgnoreMouseEvents(true, { forward: true }) 的
 * mousemove 转发实测不可靠（渲染层收不到任何事件），只靠渲染层上报会让窗口
 * 一直保持穿透 —— 表现就是「点不动、也拖不动」。
 * 所以主进程按 16ms 轮询光标位置兜底：穿透状态下光标进入命中矩形就取消穿透，
 * 取消之后再由渲染层的 pointermove / pointerleave 接管。
 */
const inRect = (p, r) =>
  !!r && p.x >= r.l && p.x <= r.l + r.w && p.y >= r.t && p.y <= r.t + r.h;

function petHitNow() {
  if (!petHitRects) return false;
  if (!petWin || petWin.isDestroyed()) return false;
  const b = petWin.getBounds();
  const c = screen.getCursorScreenPoint();
  const p = { x: c.x - b.x, y: c.y - b.y };
  const hit = inRect(p, petHitRects.anim) || inRect(p, petHitRects.bubble);
  if (process.env.PET_DEBUG && hit) console.log('[pet][hit]', JSON.stringify({ b, c, p, hit }));
  return hit;
}

function applyPetIgnore(ignore) {
  if (ignore === petIgnoring) return;
  if (!petWin || petWin.isDestroyed()) return;
  petIgnoring = ignore;
  petWin.setIgnoreMouseEvents(ignore, { forward: true });
  if (process.env.PET_DEBUG) console.log('[pet][ignore]', ignore, JSON.stringify(petHitRects));
}

function pollPetHit() {
  if (!petWin || petWin.isDestroyed()) return;
  if (petDragging) {
    // 看门狗：抬起事件真的丢了（窗口移动过程中事件可能不到）就强制收尾，
    // 放在这个已有的 16ms 心跳里查，避免拖拽时每帧都建一个 setTimeout
    if (petDragDeadline && Date.now() > petDragDeadline) {
      petDragging = false;
      petDragDeadline = 0;
      snapPet();
      schedulePetSave();
    }
    return;
  }
  // 已经被"抓住"时交给渲染层处理，避免两边抢状态
  if (!petIgnoring) return;
  if (petHitNow()) applyPetIgnore(false);
}

function startPetPoll() {
  if (petIgnoreTimer) return;
  petIgnoreTimer = setInterval(pollPetHit, 16);
}

function stopPetPoll() {
  if (petIgnoreTimer) clearInterval(petIgnoreTimer);
  petIgnoreTimer = null;
}

function createPetWindow() {
  if (petWin && !petWin.isDestroyed()) return petWin;
  const scale = petCfg.scale || 1;
  const { w, h } = petBox(scale);
  const { workArea } = screen.getPrimaryDisplay();
  const wantX = Number.isInteger(petCfg.x) ? petCfg.x : workArea.x + workArea.width - w - 24;
  const wantY = Number.isInteger(petCfg.y) ? petCfg.y : workArea.y + workArea.height - h - 8;
  // 上次记住的位置如果落在屏幕外（换过显示器/改过分辨率），这里拉回工作区
  const { x, y } = clampPetXY(wantX, wantY, w, h, workArea, petHeadTop(scale));
  // 顶到屏幕上沿时窗口会探出一截，气泡要靠这个偏移往下挪
  petTopClip = Math.max(0, workArea.y - y);

  petWin = new BrowserWindow({
    width: w,
    height: h,
    x,
    y,
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    backgroundColor: '#00000000',
    alwaysOnTop: petCfg.pinned === true,
    title: '和大人',
    icon: path.join(__dirname, 'assets', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });

  // 默认整窗穿透：只有鼠标落到角色本体上时，渲染层再通知取消穿透
  petWin.setIgnoreMouseEvents(true, { forward: true });
  petWin.loadFile(path.join(__dirname, 'renderer', 'pet', 'pet.html'));

  petWin.once('ready-to-show', () => {
    if (!petCfg.visible) {
      petWin.hide();
    } else {
      petWin.showInactive();
      petWin.webContents.send('pet:sync', { scale: petCfg.scale, bubble: petCfg.bubble, pinned: petCfg.pinned, topClip: petTopClip, theme: petTheme() });
      startPetPoll();
    }
  });

  petWin.on('closed', () => {
    stopPetPoll();
    petWin = null;
    petIgnoring = true;
    petDragging = false;
    petHitRects = null;
  });
  return petWin;
}

function showPet() {
  petCfg.visible = true;
  petCfg.userHidden = false;
  savePetCfg();
  const w = createPetWindow();
  if (w.isMinimized()) w.restore();
  w.showInactive();
  w.setAlwaysOnTop(petCfg.pinned === true);
  w.webContents.send('pet:sync', { scale: petCfg.scale, bubble: petCfg.bubble, pinned: petCfg.pinned, topClip: petTopClip, theme: petTheme() });
  startPetPoll();
  refreshTrayMenu();
  if (win && !win.isDestroyed()) win.webContents.send('pet:cfg', petCfg);
}

function hidePet() {
  petCfg.visible = false;
  petCfg.userHidden = true;
  savePetCfg();
  stopPetPoll();
  if (petWin && !petWin.isDestroyed()) petWin.hide();
  refreshTrayMenu();
  if (win && !win.isDestroyed()) win.webContents.send('pet:cfg', petCfg);
}

function togglePet() {
  if (petCfg.visible) hidePet();
  else showPet();
}

/** 改缩放：保持「脚底中心」不动的锚点，窗口尺寸按比例自适应 */
function applyPetScale(next, anchorAt) {
  const scale = Math.max(PET_SCALE_MIN, Math.min(PET_SCALE_MAX, Math.round(next * 100) / 100));
  petCfg.scale = scale;
  petHeadTopPx = 0;   // 旧缩放下的头顶位置作废，等渲染层用新缩放重新上报
  savePetCfg();

  if (petWin && !petWin.isDestroyed()) {
    const old = petWin.getBounds();
    const footX = anchorAt ? anchorAt.footX : old.x + Math.round(old.width / 2);
    const footY = anchorAt ? anchorAt.footY : old.y + old.height;
    const { w, h } = petBox(scale);
    const { workArea } = screen.getDisplayNearestPoint({ x: footX, y: footY });

    let x = Math.round(footX - w / 2);
    let y = Math.round(footY - h);
    ({ x, y } = clampPetXY(x, y, w, h, workArea, petHeadTop(scale)));

    petWin.setBounds({ x, y, width: w, height: h });
    petCfg.x = x;
    petCfg.y = y;
    syncPetTopClip(workArea, y);
    savePetCfg();
    petWin.webContents.send('pet:sync', { scale, bubble: petCfg.bubble, pinned: petCfg.pinned, topClip: petTopClip, theme: petTheme() });
  }
  if (win && !win.isDestroyed()) win.webContents.send('pet:cfg', petCfg);
  return scale;
}

/**
 * 桌宠抛锚（拖拽 / 吸附）只走这一条路：
 * 尺寸一律取 petBox(scale) 这个权威值，不要用 getBounds() 读回来的宽高。
 * 150% DPI 下 setPosition / setBounds 每调一次宽高会 +1px（实测一次拖拽 125 次调用
 * 就把 302×402 撑到 410×490），所以顺手把尺寸也一起写回去，等于每次自愈。
 */
function placePet(x, y, area) {
  if (!petWin || petWin.isDestroyed()) return null;
  const s = petCfg.scale || 1;
  const { w, h } = petBox(s);
  let target = clampPetXY(x, y, w, h, area, petHeadTop(s));
  let b = petWin.getBounds();
  if (b.x !== target.x || b.y !== target.y || b.width !== w || b.height !== h) {
    petWin.setBounds({ x: target.x, y: target.y, width: w, height: h });
    // 系统会把高度凑整（402 → 404），头顶偏移得按真实高度重算一次，
    // 否则顶到最上时角色会悬空 2px。最多补一次，避免死循环。
    const b2 = petWin.getBounds();
    if (b2.height !== b.height) {
      const t2 = clampPetXY(target.x, target.y, w, h, area, petHeadTop(s));
      if (t2.x !== target.x || t2.y !== target.y) {
        petWin.setBounds({ x: t2.x, y: t2.y, width: w, height: h });
        target = t2;
      }
    }
  }
  petCfg.x = target.x;
  petCfg.y = target.y;
  syncPetTopClip(area, target.y);
  return target;
}

/**
 * 角色顶到屏幕最上时，窗口会探出屏幕，气泡区就看不见了。
 * 把「探出多少」告诉渲染层，渲染层把气泡往下挪同样的距离，保证台词仍然可见。
 */
function syncPetTopClip(area, y) {
  const clip = Math.max(0, Math.round(area.y - y));
  if (Math.abs(clip - petTopClip) < 3) return;
  petTopClip = clip;
  if (petWin && !petWin.isDestroyed()) petWin.webContents.send('pet:clip', clip);
}

function movePetTo(x, y) {
  if (!petWin || petWin.isDestroyed()) return;
  const { workArea } = screen.getDisplayNearestPoint({ x, y });
  placePet(x, y, workArea);
}

/** 松手后贴边吸附 */
function snapPet() {
  if (!petWin || petWin.isDestroyed()) return;
  const b = petWin.getBounds();
  const { w, h } = petBox(petCfg.scale || 1);
  const { workArea } = screen.getDisplayNearestPoint({ x: b.x + Math.round(w / 2), y: b.y + Math.round(h / 2) });
  const SNAP = 28;
  let nx = b.x;
  let ny = b.y;
  const leftGap = b.x - workArea.x;
  const rightGap = workArea.x + workArea.width - (b.x + w);
  const bottomGap = workArea.y + workArea.height - (b.y + h);

  if (leftGap < SNAP) nx = workArea.x + 8;
  else if (rightGap < SNAP) nx = workArea.x + workArea.width - w - 8;
  // 顶部不吸附：想顶到屏幕最上沿就让它顶住，只由 clampPetXY 保证不出屏
  if (bottomGap < SNAP) ny = workArea.y + workArea.height - h - 8;

  placePet(nx, ny, workArea);
  // 存储交给调用方合并写（拖拽松手走 schedulePetSave，避免频繁落盘）
}

/** 回到右下角 */
function petResetPosition() {
  const { workArea } = screen.getPrimaryDisplay();
  const { w, h } = petBox(petCfg.scale);
  const { x, y } = clampPetXY(workArea.x + workArea.width - w - 24, workArea.y + workArea.height - h - 8, w, h, workArea, petHeadTop(petCfg.scale || 1));
  petCfg.x = x;
  petCfg.y = y;
  savePetCfg();
  if (petWin && !petWin.isDestroyed()) {
    placePet(x, y, workArea);
    // 之前可能贴在屏幕上沿，气泡被下移过；回到右下角后必须把偏移归零。
    syncPetTopClip(workArea, y);
  }
  if (win && !win.isDestroyed()) win.webContents.send('pet:cfg', petCfg);
}

function setPetPinned(next) {
  petCfg.pinned = typeof next === 'boolean' ? next : !petCfg.pinned;
  savePetCfg();
  if (petWin && !petWin.isDestroyed()) petWin.setAlwaysOnTop(petCfg.pinned, 'floating');
  if (win && !win.isDestroyed()) win.webContents.send('pet:cfg', petCfg);
  refreshTrayMenu();
  return petCfg.pinned;
}

function setPetBubble(next) {
  petCfg.bubble = typeof next === 'boolean' ? next : !petCfg.bubble;
  savePetCfg();
  if (petWin && !petWin.isDestroyed()) {
    petWin.webContents.send('pet:sync', { scale: petCfg.scale, bubble: petCfg.bubble, pinned: petCfg.pinned, topClip: petTopClip, theme: petTheme() });
  }
  return petCfg.bubble;
}

/** 发给桌宠的业务事件 */
function petEvent(type, payload) {
  if (!petWin || petWin.isDestroyed() || !petCfg.visible) return;
  petWin.webContents.send('pet:event', { type, ...(payload || {}) });
}

function petContextMenu() {
  const menu = Menu.buildFromTemplate([
    {
      label: petCfg.bubble ? '隐藏气泡台词' : '显示气泡台词',
      click: () => {
        setPetBubble(!petCfg.bubble);
        if (win && !win.isDestroyed()) win.webContents.send('pet:cfg', petCfg);
      },
    },
    { type: 'separator' },
    { label: '放大 10%', click: () => applyPetScale(petCfg.scale + 0.1) },
    { label: '缩小 10%', click: () => applyPetScale(petCfg.scale - 0.1) },
    { label: '重置默认大小', click: () => applyPetScale(1) },
    { type: 'separator' },
    { label: '回到右下角', click: () => { petResetPosition(); } },
    {
      label: petCfg.pinned ? '取消置顶' : '置顶形象',
      click: () => setPetPinned(!petCfg.pinned),
    },
    { type: 'separator' },
    {
      label: '隐藏和大人',
      click: () => hidePet(),
    },
  ]);
  if (petWin && !petWin.isDestroyed()) menu.popup({ window: petWin });
}


// ---------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------
function registerIpc(bootInfo) {
  // ---------------- 和大人桌宠 ----------------
  // x/y 用窗口的真实位置兜底：首次运行 petCfg.x 是 null，渲染层拿不到窗口坐标就没法拖拽
  ipcMain.handle('pet:config', () => {
    const b = petWin && !petWin.isDestroyed() ? petWin.getBounds() : null;
    return {
      ...petCfg,
      x: b ? b.x : petCfg.x,
      y: b ? b.y : petCfg.y,
      topClip: petTopClip,
      theme: petTheme(),
    };
  });

  // 今日进度：点击角色时汇报用
  ipcMain.handle('pet:progress', () => {
    const d = new Date();
    const key = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const list = (store.tasks && store.tasks[key]) || [];
    return { total: list.length, done: list.filter((t) => t.done).length };
  });

  ipcMain.handle('pet:toggle', () => {
    togglePet();
    return petCfg.visible;
  });

  ipcMain.handle('pet:show', () => { showPet(); return true; });
  ipcMain.handle('pet:hide', () => { hidePet(); return false; });

  ipcMain.handle('pet:set-scale', (_e, scale) => applyPetScale(Number(scale) || 1));

  ipcMain.handle('pet:step-scale', (_e, dir) => applyPetScale(petCfg.scale + (Number(dir) > 0 ? 0.1 : -0.1)));

  ipcMain.handle('pet:set-pinned', (_e, next) => setPetPinned(next));

  ipcMain.handle('pet:set-bubble', (_e, next) => setPetBubble(next));

  ipcMain.on('pet:menu', () => petContextMenu());

  // 命中测试：只有落在角色本体（或显示中的气泡）上才取消穿透
  ipcMain.on('pet:hit-rects', (_e, rects) => {
    petHitRects = rects && typeof rects === 'object' ? rects : null;
    // 渲染层报上来的头顶位置就是唯一真相：150% DPI 下主进程拿到的 bounds 高度（402）
    // 和 CSS 实际 innerHeight（404）能差 2px，按公式算会让角色顶不到屏幕最上沿。
    if (petHitRects && Number.isFinite(petHitRects.headTop) && petHitRects.headTop > 0) {
      const next = Math.round(petHitRects.headTop);
      if (next !== petHeadTopPx) {
        petHeadTopPx = next;
        // 头顶位置变了（缩放/DPI 凑整）：若角色正贴在屏幕上沿，就地重新落位，别留一条缝
        if (petWin && !petWin.isDestroyed()) {
          const b = petWin.getBounds();
          const area = screen.getDisplayNearestPoint({
            x: b.x + Math.round(b.width / 2),
            y: b.y + Math.round(b.height / 2),
          }).workArea;
          const limit = area.y - petHeadTopPx;
          if (b.y <= limit + 4) placePet(b.x, Math.min(b.y, limit), area);
        }
      }
    }
    if (petIgnoring && !petDragging && petHitNow()) applyPetIgnore(false);
  });

  ipcMain.on('pet:hover', (_e, hit) => {
    if (petDragging) return;
    applyPetIgnore(!hit);
  });

  // 拖拽：渲染层给的是屏幕绝对坐标，避免累计误差
  // 拖拽：渲染层已用 RAF 节流，这里每帧最多来一次。
  // 为了把这一帧的开销压到最低：工作区只在拖拽开始时算一次、
  // 不做 getBounds 往返、不写盘、不每帧建定时器（看门狗改成 poll 里查截止时间）。
  ipcMain.on('pet:drag', (_e, { x, y } = {}) => {
    if (!petWin || petWin.isDestroyed()) return;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (!petDragging) {
      petDragging = true;
      petDragArea = screen.getDisplayNearestPoint({ x: Math.round(x), y: Math.round(y) }).workArea;
      petDragMoves = 0;
      petDragCost = 0;
      const box = petBox(petCfg.scale || 1);
      petDragW = box.w;
      petDragH = box.h;
      petDragHeadTop = petHeadTop(petCfg.scale || 1);
      petDragLastX = null;
      petDragLastY = null;
    }
    petDragDeadline = Date.now() + 2500;
    // 拖拽中允许跨显示器：窗口中心进入另一块屏幕时，把它的工作区并入约束范围。
    // 直接换成新工作区会把窗口「跳」到新屏幕边缘，合并后移动是连续的。
    const cx = x + petDragW / 2;
    const cy = y + petDragH / 2;
    if (cx < petDragArea.x || cx > petDragArea.x + petDragArea.width
        || cy < petDragArea.y || cy > petDragArea.y + petDragArea.height) {
      const next = screen.getDisplayNearestPoint({ x: Math.round(cx), y: Math.round(cy) }).workArea;
      petDragArea = unionArea(petDragArea, next);
    }
    const t = clampPetXY(x, y, petDragW, petDragH, petDragArea, petDragHeadTop);
    // 贴边被 clamp 住时坐标不变，就别再调 setBounds 了（透明窗口每次移动都要 DWM 合成）
    if (t.x === petDragLastX && t.y === petDragLastY) {
      petCfg.x = t.x;
      petCfg.y = t.y;
      return;
    }
    petDragLastX = t.x;
    petDragLastY = t.y;
    const t0 = performance.now();
    petWin.setBounds({ x: t.x, y: t.y, width: petDragW, height: petDragH }, false);
    petDragCost += performance.now() - t0;
    petDragMoves++;
    petCfg.x = t.x;
    petCfg.y = t.y;
    syncPetTopClip(petDragArea, t.y);
  });

  ipcMain.on('pet:drag-end', () => {
    petDragging = false;
    snapPet();
    // 松开后再落盘，而且合并写：用户微调位置时不会每松一次就写一次磁盘
    schedulePetSave();
    startPetPoll();
  });

  ipcMain.on('pet:drag-stats', (_e, s) => {
    const avgMs = petDragMoves ? (petDragCost / petDragMoves).toFixed(2) : '0';
    console.log('[pet][drag]', JSON.stringify({
      ...s,
      mainMoves: petDragMoves,
      mainAvgMs: Number(avgMs),
    }));
  });

  ipcMain.handle('pet:reset-pos', () => { petResetPosition(); return true; });

  // 业务事件（添加/完成/全部完成/空日期/点击）
  ipcMain.on('pet:event', (_e, payload) => {
    petEvent(payload && payload.type, payload && payload.payload);
  });

  // 主窗同步桌宠设置
  ipcMain.on('pet:apply-scale-from-settings', (_e, scale) => {
    applyPetScale(Number(scale) || 1);
  });

  ipcMain.handle('store:load', () => ({
    tasks: store.tasks,
    categories: store.categories,
    settings: store.settings,
    packaged: app.isPackaged,
    boot: bootInfo || {},
    version: app.getVersion(),
    backupDir: BACKUP_DIR,
  }));

  // 任务变更：按操作合并，而不是整包覆盖
  ipcMain.on('store:task-op', (e, op) => {
    if (!applyTaskOp(op)) return;
    saveStore();
    broadcastStore(e.sender.id);
  });

  ipcMain.handle('store:save', (e, patch) => {
    mergePatch(patch);
    const ok = saveStore();
    broadcastStore(e.sender.id);
    if (petWin && !petWin.isDestroyed()) {
      petWin.webContents.send('pet:sync', {
        scale: petCfg.scale,
        bubble: petCfg.bubble,
        pinned: petCfg.pinned,
        topClip: petTopClip,
        theme: petTheme(),
      });
    }
    return ok;
  });

  // 关闭前同步落盘
  ipcMain.on('store:flush', (e, patch) => {
    mergePatch(patch);
    saveStore();
    broadcastStore(e.sender.id);
    e.returnValue = true;
  });

  ipcMain.on('win:minimize', () => { if (win) win.minimize(); });
  ipcMain.on('win:hide', () => { saveWindowBounds(); if (win) win.hide(); });
  ipcMain.on('win:close', () => { if (win) win.close(); });

  ipcMain.handle('win:toggle-pin', () => {
    if (!win) return false;
    const next = !win.isAlwaysOnTop();
    win.setAlwaysOnTop(next, 'floating');
    store.settings.alwaysOnTop = next;
    saveStore();
    return next;
  });

  ipcMain.handle('settings:auto-launch', (_e, enabled) => setAutoLaunch(enabled));

  // 迷你窗
  ipcMain.handle('mini:toggle', () => toggleMini());
  ipcMain.on('mini:hide', hideMini);
  ipcMain.on('mini:expand', expandMini);

  // 迷你窗：返回当前尺寸与档位信息，供 UI 初始化
  ipcMain.handle('mini:bounds', () => {
    try {
      if (!miniWin || miniWin.isDestroyed()) return null;
      const b = miniGeom || miniWin.getBounds();
      return { ...b, min: MINI_MIN, max: MINI_MAX, presets: MINI_PRESETS };
    } catch (_) {
      return null;
    }
  });

  // 迷你窗：置顶开关（默认不置顶，状态记忆保存）
  ipcMain.handle('mini:pin', (_e, next) => {
    const cur = store.settings.miniPin === true;
    const value = typeof next === 'boolean' ? next : !cur;
    store.settings.miniPin = value;
    saveStore();
    try {
      if (miniWin && !miniWin.isDestroyed()) {
        miniWin.setAlwaysOnTop(value, 'floating');
      }
    } catch (_) {}
    broadcastStore();
    return value;
  });

  // 迷你窗：自绘手柄拖拽调整尺寸（透明无边框窗口原生边缘拖拽不可靠，统一走 IPC）
  ipcMain.on('mini:resize', (_e, { dx = 0, dy = 0, dir = '' } = {}) => {
    if (!miniWin || miniWin.isDestroyed()) return;
    try {
      markMiniDragging();
      const b = miniGeom || syncMiniGeom();
      if (!b) return;
      const hasW = dir.includes('w');
      const hasE = dir.includes('e');
      const hasN = dir.includes('n');
      const hasS = dir.includes('s');

      let nx = b.x;
      let ny = b.y;
      let nw = b.width;
      let nh = b.height;

      if (hasW || hasE) {
        const want = hasW ? b.width - dx : b.width + dx;
        nw = Math.round(clampMini(want, MINI_MIN.w, MINI_MAX.w));
        if (hasW) nx = b.x + (b.width - nw);
      }
      if (hasN || hasS) {
        const want = hasN ? b.height - dy : b.height + dy;
        nh = Math.round(clampMini(want, MINI_MIN.h, MINI_MAX.h));
        if (hasN) ny = b.y + (b.height - nh);
      }
      if (nw === b.width && nh === b.height && nx === b.x && ny === b.y) return;

      // 只改尺寸（东/南边）时走 setSize，省一次窗口移动
      if (nx === b.x && ny === b.y) miniWin.setSize(nw, nh, false);
      else miniWin.setBounds({ x: Math.round(nx), y: Math.round(ny), width: nw, height: nh }, false);

      miniGeom = { x: Math.round(nx), y: Math.round(ny), width: nw, height: nh };
    } catch (_) {}
  });

  // 迷你窗：档位缩放（以右下角为锚点为佳，便于小窗贴边时展开），w/h 显式传入
  ipcMain.handle('mini:size', (_e, { w, h } = {}) => {
    if (!miniWin || miniWin.isDestroyed()) return null;
    try {
      const b = miniGeom || syncMiniGeom();
      const nw = clampMini(Math.round(w || b.width), MINI_MIN.w, MINI_MAX.w);
      const nh = clampMini(Math.round(h || b.height), MINI_MIN.h, MINI_MAX.h);
      const { workArea } = screen.getDisplayMatching(b);
      let x = b.x + (b.width - nw);
      let y = b.y + (b.height - nh);
      // 档位切换后必须完整可见，否则标题栏拖不动
      x = clampMini(x, workArea.x, workArea.x + workArea.width - nw);
      y = clampMini(y, workArea.y, workArea.y + workArea.height - nh);

      miniWin.setBounds({ x: Math.round(x), y: Math.round(y), width: nw, height: nh }, true);
      miniGeom = { x: Math.round(x), y: Math.round(y), width: nw, height: nh };
      saveMiniBounds();
      return { x: Math.round(x), y: Math.round(y), w: nw, h: nh };
    } catch (_) {
      return null;
    }
  });

  // 迷你窗：重置尺寸与位置为默认（右下角、320x432）
  ipcMain.handle('mini:reset', () => {
    try {
      store.mini = { x: null, y: null, w: null, h: null };
      saveStore();
      const opened = !!(miniWin && !miniWin.isDestroyed());
      if (opened) {
        const { workArea } = screen.getPrimaryDisplay();
        const x = workArea.x + workArea.width - MINI_W - 18;
        const y = workArea.y + workArea.height - MINI_H - 18;
        miniWin.setBounds({ x, y, width: MINI_W, height: MINI_H }, true);
        miniGeom = { x, y, width: MINI_W, height: MINI_H };
        miniWin.show();
        setMiniVisible(true);
        miniWin.focus();
        miniWin.webContents.send('mini:refresh');
      }
      return { w: MINI_W, h: MINI_H, opened };
    } catch (_) {
      return null;
    }
  });

  ipcMain.handle('app:set-theme-mode', (_e, mode) => {
    nativeTheme.themeSource = mode === 'dark' ? 'dark' : mode === 'light' ? 'light' : 'system';
    try {
      win?.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#1b1917' : '#f6f2ec');
    } catch (_) {}
    return nativeTheme.shouldUseDarkColors;
  });

  ipcMain.handle('app:system-dark', () => nativeTheme.shouldUseDarkColors);

  // 导出：保存对话框 + 写文件
  ipcMain.handle('file:save', async (_e, { content, defaultName, filters }) => {
    try {
      const { canceled, filePath } = await dialog.showSaveDialog(win, {
        defaultPath: path.join(app.getPath('desktop'), defaultName),
        filters: filters || [{ name: '全部文件', extensions: ['*'] }],
      });
      if (canceled || !filePath) return { ok: false };
      fs.writeFileSync(filePath, content, 'utf8');
      return { ok: true, path: filePath };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('file:open-json', async () => {
    try {
      const { canceled, filePaths } = await dialog.showOpenDialog(win, {
        properties: ['openFile'],
        filters: [{ name: 'JSON', extensions: ['json'] }],
      });
      if (canceled || !filePaths.length) return { ok: false };
      const content = fs.readFileSync(filePaths[0], 'utf8');
      return { ok: true, path: filePaths[0], content };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('app:open-backup-dir', async () => {
    try {
      fs.mkdirSync(BACKUP_DIR, { recursive: true });
      await shell.openPath(BACKUP_DIR);
      return true;
    } catch (_) {
      return false;
    }
  });

  ipcMain.handle('app:backup-list', () => listBackups().map((b) => b.date).reverse());
  ipcMain.handle('app:backup-now', () => backupNow());

  // 自动更新：设置页手动检查 + 下载完成后重启安装
  ipcMain.handle('app:check-updates', async () => {
    if (!autoUpdater || !app.isPackaged) return { ok: false, dev: true };
    try {
      const res = await autoUpdater.checkForUpdates();
      return { ok: true, version: (res && res.updateInfo && res.updateInfo.version) || '' };
    } catch (_) {
      return { ok: false };
    }
  });

  ipcMain.on('app:install-update', () => {
    try {
      if (autoUpdater) autoUpdater.quitAndInstall(false, true);
    } catch (_) {}
  });
}

// ---------------------------------------------------------------------------
// 生命周期
// ---------------------------------------------------------------------------
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', showWindow);

  app.whenReady().then(() => {
    const bootInfo = loadStore();
    syncAutoLaunchOnBoot();
    backupDaily();

    nativeTheme.themeSource =
      store.settings.themeMode === 'dark' ? 'dark'
        : store.settings.themeMode === 'light' ? 'light' : 'system';

    const openedAtLogin = isLoginLaunch();
    console.log('[boot]', openedAtLogin ? '开机静默启动' : '用户手动启动');

    // 托盘无论何种启动方式都要先建好：它是静默启动时用户找回主窗的保底入口。
    createWindow({ show: !openedAtLogin });
    createTray();
    registerIpc(bootInfo);
    setupAutoUpdater();

    // 和大人：读取独立配置
    loadPetCfg();
    if (openedAtLogin) {
      // 开机只露小窗和桌宠；桌宠仅在用户没有手动关闭过的情况下唤出
      setTimeout(() => createMiniWindow(), 200);
      if (!petCfg.userHidden) {
        setTimeout(() => showPet(), 600);
      }
    } else {
      // 手动打开：主窗已显示，小窗按上次开关状态还原
      if (store.settings.miniVisible !== false) {
        setTimeout(() => createMiniWindow(), 200);
      }
      if (petCfg.visible) {
        setTimeout(() => createPetWindow(), 600);
      }
    }

    try {
      globalShortcut.register('CommandOrControl+Shift+N', () => toggleMini());
      globalShortcut.register('CommandOrControl+Shift+M', () => showWindow());
    } catch (_) {}

    app.on('activate', () => {
      // 静默启动时主窗是隐藏但存在的，点击 Dock/任务栏图标也应能把它唤出来
      if (!win || win.isDestroyed()) createWindow();
      else showWindow();
    });
  });

  app.on('before-quit', () => {
    isQuitting = true;
    saveWindowBounds();
    saveStore();
    globalShortcut.unregisterAll();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });}
