'use strict';

/**
 * 把一张位图（jpg/png）做成规范的 Windows 应用图标：
 *   圆角矩形（半径 = 画布 18%）+ 四周均匀留白（画布 4.5%）+ 多尺寸 .ico
 *
 * 为什么不用 nativeImage 做缩放：createFromBitmap() 生成的图像会被当成
 * 「不透明明」类型，再 resize 时 alpha 会被强行拉回 255，圆角就没了。
 * 所以这里只用 Electron 解码源图拿到原始 BGRA，剩下的缩放 / 圆角 / 编码
 * 全部用纯 JS 自己做（面积平均 + 预乘 alpha，边缘干净无黑边）。
 *
 * 用法：electron tools/icon-from-image.js [源图路径]
 * 产物：
 *   assets/icon.png        1024 母版（圆角 + 留白，带透明通道）
 *   assets/icon.ico        16/20/24/32/40/48/64/96/128/256（全部圆角）
 *   assets/tray.ico        托盘用头部特写 16/20/24/32/48
 *   build/icon.ico         与 assets/icon.ico 相同，供 electron-builder 使用
 *   renderer/logo.png      96px，界面标题栏 / 引导页用
 */

const { app, nativeImage } = require('electron');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.join(__dirname, '..');
const SRC = process.argv[2] || path.join(ROOT, 'assets', 'icon-src.jpg');
const APP_SIZES = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256];
const TRAY_SIZES = [16, 20, 24, 32, 48];

/* ---------------- 圆角 + 留白参数 ---------------- */
const MASTER = 1024;
const PAD_RATIO = 0.045;   // 四周留白 4.5%（均匀，不贴边）
const RADIUS_RATIO = 0.18; // 圆角半径 18%（规范 15%~20%）
const TRIM_RATIO = 0.024;  // 先裁掉原图自带的边缘白框，避免和我们画的圆角形成双边框

/* ---------------- --frame 模式 ----------------
 * 源图本身已经画好了圆角外框（带浅色描边）时，不要再加留白、不要重画圆角，
 * 否则外框外面又套一层圆角，就成了「双边框」。
 * 这里改成：裁到画面本体外接框，把外框之外的纯白挖成透明，圆角完全交给原图。
 */
const KEEP_FRAME = process.argv.includes('--frame');
const FRAME_WHITE = 252;  // min(r,g,b) 达到该值视为框外白底
const FRAME_RAMP = 2;     // 白→框边的过渡宽度（越小边缘越硬，避免半透明灰边）
const FRAME_RING = 0.1;   // 只在最外 10% 的环带里算透明，避免误伤画面里的白色纸卷
const FRAME_INSET = 0.006; // 再往里裁 0.6%，把原图外圈那层柔和投影切掉（否则深色底上会发灰）

/* ---------------- PNG 编码（8bit RGBA） ---------------- */
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

