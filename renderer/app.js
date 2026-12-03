'use strict';

/* ==========================================================================
   奏折 · 渲染进程
   ========================================================================== */

const $ = (sel, root = document) => root.querySelector(sel);
const pad = (n) => String(n).padStart(2, '0');
const keyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const todayKey = () => keyOf(new Date());
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const WEEK_SHORT = ['日', '一', '二', '三', '四', '五', '六'];
const PALETTE = ['#cf6644', '#5b8fd6', '#5f9e76', '#9b6fc4', '#c95f8a', '#c99a3f', '#4fa3a3'];

const CHEV = `<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M6.5 9.5L12 15l5.5-5.5" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

/* --------------------------------------------------------------------------
   状态
   -------------------------------------------------------------------------- */
const S = Object.assign(NP.state, {
  selected: todayKey(),
  viewY: new Date().getFullYear(),
  viewM: new Date().getMonth(),
  filter: 'all',
  addCat: null,
  version: '',
  boot: {},
});

const refs = {};

/* --------------------------------------------------------------------------
   工具
   -------------------------------------------------------------------------- */
// 以下能力由 shared.js 提供，主窗口与迷你窗共用同一份实现
const { esc, truncate, catOf, catName, catColor, sortedCats } = NP;
const persist = NP.persist;
const taskOp = NP.taskOp;
const createTaskNode = NP.createTaskNode;
const updateTaskNode = NP.updateTaskNode;
const toast = NP.toast;

function tasksOf(key = S.selected) {
  return S.tasks[key] || [];
}

function renderAll() {
  renderCalendar();
  renderFilters();
  renderDayHead();
  renderProgress();
  renderTasks();
}

/* --------------------------------------------------------------------------
   主题
   -------------------------------------------------------------------------- */
async function applyTheme() {
  const { accent, themeMode } = S.settings;
  document.documentElement.dataset.accent = accent || 'royal';
  const dark = await window.api.setThemeMode(themeMode || 'system');
  document.documentElement.dataset.mode = dark ? 'dark' : 'light';
  syncThemeUI();
}

function syncThemeUI() {
  for (const b of document.querySelectorAll('#accentSwatches .swatch')) {
    b.classList.toggle('on', b.dataset.accent === (S.settings.accent || 'royal'));
  }
  for (const b of document.querySelectorAll('#modeSeg button')) {
    b.classList.toggle('on', b.dataset.mode === (S.settings.themeMode || 'system'));
  }
  $('#pinBtn').classList.toggle('active', !!S.settings.alwaysOnTop);
}

/* --------------------------------------------------------------------------
   日历
   -------------------------------------------------------------------------- */
function renderCalendar(animate = false) {
  const y = S.viewY;
  const m = S.viewM;
  refs.calTitle.textContent = `${y}年${m + 1}月`;

  const first = new Date(y, m, 1);
  const offset = (first.getDay() + 6) % 7;
  const start = new Date(y, m, 1 - offset);
  const today = todayKey();

  const frag = document.createDocumentFragment();
  for (let i = 0; i < 42; i++) {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    const k = keyOf(d);
    const list = S.tasks[k] || [];
    const allDone = list.length > 0 && list.every((t) => t.done);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cell';
    btn.dataset.key = k;
    btn.style.setProperty('--i', i);
    btn.textContent = String(d.getDate());
    if (d.getMonth() !== m) btn.classList.add('out');
    if (k === today) btn.classList.add('today');
    if (k === S.selected) btn.classList.add('sel');
    if (list.length) btn.classList.add('has');
    if (allDone) btn.classList.add('all-done');
    btn.title = `${d.getMonth() + 1}月${d.getDate()}日${list.length ? ` · ${list.length} 份折子` : ''}`;
    frag.appendChild(btn);
  }

  refs.calGrid.classList.toggle('animate', animate);
  refs.calGrid.replaceChildren(frag);
}

function refreshCellStates() {
  const today = todayKey();
  for (const cell of refs.calGrid.children) {
    const k = cell.dataset.key;
    const list = S.tasks[k] || [];
    cell.classList.toggle('has', list.length > 0);
    cell.classList.toggle('all-done', list.length > 0 && list.every((t) => t.done));
    cell.classList.toggle('sel', k === S.selected);
    cell.classList.toggle('today', k === today);
  }
}

function renderDayHead() {
  const [y, m, d] = S.selected.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  const now = new Date();
  refs.dayTitle.textContent = y === now.getFullYear() ? `${m}月${d}日` : `${y}年${m}月${d}日`;
  refs.dayWeek.textContent = WEEK[dt.getDay()];
  refs.todayChip.hidden = S.selected !== todayKey();
}

function selectDate(key) {
  const [y, m] = key.split('-').map(Number);
  const monthChanged = y !== S.viewY || m - 1 !== S.viewM;
  S.selected = key;
  S.viewY = y;
  S.viewM = m - 1;
  if (monthChanged) renderCalendar(true);
  else refreshCellStates();
  renderDayHead();
  renderProgress();
  renderTasks();
  refs.scroll.scrollTop = 0;

  const list = tasksOf();
  if (list.length === 0) window.api.petEvent('empty');
}

function shiftMonth(delta) {
  let y = S.viewY;
  let m = S.viewM + delta;
  if (m < 0) { m = 11; y -= 1; }
  if (m > 11) { m = 0; y += 1; }
  S.viewY = y;
  S.viewM = m;
  const now = new Date();
  const target = now.getFullYear() === y && now.getMonth() === m ? now : new Date(y, m, 1);
  S.selected = keyOf(target);
  renderCalendar(true);
  renderDayHead();
  renderProgress();
  renderTasks();
}

function gotoToday() {
  const now = new Date();
  S.viewY = now.getFullYear();
  S.viewM = now.getMonth();
  S.selected = keyOf(now);
  renderCalendar(true);
  renderDayHead();
  renderProgress();
  renderTasks();
  refs.scroll.scrollTop = 0;
}

/* --------------------------------------------------------------------------
   分类筛选
   -------------------------------------------------------------------------- */
function hasUncategorized() {
  for (const k of Object.keys(S.tasks)) {
    for (const t of S.tasks[k]) {
      if (!t.categoryId || !catOf(t.categoryId)) return true;
    }
  }
  return false;
}

function renderFilters() {
  const chips = [{ v: 'all', name: '全部' }];
  for (const c of sortedCats()) chips.push({ v: c.id, name: c.name, color: c.color });
  if (hasUncategorized()) chips.push({ v: '__none', name: '未分类', color: 'var(--ink-3)' });

  if (S.filter !== 'all' && S.filter !== '__none' && !catOf(S.filter)) S.filter = 'all';

  const frag = document.createDocumentFragment();
  for (const c of chips) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'f-chip' + (S.filter === c.v ? ' on' : '');
    b.dataset.filter = c.v;
    if (c.color) {
      const dot = document.createElement('span');
      dot.className = 'f-dot';
      dot.style.setProperty('--c', c.color);
      b.appendChild(dot);
    }
    b.appendChild(document.createTextNode(c.name));
    frag.appendChild(b);
  }
  refs.filters.replaceChildren(frag);
}

/* --------------------------------------------------------------------------
   进度
   -------------------------------------------------------------------------- */
function renderProgress() {
  const list = tasksOf();
  const total = list.length;
  const done = list.filter((t) => t.done).length;
  refs.dayDone.textContent = String(done);
  refs.dayTotal.textContent = String(total);
  refs.dayBar.style.width = total ? `${Math.round((done / total) * 100)}%` : '0%';

  let allTotal = 0;
  let allDone = 0;
  for (const k of Object.keys(S.tasks)) {
    for (const t of S.tasks[k]) {
      allTotal += 1;
      if (t.done) allDone += 1;
    }
  }
  const pct = allTotal ? Math.round((allDone / allTotal) * 100) : 0;
  refs.totalBar.style.width = `${pct}%`;
  refs.totalText.textContent = `${allDone} / ${allTotal}`;
}

function refreshStats() {
  renderProgress();
  refreshCellStates();
  if (refs.settingsPane.classList.contains('open')) renderCatList();
}

/* --------------------------------------------------------------------------
   折子渲染
   -------------------------------------------------------------------------- */
function byOrder(a, b) {
  return (a.order ?? 0) - (b.order ?? 0) || (a.createdAt || 0) - (b.createdAt || 0);
}

function buildGroups() {
  const all = tasksOf();
  const f = S.filter;
  const matched = all.filter((t) => {
    if (f === 'all') return true;
    const cid = t.categoryId && catOf(t.categoryId) ? t.categoryId : null;
    if (f === '__none') return !cid;
    return cid === f;
  });

  const undone = matched.filter((t) => !t.done);
  const done = matched.filter((t) => t.done).sort((a, b) => (a.doneAt || 0) - (b.doneAt || 0));

  const stat = new Map();
  for (const t of matched) {
    const cid = t.categoryId && catOf(t.categoryId) ? t.categoryId : '__none';
    const cur = stat.get(cid) || { total: 0, done: 0 };
    cur.total += 1;
    if (t.done) cur.done += 1;
    stat.set(cid, cur);
  }

  const groups = [];
  for (const c of sortedCats()) {
    const ts = undone.filter((t) => t.categoryId === c.id).sort(byOrder);
    if (!ts.length) continue;
    const st = stat.get(c.id) || { total: ts.length, done: 0 };
    groups.push({ id: c.id, name: c.name, color: c.color, tasks: ts, done: st.done, total: st.total });
  }
  const noneTasks = undone.filter((t) => !t.categoryId || !catOf(t.categoryId)).sort(byOrder);
  if (noneTasks.length) {
    const st = stat.get('__none') || { total: noneTasks.length, done: 0 };
    groups.push({ id: '__none', name: '未分类', color: 'var(--ink-3)', tasks: noneTasks, done: st.done, total: st.total });
  }
  return { groups, done, total: all.length, matchedCount: matched.length };
}

function makeGroupEl(g, nodes) {
  const el = document.createElement('div');
  el.className = 'group';
  el.dataset.gid = g.id;
  if (S.settings.collapsed[g.id]) el.classList.add('collapsed');

  const head = document.createElement('div');
  head.className = 'group-head';
  const inner = document.createElementNS('http://www.w3.org/2000/svg', 'span');
  head.innerHTML = `<span class="g-dot" style="--c:${g.color}"></span>
    <span class="g-name"></span>
    <span class="g-count">已批 <b>${g.done}</b>/${g.total}</span>
    <span class="g-chev">${CHEV}</span>`;
  head.querySelector('.g-name').textContent = g.name;
  el.appendChild(head);

  const ul = document.createElement('ul');
  ul.className = 'task-list';
  for (const t of g.tasks) ul.appendChild(claimNode(nodes, t));
  el.appendChild(ul);
  return el;
}

function makeDoneGroupEl(tasks, nodes) {
  const el = document.createElement('div');
  el.className = 'group done-group';
  el.dataset.gid = '__done';
  if (S.settings.collapsed.__done) el.classList.add('collapsed');

  const head = document.createElement('div');
  head.className = 'group-head';
  head.innerHTML = `<span class="g-name">已批阅</span>
    <span class="g-count">${tasks.length}</span>
    <span class="g-chev">${CHEV}</span>`;
  el.appendChild(head);

  const ul = document.createElement('ul');
  ul.className = 'task-list';
  for (const t of tasks) ul.appendChild(claimNode(nodes, t));
  el.appendChild(ul);
  return el;
}

function claimNode(nodes, task) {
  let node = nodes.get(task.id);
  if (node) {
    nodes.delete(task.id);
    if (!node.classList.contains('editing')) updateTaskNode(node, task);
  } else {
    node = createTaskNode(task);
    node.dataset.enter = '1';
  }
  return node;
}

function renderTasks(flip = false) {
  const before = new Map();
  if (flip) {
    for (const n of refs.scroll.querySelectorAll('.task')) {
      before.set(n.dataset.id, n.getBoundingClientRect());
    }
  }

  const nodes = new Map();
  for (const n of refs.scroll.querySelectorAll('.task')) nodes.set(n.dataset.id, n);

  const { groups, done, total, matchedCount } = buildGroups();
  const frag = document.createDocumentFragment();
  for (const g of groups) frag.appendChild(makeGroupEl(g, nodes));
  if (done.length) frag.appendChild(makeDoneGroupEl(done, nodes));
  refs.scroll.replaceChildren(frag);

  if (flip) {
    for (const n of refs.scroll.querySelectorAll('.task')) {
      const first = before.get(n.dataset.id);
      if (!first) continue;
      const last = n.getBoundingClientRect();
      const dy = first.top - last.top;
      if (Math.abs(dy) > 0.5) {
        n.animate(
          [{ transform: `translateY(${dy}px)` }, { transform: 'translateY(0)' }],
          { duration: 380, easing: 'cubic-bezier(.22, 1, .36, 1)' }
        );
      }
    }
  }

  for (const n of refs.scroll.querySelectorAll('.task')) {
    if (n.dataset.enter === '1') {
      delete n.dataset.enter;
      n.animate(
        [{ opacity: 0, transform: 'translateY(-8px) scale(.98)' }, { opacity: 1, transform: 'none' }],
        { duration: 240, easing: 'cubic-bezier(.22, 1, .36, 1)' }
      );
    }
  }

  const empty = total === 0 || matchedCount === 0;
  refs.empty.hidden = !empty;
  refs.scroll.hidden = empty;
  if (empty) {
    const p = refs.empty.querySelector('p');
    const span = refs.empty.querySelector('span');
    if (total === 0) {
      p.textContent = '今日暂无奏折，写一份吧';
      span.textContent = '在上面输入框写下今日第一份折子';
    } else {
      p.textContent = '这一类还没有折子';
      span.textContent = '换个分类看看，或添一份折子';
    }
  }
}

/* --------------------------------------------------------------------------
   折子操作
   -------------------------------------------------------------------------- */
function scrollToBottom() {
  requestAnimationFrame(() => { refs.scroll.scrollTop = refs.scroll.scrollHeight; });
}

function addTask(text) {
  const key = S.selected;
  const arr = S.tasks[key] || (S.tasks[key] = []);
  const maxOrder = arr.reduce((m, t) => Math.max(m, t.order ?? 0), -1);
  const task = {
    id: uid(),
    text,
    done: false,
    createdAt: Date.now(),
    categoryId: S.addCat && catOf(S.addCat) ? S.addCat : null,
    order: maxOrder + 1,
  };
  arr.push(task);
  taskOp({ type: 'add', key, task });
  renderTasks();
  refreshStats();
  scrollToBottom();
  window.api.petEvent('add', { text });
}

async function toggleTask(id) {
  const task = tasksOf().find((t) => t.id === id);
  if (!task) return;
  const node = refs.scroll.querySelector(`.task[data-id="${CSS.escape(id)}"]`);
  if (!node) return;
  const willDone = !task.done;
  await NP.toggleTask(node, task, refreshStats, S.selected);
  renderTasks(true);

  if (willDone) {
    const list = tasksOf();
    const allDone = list.length > 0 && list.every((t) => t.done);
    window.api.petEvent(allDone ? 'allDone' : 'done');
  }
}

let lastDeleted = null;

function deleteTask(id) {
  const key = S.selected;
  const arr = S.tasks[key];
  if (!arr) return;
  const idx = arr.findIndex((t) => t.id === id);
  if (idx < 0) return;

  const [task] = arr.splice(idx, 1);
  if (arr.length === 0) delete S.tasks[key];
  lastDeleted = { task, key, idx };
  taskOp({ type: 'delete', key, id: task.id });
  refreshStats();

  const node = refs.scroll.querySelector(`.task[data-id="${CSS.escape(id)}"]`);
  if (!node) {
    renderTasks();
  } else {
    node.style.overflow = 'hidden';
    const h = node.offsetHeight;
    const anim = node.animate(
      [
        { height: `${h}px`, opacity: 1, transform: 'translateX(0)' },
        { height: '0px', opacity: 0, transform: 'translateX(16px)' },
      ],
      { duration: 200, easing: 'cubic-bezier(.4, 0, .9, 1)' }
    );
    anim.onfinish = () => renderTasks();
  }

  toast(`已撤下「${truncate(task.text)}」`, {
    id: 'undo',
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
  taskOp({ type: 'restore', key, task, index: idx });

  if (key !== S.selected) selectDate(key);
  else { renderTasks(); refreshStats(); }

  const row = refs.scroll.querySelector(`.task[data-id="${CSS.escape(task.id)}"]`);
  if (row) {
    row.classList.add('flash');
    row.scrollIntoView({ block: 'center' });
    setTimeout(() => row.classList.remove('flash'), 1200);
  }
  toast('已放回原处');
}

function startEdit(id) {
  const node = refs.scroll.querySelector(`.task[data-id="${CSS.escape(id)}"]`);
  const task = tasksOf().find((t) => t.id === id);
  NP.startEdit(node, task, () => renderTasks(), S.selected);
}

/* --------------------------------------------------------------------------
   拖拽排序（Pointer Events + FLIP）
   -------------------------------------------------------------------------- */
let drag = null;

function onPointerDown(e) {
  if (e.button !== 0) return;
  const row = e.target.closest('.task');
  if (!row || row.classList.contains('is-done') || row.classList.contains('editing')) return;
  if (e.target.closest('.check') || e.target.closest('.del')) return;
  const list = row.closest('.task-list');
  if (!list || list.closest('.group')?.classList.contains('done-group')) return;

  drag = { row, list, startY: e.clientY, active: false, pointerId: e.pointerId };
}

function reorderWithFlip(list, node, beforeNode) {
  const rows = [...list.querySelectorAll(':scope > .task')];
  const tops = new Map(rows.map((n) => [n, n.getBoundingClientRect().top]));
  list.insertBefore(node, beforeNode);
  for (const n of rows) {
    if (n === node) continue;
    const dy = tops.get(n) - n.getBoundingClientRect().top;
    if (Math.abs(dy) > 0.5) {
      n.animate(
        [{ transform: `translateY(${dy}px)` }, { transform: 'translateY(0)' }],
        { duration: 180, easing: 'cubic-bezier(.22, 1, .36, 1)' }
      );
    }
  }
}

function moveDrag(y) {
  const { row, list } = drag;
  const rows = [...list.querySelectorAll(':scope > .task')].filter((n) => n !== row);
  let target = null;
  for (const n of rows) {
    const r = n.getBoundingClientRect();
    if (y < r.top + r.height / 2) { target = n; break; }
  }
  if (target === null) {
    if (row !== list.lastElementChild) reorderWithFlip(list, row, null);
  } else if (target !== row.nextElementSibling) {
    reorderWithFlip(list, row, target);
  }
}

function onPointerMove(e) {
  if (!drag) return;
  if (!drag.active) {
    if (Math.abs(e.clientY - drag.startY) < 6) return;
    drag.active = true;
    // 确认是拖拽后才捕获指针：普通点击/双击仍保持原来的事件目标，
    // 否则 click/dblclick 会被重定向到 row，双击编辑就失效了。
    try { drag.row.setPointerCapture(drag.pointerId); } catch (_) {}
    drag.row.classList.add('dragging');
    document.body.classList.add('dragging-active');
  }
  e.preventDefault();
  moveDrag(e.clientY);
}

function onPointerUp() {
  if (!drag) return;
  const wasActive = drag.active;
  const { row, list, pointerId } = drag;
  drag = null;
  try { row.releasePointerCapture(pointerId); } catch (_) {}
  if (!wasActive) return;

  row.classList.remove('dragging');
  document.body.classList.remove('dragging-active');

  // 把 DOM 顺序写回数据
  const ids = [...list.querySelectorAll(':scope > .task')].map((n) => n.dataset.id);
  const arr = tasksOf();
  ids.forEach((id, i) => {
    const t = arr.find((x) => x.id === id);
    if (t) t.order = i;
  });
  taskOp({ type: 'reorder', key: S.selected, ids });
  renderTasks();
}

/* --------------------------------------------------------------------------
   分类选择器
   -------------------------------------------------------------------------- */
function openCatMenu() {
  const menu = refs.catMenu;
  menu.replaceChildren();
  const opts = [{ id: null, name: '未分类', color: 'var(--ink-3)' }, ...sortedCats()];
  for (const c of opts) {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.cat = c.id || '';
    if ((S.addCat || null) === (c.id || null)) b.classList.add('on');
    const dot = document.createElement('span');
    dot.className = 'f-dot';
    dot.style.setProperty('--c', c.color);
    b.appendChild(dot);
    b.appendChild(document.createTextNode(c.name));
    menu.appendChild(b);
  }
  menu.hidden = false;
}

function closeCatMenu() { refs.catMenu.hidden = true; }

/* --------------------------------------------------------------------------
   搜索
   -------------------------------------------------------------------------- */
function openPane(id) {
  const pane = document.getElementById(id);
  pane.classList.add('open');
  pane.setAttribute('aria-hidden', 'false');
  document.querySelectorAll('.pane.open').forEach((p) => {
    if (p !== pane) { p.classList.remove('open'); p.setAttribute('aria-hidden', 'true'); }
  });
}

function closePane(id) {
  const pane = document.getElementById(id);
  pane.classList.remove('open');
  pane.setAttribute('aria-hidden', 'true');
}

function openSearch() {
  openPane('searchPane');
  refs.searchInput.value = '';
  renderSearch('');
  setTimeout(() => refs.searchInput.focus(), 120);
}

function renderSearch(q) {
  const query = q.trim().toLowerCase();
  const box = refs.searchResults;
  if (!query) {
    box.innerHTML = `<p class="search-tip">输入关键词，检索所有日期的奏折。点击结果可跳到对应日期。</p>`;
    return;
  }

  const hits = [];
  for (const k of Object.keys(S.tasks).sort().reverse()) {
    for (const t of S.tasks[k]) {
      if (t.text.toLowerCase().includes(query)) hits.push({ key: k, task: t });
    }
  }

  if (!hits.length) {
    box.innerHTML = `<div class="result-nodata">没有检索到包含「${esc(q)}」的折子</div>`;
    return;
  }

  box.innerHTML = `<p class="search-tip">检索到 ${hits.length} 份折子</p>`;
  const frag = document.createDocumentFragment();
  for (const { key, task } of hits.slice(0, 120)) {
    const [y, m, d] = key.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    const row = document.createElement('div');
    row.className = 'result' + (task.done ? ' is-done' : '');
    row.dataset.key = key;
    row.dataset.id = task.id;
    row.innerHTML = `<div class="result-main">
        <div class="result-text"><span class="t-dot" style="--c:${catColor(task.categoryId)}"></span><span class="rt"></span></div>
        <div class="result-meta">${m}月${d}日 ${WEEK_SHORT[dt.getDay()]} · ${esc(catName(task.categoryId))} · ${task.done ? '已批阅' : '待批'}</div>
      </div>`;
    row.querySelector('.rt').textContent = task.text;
    frag.appendChild(row);
  }
  box.appendChild(frag);
}

function jumpToTask(key, id) {
  closePane('searchPane');
  if (key !== S.selected) selectDate(key);
  const row = refs.scroll.querySelector(`.task[data-id="${CSS.escape(id)}"]`);
  if (row) {
    row.classList.add('flash');
    row.scrollIntoView({ block: 'center' });
    setTimeout(() => row.classList.remove('flash'), 1200);
  }
}

/* --------------------------------------------------------------------------
   统计
   -------------------------------------------------------------------------- */
function dayStats() {
  const map = new Map();
  for (const k of Object.keys(S.tasks)) {
    const arr = S.tasks[k];
    map.set(k, { total: arr.length, done: arr.filter((t) => t.done).length });
  }
  return map;
}

function pctOf(o) { return o && o.total ? Math.round((o.done / o.total) * 100) : 0; }

function computeStats() {
  const days = dayStats();
  const now = new Date();

  // 最近 7 天
  const last7 = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    const k = keyOf(d);
    const st = days.get(k) || { total: 0, done: 0 };
    last7.push({
      label: WEEK_SHORT[d.getDay()],
      pct: pctOf(st),
      total: st.total,
      done: st.done,
      today: i === 0,
    });
  }

  // 最近 4 周（周一起）
  const weeks = [];
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  for (let w = 3; w >= 0; w--) {
    const start = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() - w * 7);
    let total = 0;
    let done = 0;
    for (let i = 0; i < 7; i++) {
      const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
      const st = days.get(keyOf(d));
      if (st) { total += st.total; done += st.done; }
    }
    weeks.push({
      label: `${start.getMonth() + 1}/${start.getDate()}`,
      pct: total ? Math.round((done / total) * 100) : 0,
      total,
      done,
      current: w === 0,
    });
  }

  // 累计
  let allTotal = 0;
  let allDone = 0;
  for (const st of days.values()) { allTotal += st.total; allDone += st.done; }

  // 连续打卡
  let streak = 0;
  const cursor = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const todaySt = days.get(keyOf(cursor));
  if (!todaySt || todaySt.done === 0) cursor.setDate(cursor.getDate() - 1);
  for (let i = 0; i < 3650; i++) {
    const st = days.get(keyOf(cursor));
    if (st && st.done > 0) {
      streak += 1;
      cursor.setDate(cursor.getDate() - 1);
    } else break;
  }

  // 本周 / 本月
  const weekStart = new Date(monday);
  let wTotal = 0;
  let wDone = 0;
  for (let i = 0; i < 7; i++) {
    const d = new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + i);
    const st = days.get(keyOf(d));
    if (st) { wTotal += st.total; wDone += st.done; }
  }
  let mTotal = 0;
  let mDone = 0;
  for (const [k, st] of days) {
    if (k.startsWith(`${now.getFullYear()}-${pad(now.getMonth() + 1)}`)) {
      mTotal += st.total;
      mDone += st.done;
    }
  }

  return {
    last7,
    weeks,
    streak,
    allTotal,
    allDone,
    weekPct: wTotal ? Math.round((wDone / wTotal) * 100) : 0,
    monthPct: mTotal ? Math.round((mDone / mTotal) * 100) : 0,
  };
}

function barChart(items) {
  const W = 320;
  const H = 112;
  const baseY = 86;
  const chartH = 68;
  const n = items.length;
  const slot = W / n;
  const barW = Math.min(24, slot * 0.5);
  const parts = [`<svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet">`];
  parts.push(`<line x1="4" y1="${baseY}" x2="${W - 4}" y2="${baseY}" stroke="var(--line)" stroke-width="1"/>`);

  items.forEach((it, i) => {
    const cx = slot * i + slot / 2;
    const h = it.pct > 0 ? Math.max(3, (it.pct / 100) * chartH) : 0;
    const y = baseY - h;
    parts.push(`<rect x="${(cx - barW / 2).toFixed(1)}" y="${baseY - chartH}" width="${barW.toFixed(1)}" height="${chartH}" rx="4" fill="var(--bg-2)" opacity=".65"/>`);
    if (h > 0) {
      parts.push(`<rect x="${(cx - barW / 2).toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="4" fill="var(--accent)" opacity="${it.today || it.current ? 1 : 0.72}"/>`);
      parts.push(`<text x="${cx.toFixed(1)}" y="${(y - 5).toFixed(1)}" text-anchor="middle" font-size="9" fill="var(--ink-2)">${it.pct}</text>`);
    }
    parts.push(`<text x="${cx.toFixed(1)}" y="${baseY + 15}" text-anchor="middle" font-size="9" fill="${it.today || it.current ? 'var(--accent)' : 'var(--ink-3)'}">${it.label}</text>`);
  });

  parts.push('</svg>');
  return parts.join('');
}

