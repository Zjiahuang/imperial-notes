// 离屏测量「气泡底边 → 帽顶」的间距，三个缩放档位各测一次（不碰桌面上的真实桌宠）
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

async function measure(scale, text) {
  const cw = Math.round(278 * scale);
  const ch = Math.round(306 * scale);
  const w = Math.max(cw + 24, 260);
  const h = ch + 96;   // 与主进程 petBox() 一致，几何才和真实窗口对齐
  const win = new BrowserWindow({
    width: w,
    height: h,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'stub-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  await win.loadFile(path.join(__dirname, '..', 'renderer', 'pet', 'pet.html'));
  await new Promise((r) => setTimeout(r, 900));
  const res = await win.webContents.executeJavaScript(`(async () => {
    setScale(${scale});
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    showBubble(${JSON.stringify(text)}, 9000, true);
    await new Promise(r => setTimeout(r, 500));   // 等入场动画（translateY）跑完再量
    const el = document.getElementById('bubble');
    const bl = el.getBoundingClientRect();
    const a = bodyRect();
    return {
      scale: ${scale},
      winH: innerHeight, winW: innerWidth,
      bubble: { t: +bl.top.toFixed(1), b: +bl.bottom.toFixed(1), h: +bl.height.toFixed(1) },
      headTop: +a.top.toFixed(1),
      gap: +(a.top - bl.bottom).toFixed(1),
      bubbleClipped: bl.top < 0,
      cssBottom: getComputedStyle(el).bottom,
    };
  })()`);
  const img = await win.webContents.capturePage();
  fs.writeFileSync(
    path.join(__dirname, '..', 'preview', `bubble-${String(scale).replace('.', '_')}.png`),
    img.toPNG()
  );
  win.destroy();
  return res;
}

// show:false + destroy 会触发默认的 window-all-closed 退出，先把默认行为挡掉
app.on('window-all-closed', () => {});

app.whenReady().then(async () => {
  const long = '夜深了，主子早些歇息，明日再批也不迟。';
  for (const s of [0.6, 0.8, 1, 1.5]) {
    const r = await measure(s, s === 1.5 ? long : '主子，今天的折子可还多着呢。');
    console.log('MEASURE', JSON.stringify(r));
  }
  app.quit();
});