/** BGRA(自上而下) → PNG Buffer */
function encodePng(w, h, bgra) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 6;  // color type: RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = w * 4;
  const raw = Buffer.alloc((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (stride + 1)] = 0; // filter: none
    for (let x = 0; x < w; x++) {
      const s = (y * w + x) * 4;
      const d = y * (stride + 1) + 1 + x * 4;
      raw[d] = bgra[s + 2];     // R
      raw[d + 1] = bgra[s + 1]; // G
      raw[d + 2] = bgra[s];     // B
      raw[d + 3] = bgra[s + 3]; // A
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/* ---------------- 缩放：预乘 alpha 的面积平均 ---------------- */
function resample(src, sw, sh, dw, dh) {
  const out = Buffer.alloc(dw * dh * 4);
  const scaleX = sw / dw;
  const scaleY = sh / dh;

  for (let y = 0; y < dh; y++) {
    const sy0 = y * scaleY;
    const sy1 = sy0 + scaleY;
    const iy0 = Math.floor(sy0);
    const iy1 = Math.min(sh, Math.ceil(sy1));
    for (let x = 0; x < dw; x++) {
      const sx0 = x * scaleX;
      const sx1 = sx0 + scaleX;
      const ix0 = Math.floor(sx0);
      const ix1 = Math.min(sw, Math.ceil(sx1));

      let aSum = 0;
      let bSum = 0;
      let gSum = 0;
      let rSum = 0;
      let wSum = 0;

      for (let sy = iy0; sy < iy1; sy++) {
        const wy = Math.min(sy + 1, sy1) - Math.max(sy, sy0);
        if (wy <= 0) continue;
        for (let sx = ix0; sx < ix1; sx++) {
          const wx = Math.min(sx + 1, sx1) - Math.max(sx, sx0);
          if (wx <= 0) continue;
          const wgt = wx * wy;
          const i = (sy * sw + sx) * 4;
          const a = src[i + 3] / 255;
          const wa = wgt * a;
          bSum += src[i] * wa;
          gSum += src[i + 1] * wa;
          rSum += src[i + 2] * wa;
          aSum += wa;
          wSum += wgt;
        }
      }

      const d = (y * dw + x) * 4;
      if (aSum > 0) {
        out[d] = Math.round(bSum / aSum);
        out[d + 1] = Math.round(gSum / aSum);
        out[d + 2] = Math.round(rSum / aSum);
        out[d + 3] = Math.round((aSum / wSum) * 255);
      }
    }
  }
  return out;
}

/* ---------------- 圆角遮罩 ---------------- */
function inRoundRect(px, py, x0, y0, x1, y1, r) {
  if (px < x0 || px > x1 || py < y0 || py > y1) return false;
  const cx = Math.min(Math.max(px, x0 + r), x1 - r);
  const cy = Math.min(Math.max(py, y0 + r), y1 - r);
  const dx = px - cx;
  const dy = py - cy;
  return dx * dx + dy * dy <= r * r;
}

/** 圆角 + 留白，输出 MASTER×MASTER 的 BGRA */
function roundAndPad(srcBuf, sw, sh) {
  // 1. 居中裁成正方形（并内缩掉原图自带的边缘框线）
  const side0 = Math.min(sw, sh);
  const trim = Math.round(side0 * TRIM_RATIO);
  const side = side0 - trim * 2;
  const cx = Math.round((sw - side) / 2);
  const cy = Math.round((sh - side) / 2);
  const square = Buffer.alloc(side * side * 4);
  for (let y = 0; y < side; y++) {
    srcBuf.copy(square, y * side * 4, ((cy + y) * sw + cx) * 4, ((cy + y) * sw + cx + side) * 4);
  }

  // 2. 缩到留白后的内框
  const inner = Math.round(MASTER * (1 - PAD_RATIO * 2));
  const pad = Math.round((MASTER - inner) / 2);
  const scaled = resample(square, side, side, inner, inner);

  // 3. 贴进透明画布，套圆角遮罩
  const out = Buffer.alloc(MASTER * MASTER * 4);
  const r = MASTER * RADIUS_RATIO;
  const x0 = pad;
  const y0 = pad;
  const x1 = pad + inner - 1;
  const y1 = pad + inner - 1;

  const SS = 4;                 // 4x4 超采样，圆角边缘平滑
  const step = 1 / SS;
  const half = step / 2;

  for (let y = 0; y < MASTER; y++) {
    for (let x = 0; x < MASTER; x++) {
      if (x < pad || y < pad || x >= pad + inner || y >= pad + inner) continue; // 留白区保持全透明
      let hits = 0;
      for (let a = 0; a < SS; a++) {
        for (let b = 0; b < SS; b++) {
          if (inRoundRect(x + a * step + half, y + b * step + half, x0, y0, x1, y1, r)) hits++;
        }
      }
      if (!hits) continue;
      const si = ((y - pad) * inner + (x - pad)) * 4;
      const di = (y * MASTER + x) * 4;
      out[di] = scaled[si];
      out[di + 1] = scaled[si + 1];
      out[di + 2] = scaled[si + 2];
      out[di + 3] = Math.round((scaled[si + 3] * hits) / (SS * SS));
    }
  }
  return { buf: out, inner, pad };
}

/* ---------------- --frame：沿用原图自带圆角外框 ---------------- */
/** 裁到非白外接框，框外纯白挖透明，原图圆角即为图标圆角 */
function frameMaster(srcBuf, sw, sh) {
  // 1. 找画面本体外接框（框外是纯白画布）
  let x0 = sw, y0 = sh, x1 = -1, y1 = -1;
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const i = (y * sw + x) * 4;
      const m = Math.min(srcBuf[i], srcBuf[i + 1], srcBuf[i + 2]);
      if (m < FRAME_WHITE - FRAME_RAMP) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) return roundAndPad(srcBuf, sw, sh); // 整张都白，退回默认

  // 2. 居中取正方形（再内缩一点，切掉外圈柔和投影）
  const side0 = Math.min(sw, sh, Math.max(x1 - x0 + 1, y1 - y0 + 1));
  const cx0 = Math.max(0, Math.min(sw - side0, Math.round((x0 + x1 + 1 - side0) / 2)));
  const cy0 = Math.max(0, Math.min(sh - side0, Math.round((y0 + y1 + 1 - side0) / 2)));
  const inset = Math.round(side0 * FRAME_INSET);
  const side = side0 - inset * 2;
  const cx = cx0 + inset;
  const cy = cy0 + inset;

  // 3. 环带内按亮度给 alpha，框外白底透明，框线保留
  const sq = Buffer.alloc(side * side * 4);
  const ring = Math.round(side * FRAME_RING);
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const s = ((cy + y) * sw + (cx + x)) * 4;
      const d = (y * side + x) * 4;
      sq[d] = srcBuf[s];
      sq[d + 1] = srcBuf[s + 1];
      sq[d + 2] = srcBuf[s + 2];
      const nearEdge = x < ring || y < ring || x >= side - ring || y >= side - ring;
      if (!nearEdge) {
        sq[d + 3] = 255;
      } else {
        const m = Math.min(srcBuf[s], srcBuf[s + 1], srcBuf[s + 2]);
        const a = Math.max(0, Math.min(1, (FRAME_WHITE - m) / FRAME_RAMP));
        sq[d + 3] = Math.round(a * 255);
      }
    }
  }
  console.log(`保留原图外框：裁 ${cx},${cy} ${side}x${side}  →  ${MASTER}x${MASTER}（不加留白/重画圆角）`);
  return { buf: resample(sq, side, side, MASTER, MASTER) };
}

