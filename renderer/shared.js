'use strict';

/**
 * 主窗口与迷你窗共用的数据层 / 折子渲染 / 批阅动画
 * 两个窗口都通过 window.NP 访问，避免逻辑写两份。
 */
(function () {
  const state = {
    tasks: {},
    categories: [],
    settings: {},
  };

  /* ---------------- 基础工具 ---------------- */
  const pad = (n) => String(n).padStart(2, '0');
  const keyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const todayKey = () => keyOf(new Date());
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
  const truncate = (s, n = 16) => (s.length > n ? `${s.slice(0, n)}…` : s);

  /* ---------------- 分类 ---------------- */
  const catOf = (id) => state.categories.find((c) => c.id === id) || null;
  const catName = (id) => (catOf(id) ? catOf(id).name : '未分类');
  const catColor = (id) => (catOf(id) ? catOf(id).color : 'var(--ink-3)');
  const sortedCats = () => state.categories.slice().sort((a, b) => a.order - b.order);

  function tasksOf(key) {
    return state.tasks[key] || [];
  }

  function byOrder(a, b) {
    return (a.order ?? 0) - (b.order ?? 0) || (a.createdAt || 0) - (b.createdAt || 0);
  }

  /* ---------------- 持久化 ---------------- */
  // 设置/分类仍走整包保存；任务不再整包发送，见 taskOp。
  function persist(extra) {
    window.api.save(Object.assign({
      categories: state.categories,
      settings: state.settings,
    }, extra || {}));
  }

  function taskOp(op) {
    window.api.taskOp(op);
  }

  function applyRemote(data) {
    if (!data) return;
    state.tasks = data.tasks || {};
    state.categories = data.categories || [];
    if (data.settings) Object.assign(state.settings, data.settings);
  }

  /* ---------------- 主题 ---------------- */
  async function applyTheme() {
    const accent = state.settings.accent || 'royal';
    const mode = state.settings.themeMode || 'system';
    document.documentElement.dataset.accent = accent;
    const dark = await window.api.setThemeMode(mode);
    document.documentElement.dataset.mode = dark ? 'dark' : 'light';
  }

  /* ---------------- 折子节点 ---------------- */
  function createTaskNode(task) {
    const li = document.createElement('li');
    li.className = 'task';
    li.dataset.id = task.id;
    li.innerHTML = `
      <button class="check" type="button" aria-label="批阅该折子">
        <svg viewBox="0 0 26 26" aria-hidden="true">
          <circle class="ring" cx="13" cy="13" r="11"></circle>
          <circle class="fill" cx="13" cy="13" r="11"></circle>
          <path class="tick" d="M8.3 13.4l3.3 3.2 6.3-6.7"></path>
        </svg>
      </button>
      <div class="task-main">
        <span class="task-text"><span class="t-dot"></span><span class="t"></span></span>
      </div>
      <button class="del" type="button" aria-label="撤下折子">
        <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
          <path d="M4.2 4.2l7.6 7.6M11.8 4.2l-7.6 7.6" stroke="currentColor"
                stroke-width="1.6" stroke-linecap="round" />
        </svg>
      </button>`;
    updateTaskNode(li, task);
    return li;
  }

  function updateTaskNode(node, task) {
    const t = node.querySelector('.t');
    if (t) {
      if (t.textContent !== task.text) t.textContent = task.text;
      t.hidden = false;
    }
    const dot = node.querySelector('.t-dot');
    if (dot) dot.style.setProperty('--c', catColor(task.categoryId));
    const check = node.querySelector('.check');
    if (check) check.title = task.done ? '撤回批阅' : '批阅';
    node.title = task.text;
    node.classList.toggle('is-done', !!task.done);
  }

  // 批阅时的应声：已批阅 / 准奏 交替，避免每次一模一样
  let approveFlip = 0;
  function approveHint(done) {
    if (done) {
      approveFlip = 1 - approveFlip;
      toast(approveFlip ? '准奏' : '已批阅', { id: 'approve', duration: 1000 });
    } else {
      toast('撤回批阅', { id: 'approve', duration: 1000 });
    }
  }

  /**
   * 勾选 / 取消勾选：只负责数据 + 圆圈填充 → 打勾 → 划线 → 变灰
   * 重排（FLIP 位移）交给调用方，因为主窗和迷你窗列表结构不同。
   */
  async function toggleTask(node, task, onChange, key) {
    if (!node || !task || !key) return false;
    if (node.dataset.busy === '1') return false;

    if (task.done) {
      task.done = false;
      delete task.doneAt;
      node.dataset.busy = '1';
      node.classList.remove('is-done');
      taskOp({ type: 'update', key, id: task.id, patch: { done: false, doneAt: null } });
      onChange?.();
      approveHint(false);
      await wait(300);
      delete node.dataset.busy;
      return true;
    }

    task.done = true;
    task.doneAt = Date.now();
    node.dataset.busy = '1';
    node.classList.add('is-done');
    taskOp({ type: 'update', key, id: task.id, patch: { done: true, doneAt: task.doneAt } });
    onChange?.();
    approveHint(true);
    await wait(540);
    delete node.dataset.busy;
    return true;
  }

  /** 行内编辑 */
  function startEdit(node, task, after, key) {
    if (!node || !task || !key || node.classList.contains('editing')) return;
    const textEl = node.querySelector('.task-text');
    const span = node.querySelector('.t');
    if (!textEl || !span) return;

    node.classList.add('editing');
    span.hidden = true;

    const input = document.createElement('input');
    input.className = 'edit-input';
    input.type = 'text';
    input.maxLength = 120;
    input.value = task.text;
    textEl.appendChild(input);
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);

    const close = () => {
      input.remove();
      span.hidden = false;
      node.classList.remove('editing');
    };

    const commit = (save) => {
      if (!node.classList.contains('editing')) return;
      const v = input.value.trim();
      close();
      if (save && v && v !== task.text) {
        task.text = v;
        // 编辑期间可能收到过其他窗口的广播，state.tasks 已被替换；
        // 同时更新当前状态里的同名任务，避免本地显示停留在旧文本。
        const live = (state.tasks[key] || []).find((t) => t.id === task.id);
        if (live) live.text = v;
        taskOp({ type: 'update', key, id: task.id, patch: { text: v } });
      }
      after?.();
    };

    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); commit(true); }
      else if (e.key === 'Escape') { e.preventDefault(); commit(false); }
    });
    input.addEventListener('blur', () => commit(true));
  }

  /* ---------------- 轻提示 ---------------- */
  const toastMap = new Map();

  function toast(msg, opts = {}) {
    const box = document.getElementById('toasts');
    if (!box) return;
    const id = opts.id || `t_${Date.now()}_${Math.random()}`;
    const existing = toastMap.get(id);
    if (existing) {
      clearTimeout(existing.timer);
      existing.el.remove();
      toastMap.delete(id);
    }

    const el = document.createElement('div');
    el.className = 'toast';
    const text = document.createElement('span');
    text.textContent = msg;
    el.appendChild(text);

    if (opts.action) {
      const b = document.createElement('button');
      b.className = 't-act';
      b.type = 'button';
      b.textContent = opts.action;
      b.addEventListener('click', () => {
        dismiss();
        opts.onAction?.();
      });
      el.appendChild(b);
    }

    box.appendChild(el);

    let timer = opts.sticky ? null : setTimeout(dismiss, opts.duration || 2200);
    function dismiss() {
      if (timer) clearTimeout(timer);
      el.classList.add('out');
      setTimeout(() => el.remove(), 220);
      toastMap.delete(id);
    }
    toastMap.set(id, { el, timer });
  }

  window.NP = {
    state,
    pad, keyOf, todayKey, wait, uid, esc, truncate,
    catOf, catName, catColor, sortedCats, tasksOf, byOrder,
    persist, taskOp, applyRemote, applyTheme,
    createTaskNode, updateTaskNode, toggleTask, startEdit, toast,
  };
})();
