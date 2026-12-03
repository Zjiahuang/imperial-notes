'use strict';

/* ==========================================================================
   今日奏折（迷你窗）· 只针对「今天」
   ========================================================================== */

const S = NP.state;
const refs = {};

let addCat = null;
let lastDeleted = null;

const catOrder = (id) => {
  const c = NP.catOf(id);
  return c ? c.order : 999;
};

function sortedForToday() {
  const list = S.tasks[NP.todayKey()] || [];
  const undone = list
    .filter((t) => !t.done)
    .sort((a, b) => catOrder(a.categoryId) - catOrder(b.categoryId)
      || (a.order ?? 0) - (b.order ?? 0)
      || (a.createdAt || 0) - (b.createdAt || 0));
  const done = list
    .filter((t) => t.done)
    .sort((a, b) => (a.doneAt || 0) - (b.doneAt || 0));
  return { undone, done, total: list.length };
}

function renderCount() {
  const list = S.tasks[NP.todayKey()] || [];
  const total = list.length;
  const done = list.filter((t) => t.done).length;
  refs.mDone.textContent = String(done);
  refs.mTotal.textContent = String(total);
  refs.mBar.style.width = total ? `${Math.round((done / total) * 100)}%` : '0%';
}

function renderList(flip = false) {
  const { undone, done, total } = sortedForToday();

  const before = new Map();
  if (flip) {
    for (const n of refs.list.children) before.set(n.dataset.id, n.getBoundingClientRect());
  }
  const nodes = new Map();
  for (const n of Array.from(refs.list.children)) nodes.set(n.dataset.id, n);

  const frag = document.createDocumentFragment();
  for (const t of [...undone, ...done]) {
    let node = nodes.get(t.id);
    if (node) {
      nodes.delete(t.id);
      if (!node.classList.contains('editing')) NP.updateTaskNode(node, t);
    } else {
      node = NP.createTaskNode(t);
      node.dataset.enter = '1';
    }
    frag.appendChild(node);
  }
  refs.list.replaceChildren(frag);

  if (flip) {
    for (const n of refs.list.children) {
      const first = before.get(n.dataset.id);
      if (!first) continue;
      const dy = first.top - n.getBoundingClientRect().top;
      if (Math.abs(dy) > 0.5) {
        n.animate(
          [{ transform: `translateY(${dy}px)` }, { transform: 'translateY(0)' }],
          { duration: 360, easing: 'cubic-bezier(.22, 1, .36, 1)' }
        );
      }
    }
  }

  for (const n of refs.list.children) {
    if (n.dataset.enter === '1') {
      delete n.dataset.enter;
      n.animate(
        [{ opacity: 0, transform: 'translateY(-6px)' }, { opacity: 1, transform: 'none' }],
        { duration: 220, easing: 'cubic-bezier(.22, 1, .36, 1)' }
      );
    }
  }

  const empty = total === 0;
  refs.empty.hidden = !empty;
  refs.list.hidden = empty;

  renderCount();
}

function updateCatPick() {
  const c = NP.catOf(addCat);
  refs.catDot.style.setProperty('--c', c ? c.color : 'var(--ink-3)');
  refs.catPick.title = `分类：${c ? c.name : '未分类'}`;
}

/* ---------------- 操作 ---------------- */
function addTask(text) {
  const key = NP.todayKey();
  const arr = S.tasks[key] || (S.tasks[key] = []);
  const maxOrder = arr.reduce((m, t) => Math.max(m, t.order ?? 0), -1);
  const task = {
    id: NP.uid(),
    text,
    done: false,
    createdAt: Date.now(),
    categoryId: addCat && NP.catOf(addCat) ? addCat : null,
    order: maxOrder + 1,
  };
  arr.push(task);
  NP.taskOp({ type: 'add', key, task });
  renderList();
  requestAnimationFrame(() => { refs.list.scrollTop = refs.list.scrollHeight; });
}

async function toggle(id) {
  const task = (S.tasks[NP.todayKey()] || []).find((t) => t.id === id);
  if (!task) return;
  const node = refs.list.querySelector(`.task[data-id="${CSS.escape(id)}"]`);
  if (!node) return;
  await NP.toggleTask(node, task, renderCount, NP.todayKey());
  renderList(true);
}

function removeTask(id) {
  const key = NP.todayKey();
  const arr = S.tasks[key];
  if (!arr) return;
  const idx = arr.findIndex((t) => t.id === id);
  if (idx < 0) return;

  const [task] = arr.splice(idx, 1);
  if (!arr.length) delete S.tasks[key];
  lastDeleted = { task, key, idx };
  NP.taskOp({ type: 'delete', key, id: task.id });
  renderList();

  NP.toast(`已撤下「${NP.truncate(task.text)}」`, {
    id: 'mini-undo',
    action: '撤销',
    duration: 4000,
    onAction: undoDelete,
  });
}