function renderStats() {
  const st = computeStats();
  const body = refs.statsBody;

  body.innerHTML = `
    <div class="stat-cards">
      <div class="stat-card accent">
        <div class="stat-value">${st.streak}<small>天</small></div>
        <div class="stat-label">连续批阅</div>
      </div>
      <div class="stat-card">
        <div class="stat-value">${st.weekPct}<small>%</small></div>
        <div class="stat-label">本周批阅率</div>
      </div>
      <div class="stat-card">
        <div class="stat-value">${st.monthPct}<small>%</small></div>
        <div class="stat-label">本月批阅率</div>
      </div>
      <div class="stat-card">
        <div class="stat-value">${st.allDone}<small>/ ${st.allTotal}</small></div>
        <div class="stat-label">累计批阅 / 总数</div>
      </div>
    </div>

    <div class="chart-card">
      <div class="chart-title">最近 7 天批阅率<span>百分比</span></div>
      ${barChart(st.last7)}
    </div>

    <div class="chart-card">
      <div class="chart-title">最近 4 周批阅率<span>按周汇总</span></div>
      ${barChart(st.weeks)}
    </div>
  `;
}

/* --------------------------------------------------------------------------
   设置
   -------------------------------------------------------------------------- */
function renderCatList() {
  const box = refs.catList;
  const counts = new Map();
  for (const k of Object.keys(S.tasks)) {
    for (const t of S.tasks[k]) {
      const cid = t.categoryId || '__none';
      counts.set(cid, (counts.get(cid) || 0) + 1);
    }
  }

  box.replaceChildren();
  for (const c of sortedCats()) {
    const row = document.createElement('div');
    row.className = 'cat-item';
    row.dataset.cat = c.id;
    row.innerHTML = `<span class="f-dot" style="--c:${c.color}"></span>
      <span class="name"></span>
      <span class="cnt">${counts.get(c.id) || 0} 份</span>`;
    row.querySelector('.name').textContent = c.name;
    box.appendChild(row);
  }

  const noneRow = document.createElement('div');
  noneRow.className = 'cat-item';
  noneRow.style.cursor = 'default';
  noneRow.innerHTML = `<span class="f-dot" style="--c:var(--ink-3)"></span>
    <span class="name">未分类</span>
    <span class="cnt">${counts.get('__none') || 0} 份</span>`;
  box.appendChild(noneRow);

  refs.autoLaunch.checked = !!S.settings.autoLaunch;
  refs.alwaysTop.checked = !!S.settings.alwaysOnTop;
  const mb = $('#miniBlurHide');
  if (mb) mb.checked = S.settings.miniBlurHide !== false;
}

