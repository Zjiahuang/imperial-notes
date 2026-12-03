// 占位测量：把 pet.html 离屏渲染成 PNG（保留 alpha），用于精确测量角色在窗口内的位置
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const W = 302;
const H = 402;

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: W,
    height: H,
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
  await new Promise((r) => setTimeout(r, 1500));
  const info = await win.webContents.executeJavaScript(`(() => {
    const a = document.getElementById('anim');
    const r = a.getBoundingClientRect();
    const s = document.getElementById('stage').getBoundingClientRect();
    return { anim: { l: r.left, t: r.top, w: r.width, h: r.height },
             stage: { l: s.left, t: s.top, w: s.width, h: s.height },
             nativeW: a.naturalWidth, nativeH: a.naturalHeight,
             innerW: innerWidth, innerH: innerHeight, dpr: devicePixelRatio };
  })()`);
  console.log('LAYOUT', JSON.stringify(info));
  const img = await win.webContents.capturePage();
  const out = path.join(__dirname, '..', 'preview', 'pet-offscreen.png');
  fs.writeFileSync(out, img.toPNG());
  console.log('SAVED', out, JSON.stringify(img.getSize()));
  app.quit();
});