function undoDelete() {
  if (!lastDeleted) return;
  const { task, key, idx } = lastDeleted;
  lastDeleted = null;
  const arr = S.tasks[key] || (S.tasks[key] = []);
  arr.splice(Math.min(idx, arr.length), 0, task);
  NP.taskOp({ type: 'restore', key, task, index: idx });
  renderList();
  const row = refs.list.querySelector(`.task[data-id="${CSS.escape(task.id)}"]`);
  if (row) {
    row.classList.add('flash');
    setTimeout(() => row.classList.remove('flash'), 1200);
  }
  NP.toast('已放回原处');
}

/* ---------------- 尺寸：拖拽手柄 + 档位缩放 ---------------- */
let zoomPresets = [
  { w: 300, h: 380 },
  { w: 380, h: 500 },
  { w: 460, h: 620 },
];
let drag = null;

async function refreshZoomUI() {
  try {
    const b = await window.api.miniBounds();
    if (!b) return;
    if (Array.isArray(b.presets) && b.presets.length) zoomPresets = b.presets;
    const maxW = zoomPresets[zoomPresets.length - 1].w;
    const atMax = b.width >= maxW - 2;
    refs.zoomIn.hidden = atMax;
    refs.zoomOut.hidden = !atMax;
    refs.zoomBtn.title = atMax ? '缩小到最小档' : '放大到下一档';
    refs.zoomBtn.dataset.atMax = atMax ? '1' : '0';
  } catch (_) {}
}

function refreshPinUI(pinned) {
  const on = pinned === true;
  const btn = refs.pinBtn;
  if (!btn) return;
  btn.classList.toggle('on', on);
  btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  btn.title = on ? '取消置顶' : '置顶小窗';
}

async function togglePin() {
  const value = await window.api.pinMini();
  refreshPinUI(value);
  NP.toast(value ? '小窗已置顶' : '小窗已取消置顶', { duration: 1400 });
}

async function zoomStep() {
  const b = await window.api.miniBounds();
  if (!b) return;
  // 找到当前尺寸落在哪一档，再切到下一档（到最后一档后回到第一档）
  let idx = 0;
  let best = Infinity;
  zoomPresets.forEach((p, i) => {
    const d = Math.abs(p.w - b.width) + Math.abs(p.h - b.height);
    if (d < best) { best = d; idx = i; }
  });
  const next = b.width >= zoomPresets[zoomPresets.length - 1].w - 2
    ? 0
    : Math.min(idx + 1, zoomPresets.length - 1);

  await window.api.sizeMini(zoomPresets[next]);
  await refreshZoomUI();
}

function flushResize() {
  if (!drag) return;
  const { dx, dy, dir } = drag;
  drag.dx = 0;
  drag.dy = 0;
  if (dx || dy) {
    window.api.resizeMini({ dx, dy, dir });
    drag.lastSent = performance.now();
  }
}

// 高刷屏上 rAF 能到 150+ fps，每次 resize 在主进程约 5ms，
// 不节流会把主进程压满反而更卡；这里按 ~60fps 合并发送。
const RESIZE_INTERVAL = 1000 / 60;

function scheduleResize() {
  if (!drag || drag.timer) return;
  const wait = Math.max(0, RESIZE_INTERVAL - (performance.now() - (drag.lastSent || 0)));
  drag.timer = setTimeout(() => {
    if (!drag) return;
    drag.timer = 0;
    flushResize();
  }, wait);
}

function onResizeMove(e) {
  if (!drag) return;
  drag.dx += e.screenX - drag.lastX;
  drag.dy += e.screenY - drag.lastY;
  drag.lastX = e.screenX;
  drag.lastY = e.screenY;
  scheduleResize();
}

function onResizeEnd() {
  if (!drag) return;
  if (drag.timer) clearTimeout(drag.timer);
  flushResize();
  const h = drag.handle;
  try { h.releasePointerCapture(drag.pointerId); } catch (_) {}
  drag = null;
  document.body.classList.remove('is-resizing');
  window.removeEventListener('pointermove', onResizeMove);
  window.removeEventListener('pointerup', onResizeEnd);
  window.removeEventListener('pointercancel', onResizeEnd);
  refreshZoomUI();
}

function bindResizeHandles() {
  for (const h of document.querySelectorAll('.rs')) {
    h.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      drag = {
        dir: h.dataset.dir,
        lastX: e.screenX,
        lastY: e.screenY,
        dx: 0,
        dy: 0,
        timer: 0,
        lastSent: 0,
        pointerId: e.pointerId,
        handle: h,
      };
      try { h.setPointerCapture(e.pointerId); } catch (_) {}
      document.body.classList.add('is-resizing');
      window.addEventListener('pointermove', onResizeMove);
      window.addEventListener('pointerup', onResizeEnd);
      window.addEventListener('pointercancel', onResizeEnd);
    });
  }
}