/* ---------------- ICO 编码 ---------------- */
function buildDib(size, bgra) {
  const maskRowBytes = Math.ceil(size / 8 / 4) * 4;
  const maskBytes = maskRowBytes * size;
  const bmpBytes = size * size * 4;
  const dib = Buffer.alloc(40 + bmpBytes + maskBytes);

  dib.writeUInt32LE(40, 0);
  dib.writeInt32LE(size, 4);
  dib.writeInt32LE(size * 2, 8);
  dib.writeUInt16LE(1, 12);
  dib.writeUInt16LE(32, 14);
  dib.writeUInt32LE(0, 16);
  dib.writeUInt32LE(bmpBytes, 20);

  for (let y = 0; y < size; y++) {
    const srcRow = (size - 1 - y) * size * 4; // DIB 自下而上
    bgra.copy(dib, 40 + y * size * 4, srcRow, srcRow + size * 4);
  }
  for (let y = 0; y < size; y++) {
    const srcRow = (size - 1 - y) * size * 4;
    const rowOff = 40 + bmpBytes + y * maskRowBytes;
    for (let x = 0; x < size; x++) {
      if (bgra[srcRow + x * 4 + 3] < 128) dib[rowOff + (x >> 3)] |= 0x80 >> (x & 7);
    }
  }
  return dib;
}