/* 分类编辑弹层 */
let editingCat = null;
let editingColor = PALETTE[0];

function openCatModal(cat) {
  editingCat = cat || null;
  editingColor = cat ? cat.color : PALETTE[S.categories.length % PALETTE.length];
  $('#catModalTitle').textContent = cat ? '编辑分类' : '新建分类';
  refs.catName.value = cat ? cat.name : '';
  refs.catDelete.hidden = !cat;
  renderCatSwatches();
  showModal('catModal');
  setTimeout(() => refs.catName.focus(), 80);
}

function renderCatSwatches() {
  const box = refs.catSwatches;
  box.replaceChildren();
  for (const c of PALETTE) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'swatch' + (c === editingColor ? ' on' : '');
    b.style.setProperty('--c', c);
    b.dataset.color = c;
    box.appendChild(b);
  }
}

function saveCat() {
  const name = refs.catName.value.trim();
  if (!name) { toast('请填写分类名称'); return; }

  if (editingCat) {
    editingCat.name = name;
    editingCat.color = editingColor;
  } else {
    S.categories.push({
      id: `cat_${uid()}`,
      name,
      color: editingColor,
      order: S.categories.length,
    });
  }
  persist();
  hideModal('catModal');
  renderFilters();
  renderCatList();
  renderTasks();
  toast(editingCat ? '分类已更新' : '分类已创建');
  editingCat = null;
}