/* ---------------- 分类菜单 ---------------- */
function openCatMenu() {
  const menu = refs.catMenu;
  menu.replaceChildren();
  const opts = [{ id: null, name: '未分类', color: 'var(--ink-3)' }, ...NP.sortedCats()];
  for (const c of opts) {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.cat = c.id || '';
    if ((addCat || null) === (c.id || null)) b.classList.add('on');
    const dot = document.createElement('span');
    dot.className = 'f-dot';
    dot.style.setProperty('--c', c.color);
    b.appendChild(dot);
    b.appendChild(document.createTextNode(c.name));
    menu.appendChild(b);
  }
  menu.hidden = false;
}

/* ---------------- 事件 ---------------- */
function bind() {
  refs.list.addEventListener('click', (e) => {
    const node = e.target.closest('.task');
    if (!node) return;
    if (e.target.closest('.check')) { toggle(node.dataset.id); return; }
    if (e.target.closest('.del')) { removeTask(node.dataset.id); return; }
    if (e.target.closest('.task-main')) {
      const task = (S.tasks[NP.todayKey()] || []).find((t) => t.id === node.dataset.id);
      NP.startEdit(node, task, () => renderList(), NP.todayKey());
    }
  });

  refs.form.addEventListener('submit', (e) => {
    e.preventDefault();
    const v = refs.input.value.trim();
    if (!v) { refs.input.focus(); return; }
    addTask(v);
    refs.input.value = '';
    refs.input.focus();
  });

  refs.catPick.addEventListener('click', (e) => {
    e.stopPropagation();
    if (refs.catMenu.hidden) openCatMenu();
    else refs.catMenu.hidden = true;
  });

  refs.catMenu.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    addCat = b.dataset.cat || null;
    S.settings.miniLastCat = addCat || '';
    NP.persist();
    updateCatPick();
    refs.catMenu.hidden = true;
    refs.input.focus();
  });

  document.addEventListener('click', (e) => {
    if (!refs.catMenu.hidden && !e.target.closest('#mCatMenu') && !e.target.closest('#mCatPick')) {
      refs.catMenu.hidden = true;
    }
  });

  document.getElementById('expandBtn').addEventListener('click', () => window.api.expandFromMini());
  document.getElementById('hideBtn').addEventListener('click', () => window.api.hideMini());
  refs.zoomBtn.addEventListener('click', () => { zoomStep(); });
  refs.pinBtn.addEventListener('click', () => { togglePin(); });
  bindResizeHandles();
  window.addEventListener('resize', () => {
    clearTimeout(bind._t);
    bind._t = setTimeout(refreshZoomUI, 120);
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!refs.catMenu.hidden) { refs.catMenu.hidden = true; return; }
      if (document.activeElement === refs.input) { refs.input.blur(); return; }
      window.api.hideMini();
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') {
      e.preventDefault();
      refs.input.focus();
    }
  });

  // 主窗改动实时同步
  window.api.onStoreChanged(async (data) => {
    NP.applyRemote(data);
    await NP.applyTheme();
    renderList();
    updateCatPick();
  });

  window.api.onMiniRefresh(() => {
    renderList();
    setTimeout(() => refs.input.focus(), 60);
  });

  window.addEventListener('beforeunload', () => {
    try { window.api.flush({ categories: S.categories, settings: S.settings }); } catch (_) {}
  });

  // 迷你窗只展示「今天」。跨天后必须主动刷新，否则画面还停在昨天，
  // 而新增/勾选已经按新日期取数据，会出现「点昨天的折子没反应」。
  let watchedDay = NP.todayKey();
  const checkDayRollover = () => {
    const now = NP.todayKey();
    if (now === watchedDay) return;
    watchedDay = now;
    renderList();
  };
  setInterval(checkDayRollover, 30000);
  window.addEventListener('focus', checkDayRollover);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) checkDayRollover();
  });
}

async function init() {
  refs.list = document.getElementById('miniList');
  refs.empty = document.getElementById('miniEmpty');
  refs.form = document.getElementById('miniForm');
  refs.input = document.getElementById('mInput');
  refs.catPick = document.getElementById('mCatPick');
  refs.catDot = document.getElementById('mCatDot');
  refs.catMenu = document.getElementById('mCatMenu');
  refs.mDone = document.getElementById('mDone');
  refs.mTotal = document.getElementById('mTotal');
  refs.mBar = document.getElementById('mBar');
  refs.pinBtn = document.getElementById('pinBtn');
  refs.zoomBtn = document.getElementById('zoomBtn');
  refs.zoomIn = refs.zoomBtn.querySelector('.ico-zoom');
  refs.zoomOut = refs.zoomBtn.querySelector('.ico-zoom-out');

  const data = await window.api.load();
  NP.applyRemote(data);
  addCat = S.settings.miniLastCat && NP.catOf(S.settings.miniLastCat)
    ? S.settings.miniLastCat
    : (S.settings.lastAddCat && NP.catOf(S.settings.lastAddCat) ? S.settings.lastAddCat : null);

  await NP.applyTheme();
  bind();
  updateCatPick();
  renderList();
  refreshZoomUI();
  refreshPinUI(S.settings.miniPin === true);
  setTimeout(() => refs.input.focus(), 120);
}

init();
