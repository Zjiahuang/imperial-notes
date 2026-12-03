'use strict';

/**
 * 生成多尺寸 build/icon.ico + assets/icon.ico（16/24/32/48/64/128/256）
 * 纯 Node 手写 SDF 渲染 + ICO 编码，无需任何图形依赖。
 */

const fs = require('fs');
const path = require('path');

const SIZES = [16, 24, 32, 48, 64, 128, 256];
const BASE = 256;

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const cov = (sd) => clamp(0.5 - sd, 0, 1);
const mix = (a, b, t) => a + (b - a) * t;

function sdRoundRect(px, py, cx, cy, hw, hh, r) {
  const qx = Math.abs(px - cx) - (hw - r);
  const qy = Math.abs(py - cy) - (hh - r);
  const ax = Math.max(qx, 0);
  const ay = Math.max(qy, 0);
  return Math.hypot(ax, ay) + Math.min(Math.max(qx, qy), 0) - r;
}

function sdSegment(px, py, ax, ay, bx, by) {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const h = clamp((pax * bax + pay * bay) / (bax * bax + bay * bay), 0, 1);
  return Math.hypot(pax - bax * h, pay - bay * h);
}

const C1 = [229, 143, 102];
const C2 = [188, 79, 45];

/** 渲染指定尺寸的 BGRA 像素（行序自下而上，供 DIB 使用） */
function renderIcon(size) {
  const k = size / BASE;
  const px = Buffer.alloc(size * size * 4);
  const pad = 8 * k;
  const rad = 58 * k;
  const cx = size / 2;
  const cy = size / 2;
  const A = [76 * k, 133 * k];
  const B = [110 * k, 166 * k];
  const C = [182 * k, 90 * k];
  const stroke = Math.max(13.5 * k, size * 0.085);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const sx = x + 0.5;
      const sy = y + 0.5;
      const d = sdRoundRect(sx, sy, cx, cy, size / 2 - pad, size / 2 - pad, rad);
      const a = cov(d);
      if (a <= 0) continue;

      const t = clamp((sx + sy) / (size * 2), 0, 1);
      let r = mix(C1[0], C2[0], t);
      let g = mix(C1[1], C2[1], t);
      let b = mix(C1[2], C2[2], t);

      const shade = 0.94 + 0.1 * (1 - sy / size);
      r *= shade; g *= shade; b *= shade;

      const seg = Math.min(
        sdSegment(sx, sy, A[0], A[1], B[0], B[1]),
        sdSegment(sx, sy, B[0], B[1], C[0], C[1])
      );
      const wc = cov(seg - stroke);
      if (wc > 0) {
        r = mix(r, 255, wc);
        g = mix(g, 255, wc);
        b = mix(b, 255, wc);
      }

      const row = size - 1 - y;
      const i = (row * size + x) * 4;
      px[i] = Math.round(clamp(b, 0, 255));
      px[i + 1] = Math.round(clamp(g, 0, 255));
      px[i + 2] = Math.round(clamp(r, 0, 255));
      px[i + 3] = Math.round(a * 255);
    }
  }
  return px;
}

function buildDib(size, pixels) {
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
  pixels.copy(dib, 40);

  for (let y = 0; y < size; y++) {
    const rowOff = 40 + bmpBytes + y * maskRowBytes;
    for (let x = 0; x < size; x++) {
      if (pixels[(y * size + x) * 4 + 3] < 128) dib[rowOff + (x >> 3)] |= 0x80 >> (x & 7);
    }
  }
  return dib;
}

function buildIco() {
  const images = SIZES.map((size) => ({ size, dib: buildDib(size, renderIcon(size)) }));
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);

  let offset = 6 + images.length * 16;
  const entries = [];
  for (const img of images) {
    const e = Buffer.alloc(16);
    e.writeUInt8(img.size === 256 ? 0 : img.size, 0);
    e.writeUInt8(img.size === 256 ? 0 : img.size, 1);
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

const ico = buildIco();
const root = path.join(__dirname, '..');
for (const dir of [path.join(root, 'build'), path.join(root, 'assets')]) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'icon.ico'), ico);
}
console.log(`icon 已生成（${SIZES.length} 个尺寸）: ${(ico.length / 1024).toFixed(1)} KB`);
