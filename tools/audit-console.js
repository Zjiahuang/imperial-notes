'use strict';

/**
 * 体检用：连上所有渲染进程页面，重新加载一次并收集
 * console 错误/警告、未捕获异常、资源加载失败。
 * 用法: node tools/audit-console.js [port]
 */
const port = process.argv[2] || process.env.CDP_PORT || 9444;

function connect(url) {
  const ws = new WebSocket(url);
  let id = 0;
  const pending = new Map();
  const events = [];
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const mid = ++id;
      pending.set(mid, { resolve, reject });
      ws.send(JSON.stringify({ id: mid, method, params }));
    });
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    } else if (msg.method) {
      events.push(msg);
    }
  });
  const open = new Promise((res, rej) => {
    ws.addEventListener('open', res);
    ws.addEventListener('error', rej);
  });
  return { ws, send, events, open };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const pages = list.filter((t) => t.type === 'page');
  if (!pages.length) throw new Error('没有找到页面');

  const jobs = pages.map(async (page) => {
    const c = await connect(page.webSocketDebuggerUrl);
    await c.open;
    await c.send('Runtime.enable');
    await c.send('Log.enable');
    await c.send('Page.enable');
    await c.send('Page.reload', { ignoreCache: true });
    await sleep(3500);
    const out = [];
    for (const e of c.events) {
      if (e.method === 'Runtime.consoleAPICalled') {
        const type = e.params.type;
        if (type !== 'error' && type !== 'warning' && type !== 'assert') continue;
        const text = (e.params.args || [])
          .map((a) => a.value ?? a.description ?? a.type)
          .join(' ');
        out.push(`[console.${type}] ${text}`);
      } else if (e.method === 'Runtime.exceptionThrown') {
        const d = e.params.exceptionDetails;
        out.push(`[exception] ${d.text} ${d.exception && (d.exception.description || d.exception.value) || ''}`);
      } else if (e.method === 'Log.entryAdded') {
        const en = e.params.entry;
        if (en.level === 'error' || en.level === 'warning') {
          out.push(`[log.${en.level}] ${en.text} ${en.url || ''}`);
        }
      }
    }
    c.ws.close();
    return { url: page.url, problems: out };
  });

  const results = await Promise.all(jobs);
  for (const r of results) {
    console.log(`\n=== ${r.url}`);
    if (!r.problems.length) console.log('  (无错误/警告)');
    for (const p of r.problems) console.log('  ' + p);
  }
}

main().catch((e) => {
  console.error('FAIL:', e.message);
  process.exit(1);
});