async function deleteCat() {
  if (!editingCat) return;
  const cat = editingCat;
  const affected = Object.keys(S.tasks).reduce(
    (n, k) => n + S.tasks[k].filter((t) => t.categoryId === cat.id).length, 0
  );
  hideModal('catModal');
  const ok = await askConfirm({
    title: '删除分类',
    desc: affected
      ? `「${cat.name}」下有 ${affected} 份折子，删除后这些折子会变成「未分类」，折子本身不会丢失。`
      : `确定删除分类「${cat.name}」吗？`,
    okText: '删除',
  });
  if (!ok) return;

  S.categories = S.categories.filter((c) => c.id !== cat.id);
  for (const k of Object.keys(S.tasks)) {
    for (const t of S.tasks[k]) if (t.categoryId === cat.id) t.categoryId = null;
  }
  if (S.addCat === cat.id) S.addCat = null;
  if (S.filter === cat.id) S.filter = 'all';
  persist();
  taskOp({ type: 'uncategorize', categoryId: cat.id });
  editingCat = null;
  renderFilters();
  renderCatList();
  renderTasks();
  refreshStats();
  toast('分类已删除');
}

/* --------------------------------------------------------------------------
   数据导入导出
   -------------------------------------------------------------------------- */
function fmtTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

async function exportCsv() {
  const rows = [['日期', '分类', '折子', '状态', '创建时间', '批阅时间']];
  for (const k of Object.keys(S.tasks).sort()) {
    for (const t of S.tasks[k]) {
      rows.push([k, catName(t.categoryId), t.text, t.done ? '已批阅' : '待批', fmtTime(t.createdAt), fmtTime(t.doneAt)]);
    }
  }
  // 防止 CSV 公式注入：用户文本以 = + - @ 等开头时，Excel 会当成公式执行。
  const csvCell = (c) => {
    let s = String(c);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return `"${s.replace(/"/g, '""')}"`;
  };
  const csv = rows
    .map((r) => r.map(csvCell).join(','))
    .join('\r\n');

  const r = await window.api.exportFile({
    content: `\ufeff${csv}`,
    defaultName: `奏折-${todayKey()}.csv`,
    filters: [{ name: 'CSV 文件', extensions: ['csv'] }],
  });
  if (r.ok) toast('奏折清单已导出，可直接用 Excel 打开');
  else if (r.error) toast(`导出失败：${r.error}`, { duration: 5000 });
}