function buildIco(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);

  let offset = 6 + images.length * 16;
  const entries = [];
  for (const img of images) {
    const e = Buffer.alloc(16);
    e.writeUInt8(img.size >= 256 ? 0 : img.size, 0);
    e.writeUInt8(img.size >= 256 ? 0 : img.size, 1);
    e.writeUInt8(0, 2);
    e.writeUInt8(0, 3);
    e.writeUInt16LE(1, 4);
    e.writeUInt16LE(32, 6);
    e.writeUInt32LE(img.dib.length, 8);
    e.writeUInt32LE(offset, 12);
    entries.push(e);
    offset += img.dib.length;
  }
  return Buffer.concat([header, ...entries, ...images.map((i) => i.dib)]);
}

/** 由母版位图生成多尺寸 ICO */
function icoFrom(buf, masterSize, sizes) {
  return buildIco(
    sizes.map((size) => ({
      size,
      dib: buildDib(size, resample(buf, masterSize, masterSize, size, size)),
    }))
  );
}

/* ---------------- 主流程 ---------------- */
app.whenReady().then(() => {
  const base = nativeImage.createFromPath(SRC);
  if (base.isEmpty()) {
    console.error('无法读取源图:', SRC);
    app.exit(1);
    return;
  }
  const { width, height } = base.getSize();
  const srcBuf = base.getBitmap(); // BGRA，仅用来取原始像素
  console.log(`源图: ${SRC} (${width}x${height})`);

  // 1. 圆角 + 留白母版（--frame 时沿用原图自带外框）
  let master;
  let inner;
  let pad;
  if (KEEP_FRAME) {
    ({ buf: master } = frameMaster(srcBuf, width, height));
    inner = MASTER;
    pad = 0;
  } else {
    ({ buf: master, inner, pad } = roundAndPad(srcBuf, width, height));
    console.log(`母版 ${MASTER}x${MASTER}  内框 ${inner}px  留白 ${pad}px  圆角 ${Math.round(MASTER * RADIUS_RATIO)}px`);
  }
  fs.writeFileSync(path.join(ROOT, 'assets', 'icon.png'), encodePng(MASTER, MASTER, master));

  // 2. 应用主图标（多尺寸，全部由圆角母版缩放）
  const appIco = icoFrom(master, MASTER, APP_SIZES);
  fs.writeFileSync(path.join(ROOT, 'assets', 'icon.ico'), appIco);
  fs.writeFileSync(path.join(ROOT, 'build', 'icon.ico'), appIco);

  // 3. 托盘图标：头部特写（托盘尺寸小，圆角交给系统处理）
  const s = Math.round(width * 0.62);
  const hx = Math.round(width * 0.5);
  const hy = Math.round(height * 0.34);
  const cropX = Math.max(0, Math.min(width - s, hx - Math.round(s / 2)));
  const cropY = Math.max(0, Math.min(height - s, hy - Math.round(s / 2)));
  const head = Buffer.alloc(s * s * 4);
  for (let y = 0; y < s; y++) {
    srcBuf.copy(head, y * s * 4, ((cropY + y) * width + cropX) * 4, ((cropY + y) * width + cropX + s) * 4);
  }
  fs.writeFileSync(path.join(ROOT, 'assets', 'tray.ico'), icoFrom(head, s, TRAY_SIZES));
  fs.writeFileSync(path.join(ROOT, 'assets', 'tray.png'), encodePng(64, 64, resample(head, s, s, 64, 64)));

  // 4. 界面标题栏 / 引导页小图标
  fs.writeFileSync(
    path.join(ROOT, 'renderer', 'logo.png'),
    encodePng(96, 96, resample(master, MASTER, MASTER, 96, 96))
  );

  const kb = (b) => `${(b.length / 1024).toFixed(1)} KB`;
  console.log(`assets/icon.ico  ${kb(appIco)}  (${APP_SIZES.join('/')})`);
  console.log('assets/tray.ico  ok');
  console.log('assets/icon.png / assets/tray.png / renderer/logo.png  ok');
  app.quit();
});
