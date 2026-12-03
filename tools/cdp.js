'use strict';

/**
 * 开发调试用：通过 CDP 连接正在运行的 Electron 窗口
 * 用法: node tools/cdp.js <out.png> [evalExpression] [delayMs]
 */
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const outFile = args[0] || 'build/shot.png';
const expr = args[1] || '';
const delay = Number(args[2] || 500);
let clip = null;
if (args[3]) {
  const [x, y, width, height, scale] = args[3].split(',').map(Number);
  clip = { x, y, width, height, scale: scale || 1 };
}

async function main() {
  const port = process.env.CDP_PORT || 9222;
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const match = process.env.CDP_MATCH;
  const page = list.find((t) => t.type === 'page' && (!match || t.url.includes(match)));
  if (!page) throw new Error('未找到页面目标');

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  let id = 0;
  const pending = new Map();

  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const msgId = ++id;
      pending.set(msgId, { resolve, reject });
      ws.send(JSON.stringify({ id: msgId, method, params }));
    });

  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  });

  await new Promise((res, rej) => {
    ws.addEventListener('open', res);
    ws.addEventListener('error', rej);
  });

  if (expr) {
    const r = await send('Runtime.evaluate', {
      expression: expr,
      awaitPromise: true,
      returnByValue: true,
    });
    if (r.exceptionDetails) {
      console.error('EVAL ERROR:', JSON.stringify(r.exceptionDetails.exception || r.exceptionDetails));
    } else {
      console.log('EVAL:', JSON.stringify(r.result.value));
    }
  }

  await new Promise((r) => setTimeout(r, delay));

  const shot = await send('Page.captureScreenshot', clip ? { format: 'png', clip } : { format: 'png' });
  const out = path.isAbsolute(outFile) ? outFile : path.join(process.cwd(), outFile);
  fs.writeFileSync(out, Buffer.from(shot.data, 'base64'));
  console.log('saved:', out);
  ws.close();
}

main().catch((e) => {
  console.error('FAIL:', e.message);
  process.exit(1);
});