async function exportJson() {
  const payload = {
    app: 'notepad',
    version: S.version,
    exportedAt: new Date().toISOString(),
    categories: S.categories,
    tasks: S.tasks,
  };
  const r = await window.api.exportFile({
    content: JSON.stringify(payload, null, 2),
    defaultName: `奏折备份-${todayKey()}.json`,
    filters: [{ name: 'JSON 文件', extensions: ['json'] }],
  });
  if (r.ok) toast('奏折备份已导出');
  else if (r.error) toast(`导出失败：${r.error}`, { duration: 5000 });
}

function mergeImported(payload) {
  const incomingCats = Array.isArray(payload.categories) ? payload.categories : [];
  for (const c of incomingCats) {
    const exists = S.categories.find((x) => x.id === c.id || x.name === c.name);
    if (!exists) {
      S.categories.push({
        id: String(c.id || `cat_${uid()}`),
        name: String(c.name || '未命名'),
        color: c.color || PALETTE[S.categories.length % PALETTE.length],
        order: Number.isFinite(c.order) ? c.order : S.categories.length,
      });
    }
  }

  let added = 0;
  const tasks = payload.tasks || {};
  for (const k of Object.keys(tasks)) {
    if (!Array.isArray(tasks[k])) continue;
    const arr = S.tasks[k] || (S.tasks[k] = []);
    for (const t of tasks[k]) {
      if (!t || typeof t.text !== 'string') continue;
      if (arr.some((x) => x.id === t.id)) continue;
      arr.push({
        id: String(t.id || uid()),
        text: String(t.text),
        done: !!t.done,
        createdAt: Number(t.createdAt) || Date.now(),
        doneAt: t.doneAt ? Number(t.doneAt) : undefined,
        categoryId: t.categoryId ? String(t.categoryId) : null,
        order: Number.isFinite(t.order) ? t.order : arr.length,
      });
      added += 1;
    }
  }
  return added;
}

