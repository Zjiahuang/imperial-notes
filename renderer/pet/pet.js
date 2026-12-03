'use strict';

/* ---------------------------------------------------------------------------
   和大人桌宠 · 渲染层
   - 动画：直接播原项目导出的 animated WebP，按 layout.js 给的画布坐标摆放
   - 缩放：只改 .stage 的 transform: scale()，图片不重采样，高分屏也清晰
   - 穿透：自己做命中测试（当前帧的矩形），只在角色本体上取消鼠标穿透
   - 拖拽：pointerdown 记录屏幕坐标，移动时把窗口绝对坐标发给主进程
   -------------------------------------------------------------------------- */

const petApi = window.api;

const ANIM_FILES = {
  甩飞: 'thrown',
  '甩飞-左': 'thrown-left',
  '待机-牢房': 'idle-jail',
  '待机-牢房-左': 'idle-jail-left',
  '待机-官服': 'idle',
  '点击-拱手': 'bow',
  银票打手: 'slap',
  常服进门: 'changfu',
  递古董: 'gift',
  斗嘴: 'douzui',
  琉璃厂: 'liulichang',
  跪舔: 'kneel',
  常服算账: 'suanzhang',
  塞银票: 'saiyinhpiao',
  拍马屁: 'paimapi',
  被参一本: 'beican',
  网住大肥鱼: 'netcatch',
  '网住大肥鱼-左': 'netcatch-left',
  府里数银: 'shuyin',
  点钞: 'dianchao',
  工作掏出: 'work-start',
  工作循环: 'work-loop',
  工作收起: 'work-end',
  工作过渡: 'work-tail',
  '待机-呼吸': 'idle',
  '待机-捻须': 'idle-nianxu',
  '待机-背手': 'idle-beishou',
  '待机-打哈欠': 'idle-hachian',
  '待机-数朝珠': 'idle-shuzhu',
};

// 待机时随机穿插的小动作（播完回主循环）
const IDLE_VARIANTS = ['idle-nianxu', 'idle-beishou', 'idle-shuzhu', 'idle-hachian'];
// 点击角色随机播的动作
const CLICK_ANIMS = ['bow', 'gift', 'douzui', 'kneel'];

/* ---------------- 台词库 ---------------- */
const LINES = {
  add: ['主子，这折子记下了。', '这一本奴才替您搁在头里。', '记上了记上了，主子只管批。'],
  done: ['已批阅。', '主子英明。', '准奏！', '这一本批得痛快。'],
  allDone: ['今日奏折全部批完，主子好雅兴！', '主子今日勤政，折子全清了！'],
  empty: ['今日无事，退朝～', '这一日没折子，主子歇着吧。'],
  click: ['该批折子了。', '奴才在呢，主子有什么吩咐？', '主子，今日的折子可还多着呢。', '要奴才给您算算账么？'],
  dizzy: ['别戳啦别戳啦，臣的头要晕了！', '主子，再戳臣就要告老还乡了！'],
  time: ['批折子伤神，主子要不要喝口茶？', '微臣时刻为您待命。', '臣在！主子有何吩咐？'],
};

const FACES = [
  '01-招牌笑', '02-算计', '03-惊讶', '04-委屈',
  '05-得意', '06-恼怒', '07-害怕', '08-困倦',
];

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

/* ---------------- DOM ---------------- */
const stageEl = document.getElementById('stage');
const mirrorEl = document.getElementById('mirror');
const animEl = document.getElementById('anim');
const bubbleEl = document.getElementById('bubble');
const bubbleTextEl = document.getElementById('bubbleText');
const bubbleFaceEl = document.getElementById('bubbleFace');

const LAYOUT = window.PET_LAYOUT || {};
const CANVAS = { w: 278, h: 306 };
// idle 帧可见像素的顶边（画布坐标），用于告诉主进程「角色头顶在窗口哪儿」，
// 让窗口能上探到屏幕外，把头顶刚好顶到屏幕最上沿。取固定值，不跟当前动作的包围盒跳。
const HEAD_IN_CANVAS = 43;

let scale = 1;
let bubbleOn = true;
let currentName = '';
let currentMeta = null;
let onceTimer = null;
let idleTimer = null;
let bubbleTimer = null;
let lastHover = null;

