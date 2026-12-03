(async () => {
  const R = {};
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const anim = document.getElementById('anim');
  const mirror = document.getElementById('mirror');
  const bubble = document.getElementById('bubble');
  const btext = document.getElementById('bubbleText');
  const rect = anim.getBoundingClientRect();
  const cx = Math.round(rect.left + rect.width / 2);
  const cy = Math.round(rect.top + rect.height * 0.6);
  const txt = () => (btext ? btext.textContent.trim() : '');

  const ev = (type, x, y, extra) =>
    new PointerEvent(type, Object.assign({
      bubbles: true, cancelable: true, pointerId: 1, button: 0, buttons: 1,
      clientX: x, clientY: y,
      screenX: Math.round(window.screenX + x),
      screenY: Math.round(window.screenY + y),
    }, extra || {}));

  R.rect = { x: cx, y: cy, w: Math.round(rect.width), h: Math.round(rect.height) };
  R.scale = getComputedStyle(mirror).transform;

  // 1) 短按 → 点击
  const before = { x: window.screenX, y: window.screenY };
  anim.dispatchEvent(ev('pointerdown', cx, cy));
  await sleep(45);
  anim.dispatchEvent(ev('pointerup', cx, cy, { buttons: 0 }));
  await sleep(700);
  R.tap = { text: txt(), shown: bubble.classList.contains('show'), moved: window.screenX !== before.x || window.screenY !== before.y };

  // 2) 长按 320ms 不动 → 进入拖拽模式，不触发点击
  await sleep(1200);
  const t0 = txt();
  anim.dispatchEvent(ev('pointerdown', cx, cy));
  await sleep(320);
  R.longPress = { lifted: mirror.classList.contains('lifted'), grabbing: document.body.classList.contains('grabbing') };
  anim.dispatchEvent(ev('pointerup', cx, cy, { buttons: 0 }));
  await sleep(500);
  R.longPress.textChanged = txt() !== t0;
  R.longPress.landingCleared = !mirror.classList.contains('landing');

  // 3) 2 秒内连点 4 次 → 彩蛋
  await sleep(2000);
  const eggBefore = txt();
  for (let i = 0; i < 4; i++) {
    anim.dispatchEvent(ev('pointerdown', cx, cy));
    await sleep(35);
    anim.dispatchEvent(ev('pointerup', cx, cy, { buttons: 0 }));
    await sleep(90);
  }
  await sleep(500);
  R.egg = { text: txt(), changed: txt() !== eggBefore, anim: anim.getAttribute('src') };

  // 4) 进度汇报
  const p = await window.api.petProgress();
  const outs = [];
  for (let i = 0; i < 10; i++) outs.push((await buildClickOutput()).text);
  R.progress = { data: p, outs: Array.from(new Set(outs)) };

  return JSON.stringify(R, null, 1);
})()