function overwriteImported(payload) {
  S.categories = (Array.isArray(payload.categories) ? payload.categories : []).map((c, i) => ({
    id: String(c.id || `cat_${uid()}`),
    name: String(c.name || '未命名'),
    color: c.color || PALETTE[i % PALETTE.length],
    order: Number.isFinite(c.order) ? c.order : i,
  }));
  S.tasks = {};
  const tasks = payload.tasks || {};
  for (const k of Object.keys(tasks)) {
    if (!Array.isArray(tasks[k])) continue;
    S.tasks[k] = tasks[k]
      .filter((t) => t && typeof t.text === 'string')
      .map((t, i) => ({
        id: String(t.id || uid()),
        text: String(t.text),
        done: !!t.done,
        createdAt: Number(t.createdAt) || Date.now(),
        doneAt: t.doneAt ? Number(t.doneAt) : undefined,
        categoryId: t.categoryId ? String(t.categoryId) : null,
        order: Number.isFinite(t.order) ? t.order : i,
      }));
  }
  return Object.values(S.tasks).reduce((n, arr) => n + arr.length, 0);
}

async function doImport() {
  const r = await window.api.importJson();
  if (!r.ok) return;

  let parsed = null;
  try {
    parsed = JSON.parse(r.content);
  } catch (_) {
    toast('这个文件不是有效的 JSON');
    return;
  }

  const payload = parsed && parsed.tasks ? parsed : null;
  if (!payload || typeof payload.tasks !== 'object' || Array.isArray(payload.tasks)) {
    toast('文件里没有找到有效的折子数据');
    return;
  }
  const taskKeys = Object.keys(payload.tasks);
  const invalid = taskKeys.some((k) => !/^\d{4}-\d{2}-\d{2}$/.test(k) || !Array.isArray(payload.tasks[k]));
  if (invalid) {
    toast('文件格式不正确：日期应为 YYYY-MM-DD，且每天的数据必须是列表');
    return;
  }

  const dayCount = taskKeys.length;
  const mode = await askConfirm({
    title: '导入数据',
    desc: `文件包含 ${dayCount} 天的折子。合并会保留现有奏折并追加，覆盖会先清空当前奏折（覆盖前自动备份一次）。`,
    okText: '覆盖导入',
    altText: '合并导入',
  });
  if (!mode) return;

  if (mode === 'alt') {
    const added = mergeImported(payload);
    persist();
    taskOp({ type: 'import', tasks: payload.tasks });
    renderAll();
    renderCatList();
    toast(`已合并导入 ${added} 份折子`);
  } else {
    await window.api.backupNow();
    const n = overwriteImported(payload);
    persist({ replaceTasks: true, tasks: S.tasks });
    S.filter = 'all';
    renderAll();
    renderCatList();
    toast(`已覆盖导入 ${n} 份折子`);
  }
}

/* --------------------------------------------------------------------------
   弹层 / 提示
   -------------------------------------------------------------------------- */
function showModal(id) {
  $('#mask').hidden = false;
  document.getElementById(id).hidden = false;
}

function hideModal(id) {
  document.getElementById(id).hidden = true;
  if (!document.querySelector('.modal:not([hidden])')) $('#mask').hidden = true;
}

function hideAllModals() {
  document.querySelectorAll('.modal').forEach((m) => { m.hidden = true; });
  $('#mask').hidden = true;
}

let confirmResolver = null;

function askConfirm({ title, desc, okText = '确定', altText = '', cancelText = '取消' }) {
  $('#confirmTitle').textContent = title;
  $('#confirmDesc').textContent = desc;
  $('#confirmYes').textContent = okText;
  $('#confirmNo').textContent = cancelText;
  const alt = $('#confirmAlt');
  alt.hidden = !altText;
  if (altText) alt.textContent = altText;
  showModal('confirmModal');

  return new Promise((resolve) => {
    confirmResolver = resolve;
  });
}

function closeConfirm(result) {
  hideModal('confirmModal');
  if (confirmResolver) {
    const r = confirmResolver;
    confirmResolver = null;
    r(result);
  }
}

/* --------------------------------------------------------------------------
   引导
   -------------------------------------------------------------------------- */
function maybeOnboard() {
  if (S.settings.onboarded) return;
  showModal('onboarding');
}

/* --------------------------------------------------------------------------
   事件绑定
   -------------------------------------------------------------------------- */