/* ---------------- 动画 ---------------- */
function metaOf(name) {
  const file = ANIM_FILES[name] || name;
  const m = LAYOUT[file] || LAYOUT.idle || {};
  return {
    file,
    left: m.left || 0,
    top: m.top || 0,
    width: m.width || CANVAS.w,
    height: m.height || CANVAS.h,
    durationMs: m.durationMs || 0,
  };
}

/**
 * 帧图摆放：一律 1:1 铺满 278x306 画布。
 * layout.json 里的 left/top/width/height 是「该动画所有帧可见像素的并集包围盒」，
 * 各动画宽窄不一（idle 198 / breath 166 / idle-hachian 240），
 * 早期误把它当成 <img> 的拉伸目标，结果每换一个动作角色就被非等比挤压一次，
 * 既变形又让头顶位置忽高忽低。包围盒只用于命中测试（见 bodyRect）。
 */
function applyMeta() {
  animEl.style.left = '0px';
  animEl.style.top = '0px';
  animEl.style.width = `${CANVAS.w}px`;
  animEl.style.height = `${CANVAS.h}px`;
}

/** 当前帧可见像素在窗口内的矩形（含缩放），用于命中测试与上报主进程 */
function bodyRect() {
  const s = stageEl.getBoundingClientRect();
  const m = currentMeta || { left: 0, top: 0, width: CANVAS.w, height: CANVAS.h };
  const sx = s.width / CANVAS.w;
  const sy = s.height / CANVAS.h;
  return {
    left: s.left + m.left * sx,
    top: s.top + m.top * sy,
    width: m.width * sx,
    height: m.height * sy,
  };
}

function setAnim(name, { once = false } = {}) {
  const meta = metaOf(name);
  const src = `animations/${meta.file}.${meta.file === 'idle-static' ? 'png' : 'webp'}`;
  if (animEl.getAttribute('src') !== src) animEl.src = src;
  applyMeta(meta);
  currentName = name;
  currentMeta = meta;

  clearTimeout(onceTimer);
  if (once) {
    // animated WebP 会自己循环，这里按真实时长掐断，播完回到待机
    const ms = Math.max(600, meta.durationMs || 1800);
    onceTimer = setTimeout(() => setIdle(), ms);
  }
  pushHitRects();
}

/**
 * 把命中矩形（相对窗口）报给主进程。
 * Windows 下透明窗口拿不到转发的 mousemove，只能由主进程按这个矩形轮询光标。
 */
function pushHitRects() {
  const a = bodyRect();
  const s = stageEl.getBoundingClientRect();
  const sx = s.width / CANVAS.w;
  const rects = {
    anim: { l: a.left, t: a.top, w: a.width, h: a.height },
    bubble: null,
    headTop: s.top + HEAD_IN_CANVAS * sx,
  };
  if (bubbleOn && bubbleEl.classList.contains('show')) {
    const b = bubbleEl.getBoundingClientRect();
    rects.bubble = { l: b.left, t: b.top, w: b.width, h: b.height };
  }
  petApi.petHitRects(rects);
}

function setIdle() {
  setAnim('待机-官服', { once: false });
  scheduleIdleVariant();
}

function scheduleIdleVariant() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (currentName !== '待机-官服') return;
    setAnim(pick(IDLE_VARIANTS), { once: true });
  }, 7000 + Math.random() * 9000);
}

/* ---------------- 气泡 ---------------- */
const BUBBLE_COOLDOWN = 1000; // 气泡消失后的冷却，避免连点闪烁
let bubbleFreeAt = 0;

function bubbleReady() {
  return Date.now() >= bubbleFreeAt;
}

function showBubble(text, duration = 3600, force = false) {
  if (!bubbleOn || !text) return false;
  // 气泡还在显示、或刚消失不到 1 秒，就不再叠新气泡（彩蛋可以强行插播）
  if (!force && !bubbleReady()) return false;
  duration = Math.min(5000, Math.max(3000, duration));
  bubbleFreeAt = Date.now() + duration + BUBBLE_COOLDOWN;
  bubbleTextEl.textContent = text;
  bubbleFaceEl.src = `expressions/${pick(FACES)}.png`;
  bubbleEl.hidden = false;
  // 强制回流，保证淡入过渡生效
  void bubbleEl.offsetWidth;
  bubbleEl.classList.add('show');
  pushHitRects();
  clearTimeout(bubbleTimer);
  bubbleTimer = setTimeout(() => {
    bubbleEl.classList.remove('show');
    pushHitRects();
    setTimeout(() => { if (!bubbleEl.classList.contains('show')) bubbleEl.hidden = true; }, 240);
  }, duration);
  return true;
}

