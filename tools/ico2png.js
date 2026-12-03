'use strict';

/**
 * 把 build/icon.ico 解出来转成 PNG，方便肉眼检查（仅开发调试用）
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ico = fs.readFileSync(path.join(__dirname, '..', 'build', 'icon.ico'));
const count = ico.readUInt16LE(4);
const offset = ico.readUInt32LE(6 + 12);
const w = ico.readInt32LE(offset + 4);
const h = ico.readInt32LE(offset + 8) / 2;

const px = ico.subarray(offset + 40, offset + 40 + w * h * 4);
const rgba = Buffer.alloc(w * h * 4);
for (let y = 0; y < h; y++) {
  const srcRow = (h - 1 - y) * w * 4;
  for (let x = 0; x < w; x++) {
    const s = srcRow + x * 4;
    const d = (y * w + x) * 4;
    rgba[d] = px[s + 2];
    rgba[d + 1] = px[s + 1];
    rgba[d + 2] = px[s];
    rgba[d + 3] = px[s + 3];
  }
}

// --- 极简 PNG 编码 ---
const crcTable = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
const crc32 = (buf) => {
  let c = -1;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
};

const raw = Buffer.alloc((w * 4 + 1) * h);
for (let y = 0; y < h; y++) {
  raw[y * (w * 4 + 1)] = 0;
  rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(w, 0);
ihdr.writeUInt32BE(h, 4);
ihdr[8] = 8;
ihdr[9] = 6;
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);

const out = path.join(__dirname, '..', 'build', 'icon-preview.png');
fs.writeFileSync(out, png);
console.log(`预览已生成: ${out}  (${w}x${h})`);