function bindEvents() {
  $('#prevMonth').addEventListener('click', () => shiftMonth(-1));
  $('#nextMonth').addEventListener('click', () => shiftMonth(1));
  $('#todayBtn').addEventListener('click', gotoToday);

  refs.calGrid.addEventListener('click', (e) => {
    const cell = e.target.closest('.cell');
    if (cell && cell.dataset.key) selectDate(cell.dataset.key);
  });

  refs.filters.addEventListener('click', (e) => {
    const chip = e.target.closest('.f-chip');
    if (!chip) return;
    S.filter = chip.dataset.filter;
    if (S.filter !== 'all' && S.filter !== '__none') S.addCat = S.filter;
    else if (S.filter === '__none') S.addCat = null;
    renderFilters();
    renderTasks();
  });

  refs.addForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const v = refs.newTask.value.trim();
    if (!v) { refs.newTask.focus(); return; }
    addTask(v);
    refs.newTask.value = '';
    refs.newTask.focus();
  });

  refs.catPick.addEventListener('click', (e) => {
    e.stopPropagation();
    if (refs.catMenu.hidden) openCatMenu();
    else closeCatMenu();
  });

  refs.catMenu.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    S.addCat = b.dataset.cat || null;
    S.settings.lastAddCat = S.addCat || '';
    persist();
    updateCatPick();
    closeCatMenu();
    refs.newTask.focus();
  });

  document.addEventListener('click', (e) => {
    if (!refs.catMenu.hidden && !e.target.closest('#catMenu') && !e.target.closest('#catPick')) {
      closeCatMenu();
    }
  });

  refs.scroll.addEventListener('click', (e) => {
    const node = e.target.closest('.task');
    if (!node) return;
    if (e.target.closest('.check')) toggleTask(node.dataset.id);
    else if (e.target.closest('.del')) deleteTask(node.dataset.id);
  });

  refs.scroll.addEventListener('dblclick', (e) => {
    const node = e.target.closest('.task');
    if (node && e.target.closest('.task-main')) startEdit(node.dataset.id);
  });

  refs.scroll.addEventListener('click', (e) => {
    const head = e.target.closest('.group-head');
    if (!head) return;
    const group = head.closest('.group');
    const gid = group.dataset.gid;
    S.settings.collapsed[gid] = !S.settings.collapsed[gid];
    group.classList.toggle('collapsed', !!S.settings.collapsed[gid]);
    persist();
  });

  refs.scroll.addEventListener('pointerdown', onPointerDown);
  document.addEventListener('pointermove', onPointerMove, { passive: false });
  document.addEventListener('pointerup', onPointerUp);
  document.addEventListener('pointercancel', onPointerUp);

  // 搜索
  $('#searchBtn').addEventListener('click', openSearch);
  refs.searchInput.addEventListener('input', (e) => renderSearch(e.target.value));
  refs.searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      const first = refs.searchResults.querySelector('.result');
      if (first) jumpToTask(first.dataset.key, first.dataset.id);
    }
  });
  refs.searchResults.addEventListener('click', (e) => {
    const row = e.target.closest('.result');
    if (row) jumpToTask(row.dataset.key, row.dataset.id);
  });

  // 统计
  $('#statsBtn').addEventListener('click', () => {
    renderStats();
    openPane('statsPane');
  });

  // 设置
  $('#settingsBtn').addEventListener('click', () => {
    renderCatList();
    openPane('settingsPane');
    loadBackupInfo();
  });

  document.querySelectorAll('[data-close]').forEach((b) => {
    b.addEventListener('click', () => closePane(b.dataset.close));
  });

  // 主题
  refs.accentSwatches.addEventListener('click', (e) => {
    const b = e.target.closest('.swatch');
    if (!b) return;
    S.settings.accent = b.dataset.accent;
    document.documentElement.dataset.accent = b.dataset.accent;
    syncThemeUI();
    persist();
  });

  $('#modeSeg').addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    S.settings.themeMode = b.dataset.mode;
    persist();
    await applyTheme();
  });

  refs.autoLaunch.addEventListener('change', async (e) => {
    const on = e.target.checked;
    S.settings.autoLaunch = on;
    persist();
    const applied = await window.api.setAutoLaunch(on);
    if (on && !applied) toast('开发模式不写入系统启动项，安装版生效');
    else toast(on ? '已设置为开机自动启动' : '已关闭开机自启');
  });

  refs.alwaysTop.addEventListener('change', async (e) => {
    const pinned = await window.api.togglePin();
    S.settings.alwaysOnTop = pinned;
    persist();
    syncThemeUI();
    toast(pinned ? '窗口已置顶' : '已取消置顶');
  });

  $('#miniBlurHide').addEventListener('change', (e) => {
    S.settings.miniBlurHide = e.target.checked;
    persist();
    toast(e.target.checked ? '迷你窗将失焦自动隐藏' : '迷你窗将保持显示');
  });

  $('#resetMiniBtn').addEventListener('click', async () => {
    const r = await window.api.resetMini();
    if (!r) { toast('重置失败'); return; }
    toast(r.opened ? `迷你窗已重置为 ${r.w}×${r.h}` : '小窗尺寸已重置，下次打开生效');
  });

  // ---------------- 和大人 ----------------
  initPet();

  // 分类
  $('#addCatBtn').addEventListener('click', () => openCatModal(null));
  refs.catList.addEventListener('click', (e) => {
    const row = e.target.closest('.cat-item');
    if (!row || !row.dataset.cat) return;
    openCatModal(catOf(row.dataset.cat));
  });
  refs.catSwatches.addEventListener('click', (e) => {
    const b = e.target.closest('.swatch');
    if (!b) return;
    editingColor = b.dataset.color;
    renderCatSwatches();
  });
  $('#catSave').addEventListener('click', saveCat);
  $('#catCancel').addEventListener('click', () => { hideModal('catModal'); editingCat = null; });
  $('#catDelete').addEventListener('click', deleteCat);
  refs.catName.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); saveCat(); }
  });

  // 数据
  $('#exportCsv').addEventListener('click', exportCsv);
  $('#exportJson').addEventListener('click', exportJson);
  $('#importJson').addEventListener('click', doImport);
  $('#openBackup').addEventListener('click', () => window.api.openBackupDir());
  $('#checkUpdateBtn').addEventListener('click', async () => {
    const btn = $('#checkUpdateBtn');
    if (btn.disabled) return;
    btn.disabled = true;
    const r = await window.api.checkUpdates();
    btn.disabled = false;
    if (r && r.dev) toast('开发模式不检查更新，安装版可用');
    else if (!r || !r.ok) toast('暂时无法连接更新服务器，请稍后再试');
    else if (!r.version) toast('已是最新版本', { duration: 2600 });
    // 有新版本时由 onUpdateAvailable 统一弹提示，避免重复
  });

  // 通用弹层
  $('#confirmYes').addEventListener('click', () => closeConfirm('yes'));
  $('#confirmAlt').addEventListener('click', () => closeConfirm('alt'));
  $('#confirmNo').addEventListener('click', () => closeConfirm(false));
  $('#mask').addEventListener('click', () => {
    if (!$('#confirmModal').hidden) closeConfirm(false);
    else if (!$('#catModal').hidden) { hideModal('catModal'); editingCat = null; }
  });

  $('#onboardOk').addEventListener('click', () => {
    S.settings.onboarded = true;
    persist();
    hideModal('onboarding');
  });

  // 窗口
  $('#miniBtn').addEventListener('click', () => window.api.toggleMini());
  $('#pinBtn').addEventListener('click', async () => {
    const pinned = await window.api.togglePin();
    S.settings.alwaysOnTop = pinned;
    persist();
    syncThemeUI();
  });
  $('#minBtn').addEventListener('click', () => window.api.minimize());
  $('#closeBtn').addEventListener('click', () => {
    persist();
    window.api.hide();
    toast('已收进托盘，右键托盘图标可退出', { duration: 2600 });
  });

  // 键盘
  document.addEventListener('keydown', (e) => {
    const meta = e.ctrlKey || e.metaKey;
    if (meta && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      openSearch();
      return;
    }
    if (meta && e.key.toLowerCase() === 'n') {
      e.preventDefault();
      closeAllPanes();
      refs.newTask.focus();
      return;
    }
    if (e.key === 'Escape') {
      if (!refs.catMenu.hidden) { closeCatMenu(); return; }
      if (document.querySelector('.modal:not([hidden])')) {
        if (!$('#confirmModal').hidden) closeConfirm(false);
        else if (!$('#onboarding').hidden) return;
        else { hideModal('catModal'); editingCat = null; }
        return;
      }
      const openPaneEl = document.querySelector('.pane.open');
      if (openPaneEl) { closePane(openPaneEl.id); return; }
      if (document.activeElement === refs.newTask) refs.newTask.blur();
    }
  });

  window.api.onFocusInput(() => {
    closeAllPanes();
    refs.newTask.focus();
    refs.newTask.select();
  });

  window.api.onGotoToday(() => {
    closeAllPanes();
    gotoToday();
  });

  // 迷你窗的改动实时同步到主窗
  let remoteTimer = null;
  window.api.onStoreChanged((data) => {
    NP.applyRemote(data);
    clearTimeout(remoteTimer);
    remoteTimer = setTimeout(() => {
      NP.applyTheme().then(syncThemeUI);
      if (S.addCat && !catOf(S.addCat)) S.addCat = null;
      renderFilters();
      refreshCellStates();
      renderProgress();
      renderTasks();
      updateCatPick();
      if (refs.settingsPane.classList.contains('open')) renderCatList();
    }, 60);
  });

  window.addEventListener('beforeunload', () => {
    try {
      window.api.flush({ categories: S.categories, settings: S.settings });
    } catch (_) {}
  });

  // 跟随系统深浅色
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', async () => {
    if ((S.settings.themeMode || 'system') !== 'system') return;
    const dark = await window.api.systemDark();
    document.documentElement.dataset.mode = dark ? 'dark' : 'light';
  });

  // 跨天：应用可能连续开着过夜。只有当前正停在「今天」时才自动跳到新的一天，
  // 用户主动翻看历史日期时不打扰；否则至少刷新今天的高亮与统计。
  let watchedDay = todayKey();
  const checkDayRollover = () => {
    const now = todayKey();
    if (now === watchedDay) return;
    const wasOnToday = S.selected === watchedDay;
    watchedDay = now;
    if (wasOnToday) gotoToday();
    else {
      renderCalendar();
      renderDayHead();
      renderProgress();
      renderTasks();
    }
  };
  setInterval(checkDayRollover, 30000);
  window.addEventListener('focus', checkDayRollover);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) checkDayRollover();
  });
}