/* ---------------- 缩放 ---------------- */
// 气泡底部与帽顶之间留的空隙（DIP）。画布顶部有 43px 透明留白，
// 早先按「画布顶边」定位气泡，等于把气泡顶到留白上沿，离帽顶差出一大截。
const BUBBLE_GAP = 8;

function setScale(next) {
  scale = Math.max(0.5, Math.min(1.5, Number(next) || 1));
  stageEl.style.setProperty('--pet-scale', String(scale));
  // 帽顶距窗口底 = (306 - 43) * scale，气泡底边就压在帽顶上方 BUBBLE_GAP 处
  const bubbleBottom = Math.round((CANVAS.h - HEAD_IN_CANVAS) * scale + BUBBLE_GAP);
  document.documentElement.style.setProperty('--bubble-bottom', `${bubbleBottom}px`);
  requestAnimationFrame(pushHitRects);
}

/* ---------------- 命中测试（决定是否让鼠标穿透） ---------------- */
function hitTest(clientX, clientY) {
  const pad = 4;
  const r = bodyRect();
  if (clientX >= r.left - pad && clientX <= r.left + r.width + pad
      && clientY >= r.top - pad && clientY <= r.top + r.height + pad) return true;
  // 显示中的气泡也算命中，避免点台词时穿透到桌面
  if (bubbleOn && bubbleEl.classList.contains('show')) {
    const b = bubbleEl.getBoundingClientRect();
    if (clientX >= b.left && clientX <= b.right && clientY >= b.top && clientY <= b.bottom) return true;
  }
  return false;
}

function updateHover(clientX, clientY) {
  const hit = hitTest(clientX, clientY);
  if (hit === lastHover) return;
  lastHover = hit;
  document.body.classList.toggle('hover', hit);
  petApi.petHover(hit);
}

/* ---------------- 交互 ---------------- */
let drag = null;
let dragToken = 0;
let dragWatchdog = 0;

/* 点击 / 拖拽判定阈值 */
const TAP_MS = 200;        // 短于这个时间算点击
const TAP_PX = 5;          // 位移小于这个距离算没动
const HOLD_TIMER = 200;    // 按住超过这个时间进入拖拽模式

let clickStamps = [];      // 用于识别「2 秒内连点」

/* ---------------- 拖拽坐标发送：RAF 节流 ----------------
 * mousemove 在 150% 缩放下可以到 120Hz+，每次都发 IPC 会把主进程打满。
 * 这里只记录「最新目标坐标」，每帧最多发一次，跟手度不受影响。
 */
let dragPending = null;
let dragRaf = 0;
let dragIpcCount = 0;
let dragProbe = null;
let dragMoveEvents = 0;   // 原始 pointermove 次数（对比 RAF 节流后的 IPC 次数）

function queueDrag(x, y) {
  dragPending = { x, y };
  if (!dragRaf) dragRaf = requestAnimationFrame(flushDrag);
}

function flushDrag() {
  dragRaf = 0;
  if (!dragPending) return;
  const p = dragPending;
  dragPending = null;
  dragIpcCount++;
  petApi.petDrag(p);
}

/* 拖拽期间采样 rAF 帧间隔，结束时算平均/95 分位帧率，用来客观验收「跟手不掉帧」 */
function startDragProbe() {
  dragIpcCount = 0;
  dragMoveEvents = 0;
  dragProbe = { raf: 0, frames: [] };
  const tick = (t) => {
    if (!dragProbe) return;
    dragProbe.frames.push(t);
    dragProbe.raf = requestAnimationFrame(tick);
  };
  dragProbe.raf = requestAnimationFrame(tick);
}

function stopDragProbe() {
  if (!dragProbe) return;
  const { raf, frames } = dragProbe;
  dragProbe = null;
  cancelAnimationFrame(raf);
  if (frames.length < 4) return;
  const deltas = [];
  for (let i = 1; i < frames.length; i++) deltas.push(frames[i] - frames[i - 1]);
  const sorted = deltas.slice().sort((a, b) => a - b);
  const avg = deltas.reduce((a, b) => a + b, 0) / deltas.length;
  const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
  petApi.petDragStats({
    frames: frames.length,
    avgFps: Number((1000 / avg).toFixed(1)),
    p95Ms: Number(p95.toFixed(1)),
    maxMs: Number(sorted[sorted.length - 1].toFixed(1)),
    moves: dragMoveEvents,
    ipc: dragIpcCount,
  });
}

function enterDragMode() {
  if (!drag || drag.dragging) return;
  drag.dragging = true;
  document.body.classList.add('grabbing');
  mirrorEl.classList.add('lifted');
  startDragProbe();
}

function onPointerDown(e) {
  if (e.button !== 0) return;
  if (!hitTest(e.clientX, e.clientY)) return;

  const token = ++dragToken;
  drag = {
    token,
    t0: Date.now(),
    screenX: e.screenX,
    screenY: e.screenY,
    clientX: e.clientX,
    clientY: e.clientY,
    winX: 0,
    winY: 0,
    dragging: false,
    moved: false,
    holdTimer: 0,
    id: e.pointerId,
  };

  petApi.petConfig().then((cfg) => {
    // 快速按下/松开/再按下时，旧请求可能晚于新请求返回；不能污染新 drag。
    if (!drag || drag.token !== token) return;
    drag.winX = cfg.x;
    drag.winY = cfg.y;
    drag.hasWin = Number.isFinite(cfg.x) && Number.isFinite(cfg.y);
  });

  // 按住不动超过 200ms 也算拖拽（防误触：想拖但手没动的人不会被判成点击）
  drag.holdTimer = setTimeout(() => {
    if (drag && !drag.moved) enterDragMode();
  }, HOLD_TIMER);
  // 主进程有强制收尾，但渲染层自己的 lifted/grabbing 状态也要有人清。
  dragWatchdog = setTimeout(() => {
    if (drag && drag.token === token) finishDrag(null);
  }, 3000);

  try { animEl.setPointerCapture(e.pointerId); } catch (_) {}
}

function onPointerMove(e) {
  if (!drag) {
    updateHover(e.clientX, e.clientY);
    return;
  }

  // pointerup 丢失（拖拽时窗口跟着鼠标跑，个别情况下收不到抬起）会卡在拖拽态，
  // 表现为「松开鼠标后角色还粘着光标」；这里用 buttons===0 自查并就地收尾
  if (e.buttons === 0) {
    finishDrag(e);
    return;
  }

  const dx = e.screenX - drag.screenX;
  const dy = e.screenY - drag.screenY;

  if (!drag.dragging && Math.hypot(dx, dy) > TAP_PX) {
    drag.moved = true;
    enterDragMode();
  }

  if (drag.dragging) {
    dragMoveEvents++;
    // 窗口起始坐标是按下时异步取回来的，还没到手就先不发，否则会算出 0+dx 把窗口甩到左上角
    if (drag.hasWin) queueDrag(drag.winX + dx, drag.winY + dy);
  }
}

/** 就地收尾（抬起事件丢了 / 正常抬起都走这里） */
function finishDrag(e) {
  if (!drag) return;
  const d = drag;
  drag = null;
  clearTimeout(d.holdTimer);
  clearTimeout(dragWatchdog);
  dragWatchdog = 0;
  document.body.classList.remove('grabbing');
  mirrorEl.classList.remove('lifted');
  if (dragRaf) { cancelAnimationFrame(dragRaf); dragRaf = 0; }
  dragPending = null;
  if (e) { try { animEl.releasePointerCapture(e.pointerId); } catch (_) {} }

  const wasDragging = d.dragging;
  if (wasDragging) {
    stopDragProbe();
    playLanding();
    petApi.petDragEnd();
    return false;
  }
  const dt = Date.now() - d.t0;
  const dist = e ? Math.hypot(e.screenX - d.screenX, e.screenY - d.screenY) : 999;
  if (dt <= TAP_MS && dist <= TAP_PX) {
    onPetClick();
    return true;
  }
  return false;
}

function onPointerUp(e) {
  finishDrag(e);
}

function playLanding() {
  mirrorEl.classList.remove('landing');
  void mirrorEl.offsetWidth;
  mirrorEl.classList.add('landing');
  setTimeout(() => mirrorEl.classList.remove('landing'), 360);
}

function playShake() {
  mirrorEl.classList.remove('shake');
  void mirrorEl.offsetWidth;
  mirrorEl.classList.add('shake');
  setTimeout(() => mirrorEl.classList.remove('shake'), 420);
}