function closeAllPanes() {
  document.querySelectorAll('.pane.open').forEach((p) => {
    p.classList.remove('open');
    p.setAttribute('aria-hidden', 'true');
  });
}

function updateCatPick() {
  const c = catOf(S.addCat);
  refs.catPickDot.style.setProperty('--c', c ? c.color : 'var(--ink-3)');
  refs.catPick.title = `分类：${c ? c.name : '未分类'}`;
}

async function loadBackupInfo() {
  const list = await window.api.backupList();
  const note = $('#backupNote');
  if (!list.length) {
    note.textContent = '每天启动自动备份，保留最近 7 份。目前还没有备份（明天启动后会自动生成）。';
  } else {
    note.textContent = `每天启动自动备份，保留最近 7 份。已有 ${list.length} 份，最近一份：${list[0].slice(5).replace('-', '月')}日。`;
  }
}

/* --------------------------------------------------------------------------
   启动
   -------------------------------------------------------------------------- */
async function init() {
  refs.calGrid = $('#calGrid');
  refs.calTitle = $('#calTitle');
  refs.scroll = $('#taskScroll');
  refs.empty = $('#empty');
  refs.addForm = $('#addForm');
  refs.newTask = $('#newTask');
  refs.dayTitle = $('#dayTitle');
  refs.dayWeek = $('#dayWeek');
  refs.todayChip = $('#todayChip');
  refs.dayDone = $('#dayDone');
  refs.dayTotal = $('#dayTotal');
  refs.dayBar = $('#dayBar');
  refs.totalBar = $('#totalBar');
  refs.totalText = $('#totalText');
  refs.filters = $('#filterChips');
  refs.catMenu = $('#catMenu');
  refs.catPick = $('#catPick');
  refs.catPickDot = $('#catPickDot');
  refs.searchInput = $('#searchInput');
  refs.searchResults = $('#searchResults');
  refs.statsBody = $('#statsBody');
  refs.settingsPane = $('#settingsPane');
  refs.catList = $('#catList');
  refs.catName = $('#catName');
  refs.catSwatches = $('#catSwatches');
  refs.catDelete = $('#catDelete');
  refs.accentSwatches = $('#accentSwatches');
  refs.autoLaunch = $('#autoLaunch');
  refs.alwaysTop = $('#alwaysTop');
  refs.toasts = $('#toasts');

  const data = await window.api.load();
  S.tasks = data.tasks || {};
  S.categories = data.categories || [];
  S.settings = Object.assign({
    autoLaunch: true,
    accent: 'royal',
    themeMode: 'system',
    onboarded: false,
    lastAddCat: '',
    alwaysOnTop: false,
    collapsed: {},
  }, data.settings || {});
  S.version = data.version || '1.0.0';
  S.boot = data.boot || {};
  if (!S.settings.collapsed) S.settings.collapsed = {};

  S.addCat = S.settings.lastAddCat && catOf(S.settings.lastAddCat) ? S.settings.lastAddCat : null;

  const now = new Date();
  S.viewY = now.getFullYear();
  S.viewM = now.getMonth();
  S.selected = todayKey();

  await applyTheme();
  bindEvents();

  renderCalendar();
  renderDayHead();
  renderFilters();
  renderProgress();
  renderTasks();
  updateCatPick();
  renderCatList();
  $('#aboutLine').textContent = `奏折 v${S.version}`;

  if (S.boot.recovered && S.boot.recovered.from) {
    const [y, m, d] = S.boot.recovered.from.split('-');
    toast(`数据文件损坏，已从 ${Number(m)}月${Number(d)}日 的备份恢复`, { duration: 7000 });
  } else if (S.boot.lost) {
    toast('数据文件损坏且没有可用备份，已重置为空白数据', { duration: 7000 });
  }

  maybeOnboard();
}

init();

/* ---------------------------------------------------------------------------
   自动更新：主进程推送的下载状态提示
   --------------------------------------------------------------------------- */
window.api.onUpdateAvailable?.((d) => {
  const v = d && d.version ? ` v${d.version}` : '';
  toast(`发现新版本${v}，正在后台下载...`, { id: 'app-update', duration: 6000 });
});

window.api.onUpdateDownloaded?.((d) => {
  const v = d && d.version ? ` v${d.version}` : '';
  toast(`新版本${v}已准备好，点击重启更新`, {
    id: 'app-update-ready',
    sticky: true,
    action: '立即重启',
    onAction: () => window.api.installUpdate(),
  });
});

/* ---------------------------------------------------------------------------
   和大人桌宠：设置面板绑定
   --------------------------------------------------------------------------- */
async function initPet() {
  const range = $('#petScaleRange');
  const label = $('#petScaleText');
  const presets = $('#petPresets');
  const pinned = $('#petPinned');
  const bubble = $('#petBubble');
  const toggleBtn = $('#petToggleBtn');

  let cfg = await window.api.petConfig();

  function paintScale(scale) {
    const pct = Math.round(scale * 100);
    range.value = String(pct);
    range.style.setProperty('--fill', `${((pct - 50) / 100) * 100}%`);
    label.textContent = `${pct}%`;
    [...presets.querySelectorAll('button')].forEach((b) => {
      b.classList.toggle('on', Math.abs(Number(b.dataset.scale) - scale) < 0.06);
    });
  }

  function paintState(c) {
    paintScale(c.scale ?? 1);
    pinned.checked = c.pinned === true;
    bubble.checked = c.bubble !== false;
    toggleBtn.textContent = c.visible ? '隐藏' : '唤出';
  }

  paintState(cfg);

  // 滑块：拖动实时生效（主进程按 60fps 内的频率 setBounds）
  range.addEventListener('input', () => {
    const scale = Number(range.value) / 100;
    paintScale(scale);
    window.api.petSetScale(scale);
  });
  range.addEventListener('change', () => {
    toast(`和大人形象已调至 ${range.value}%`);
  });

  // 三档预设
  presets.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-scale]');
    if (!btn) return;
    const scale = Number(btn.dataset.scale);
    paintScale(scale);
    window.api.petSetScale(scale);
  });

  pinned.addEventListener('change', async () => {
    const v = await window.api.petSetPinned(pinned.checked);
    pinned.checked = v === true;
    toast(v ? '和大人已置顶' : '和大人已取消置顶');
  });

  bubble.addEventListener('change', async () => {
    const v = await window.api.petSetBubble(bubble.checked);
    bubble.checked = v !== false;
    toast(v !== false ? '气泡台词已开启' : '气泡台词已关闭');
  });

  toggleBtn.addEventListener('click', async () => {
    const visible = await window.api.togglePet();
    cfg.visible = visible;
    toggleBtn.textContent = visible ? '隐藏' : '唤出';
    toast(visible ? '和大人上朝了' : '和大人退下了');
  });

  $('#petResetBtn').addEventListener('click', async () => {
    await window.api.petResetPos();
    toast('和大人已回到右下角');
  });

  // 主进程改了配置（例如右键菜单）时同步 UI
  window.api.onPetCfg((c) => {
    cfg = c;
    paintState(c);
  });
}