/* ---------------- 点击回应：四类输出 ---------------- */
async function onPetClick() {
  // 2 秒内连点超过 3 次 → 彩蛋
  const now = Date.now();
  clickStamps = clickStamps.filter((t) => now - t < 2000);
  clickStamps.push(now);

  if (clickStamps.length > 3) {
    clickStamps = [];
    setAnim('斗嘴', { once: true });
    showBubble(pick(LINES.dizzy), 3600, true);
    return;
  }

  const out = await buildClickOutput();
  playShake();
  if (out.anim) setAnim(out.anim, { once: true });
  showBubble(out.text, out.duration || 3600);
}

async function buildClickOutput() {
  const roll = Math.random();

  // 类型 D：时间问候（约 15%）
  if (roll < 0.15) {
    const h = new Date().getHours();
    if (h >= 5 && h < 11) return { text: '主子早安，该阅今日的折子了。' };
    if (h >= 22 || h < 5) return { text: '夜深了，主子早些歇息，明日再批也不迟。' };
    return { text: pick(LINES.time) };
  }

  // 类型 A：汇报今日进度（约 35%）
  if (roll < 0.5) {
    try {
      const p = await petApi.petProgress();
      const left = Math.max(0, (p.total || 0) - (p.done || 0));
      if (!p.total) return { text: '今日还没折子，主子写一份吧。' };
      if (left === 0) return { text: '今日奏折已全部批完，主子圣明！' };
      return { text: `主子，今日还有 ${left} 份折子未批呢。` };
    } catch (_) {
      // 拿不到数据就退回古风台词
    }
  }

  // 类型 B：纯古风台词
  return { text: pick(LINES.click) };
}

/* ---------------- 主进程事件 ---------------- */
function bindApi() {
  petApi.onPetSync((d) => {
    if (typeof d.scale === 'number') setScale(d.scale);
    if (d.theme) applyTheme(d.theme);
    if (typeof d.topClip === 'number') applyTopClip(d.topClip);
    if (typeof d.bubble === 'boolean') {
      bubbleOn = d.bubble;
      if (!bubbleOn) {
        bubbleEl.classList.remove('show');
        bubbleEl.hidden = true;
      }
    }
  });

  petApi.onPetClip((px) => applyTopClip(px));

  petApi.onPetEvent(({ type }) => {
    switch (type) {
      case 'add':
        setAnim('常服算账', { once: true });
        showBubble(pick(LINES.add));
        break;
      case 'done':
        setAnim('点击-拱手', { once: true });
        showBubble(pick(LINES.done), 2000);
        break;
      case 'allDone':
        setAnim('点钞', { once: true });
        showBubble(pick(LINES.allDone), 3600);
        break;
      case 'empty':
        setAnim('待机-打哈欠', { once: true });
        showBubble(pick(LINES.empty), 2800);
        break;
      case 'say':
        showBubble(pick(LINES.click));
        break;
      default:
        break;
    }
  });
}

/* ---------------- 启动 ---------------- */
async function init() {
  const cfg = await petApi.petConfig();
  setScale(cfg.scale || 1);
  bubbleOn = cfg.bubble !== false;
  applyTheme(cfg.theme);
  applyTopClip(cfg.topClip || 0);

  setAnim('待机-官服', { once: false });

  animEl.addEventListener('load', pushHitRects);
  window.addEventListener('resize', () => requestAnimationFrame(pushHitRects));

  // 绑在 window 上：真实鼠标的事件目标可能是 body/气泡/角色，统一用 hitTest 过滤，
  // 不依赖具体元素能否成为命中目标（踩过：.anim 设 pointer-events:none 导致点击全丢）
  window.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerUp);

  // 右键菜单交给主进程用系统原生菜单，样式与 Windows 一致
  window.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    petApi.petMenu();
  });

  // 鼠标离开窗口时也要把穿透打开，避免窗口一直"抓住"鼠标
  window.addEventListener('pointerleave', () => {
    if (drag) return;
    if (lastHover !== false) {
      lastHover = false;
      document.body.classList.remove('hover');
      petApi.petHover(false);
    }
  });

  bindApi();
}

function applyTheme(theme) {
  if (!theme) return;
  if (theme.accent) document.documentElement.dataset.accent = theme.accent;
  document.documentElement.dataset.mode = theme.dark ? 'dark' : 'light';
}

/* 窗口探出屏幕上沿时，把气泡整体往下挪，保证台词不被裁掉 */
function applyTopClip(px) {
  const v = Math.max(0, Number(px) || 0);
  document.documentElement.style.setProperty('--bubble-drop', `${v}px`);
}

init();
