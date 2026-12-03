'use strict';

/**
 * 从 Windows PE（.exe/.dll）里把图标资源（RT_GROUP_ICON + RT_ICON）提取成 PNG，
 * 用来确认打包后的 exe 到底嵌了哪张图标。
 *
 * 用法：node tools/dump-pe-icon.js <exe路径> <输出目录>
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

/* ---------- PNG 编码 ---------- */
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
function encodePng(w, h, bgra) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const stride = w * 4;
  const raw = Buffer.alloc((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (stride + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const s = (y * w + x) * 4;
      const d = y * (stride + 1) + 1 + x * 4;
      raw[d] = bgra[s + 2];
      raw[d + 1] = bgra[s + 1];
      raw[d + 2] = bgra[s];
      raw[d + 3] = bgra[s + 3];
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/* ---------- PE 解析 ---------- */
const exePath = process.argv[2];
const outDir = process.argv[3] || path.join(__dirname, '..', 'preview', 'exe-icons');
const buf = fs.readFileSync(exePath);

const peOff = buf.readUInt32LE(0x3c);
if (buf.toString('ascii', peOff, peOff + 4) !== 'PE\0\0') throw new Error('不是 PE 文件');

const coff = peOff + 4;
const numSections = buf.readUInt16LE(coff + 2);
const optSize = buf.readUInt16LE(coff + 16);
const optOff = coff + 20;
const magic = buf.readUInt16LE(optOff);
const dirOff = optOff + (magic === 0x20b ? 112 : 96);
const resRva = buf.readUInt32LE(dirOff + 2 * 8);
const resSize = buf.readUInt32LE(dirOff + 2 * 8 + 4);
if (!resRva) throw new Error('没有资源目录');

const sections = [];
for (let i = 0; i < numSections; i++) {
  const s = optOff + optSize + i * 40;
  sections.push({
    name: buf.toString('ascii', s, s + 8).replace(/\0+$/, ''),
    va: buf.readUInt32LE(s + 12),
    size: buf.readUInt32LE(s + 16),
    raw: buf.readUInt32LE(s + 20),
  });
}

function rvaToOff(rva) {
  for (const s of sections) {
    if (rva >= s.va && rva < s.va + Math.max(s.size, 1)) return s.raw + (rva - s.va);
  }
  return resRva ? rvaToOffFallback(rva) : -1;
}
function rvaToOffFallback(rva) {
  // 资源段：RVA 基于 section 起点
  const resSec = sections.find((s) => s.va <= resRva && resRva < s.va + s.size);
  if (!resSec) return -1;
  return resSec.raw + (rva - resSec.va);
}

/** 遍历资源目录，返回 [{typeId, id, dataRva, size}] */
function walk(dirBase, level, typeId, acc) {
  const start = rvaToOff(dirBase);
  if (start < 0) return;
  const named = buf.readUInt16LE(start + 12);
  const ids = buf.readUInt16LE(start + 14);
  for (let i = 0; i < named + ids; i++) {
    const e = start + 16 + i * 8;
    const nameField = buf.readUInt32LE(e);
    const offField = buf.readUInt32LE(e + 4);
    const isSub = (offField & 0x80000000) !== 0;
    const childOff = offField & 0x7fffffff;
    if (level === 0) {
      if (isSub) walk(dirBase + childOff, 1, nameField & 0xffff, acc);
    } else if (level === 1) {
      if (isSub) walk(dirBase + childOff, 2, typeId, acc);
    } else {
      // data entry
      const de = rvaToOff(dirBase + childOff);
      const dataRva = buf.readUInt32LE(de);
      const size = buf.readUInt32LE(de + 4);
      acc.push({ typeId, id: nameField & 0xffff, dataRva, size });
    }
  }
}

const entries = [];
walk(resRva, 0, 0, entries);

const groups = entries.filter((e) => e.typeId === 14);
const icons = new Map(entries.filter((e) => e.typeId === 3).map((e) => [e.id, e]));

fs.mkdirSync(outDir, { recursive: true });

function dibToPng(data) {
  // BITMAPINFOHEADER
  const hdrSize = data.readUInt32LE(0);
  const w = data.readInt32LE(4);
  const h = Math.round(data.readInt32LE(8) / 2);
  const bitCount = data.readUInt16LE(14);
  if (bitCount !== 32) return null;
  const px = hdrSize;
  const bgra = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    const srcRow = px + (h - 1 - y) * w * 4;
    data.copy(bgra, y * w * 4, srcRow, srcRow + w * 4);
  }
  return { w, h, png: encodePng(w, h, bgra), bgra };
}

let report = [];
for (const g of groups) {
  const gd = buf.subarray(rvaToOff(g.dataRva), rvaToOff(g.dataRva) + g.size);
  const count = gd.readUInt16LE(4);
  report.push(`图标组 #${g.id}  含 ${count} 个尺寸`);
  for (let i = 0; i < count; i++) {
    const e = 6 + i * 14;
    const w = gd.readUInt8(e) || 256;
    const h = gd.readUInt8(e + 1) || 256;
    const bytes = gd.readUInt32LE(e + 8);
    const id = gd.readUInt16LE(e + 12);
    const icon = icons.get(id);
    if (!icon) continue;
    const off = rvaToOff(icon.dataRva);
    const data = buf.subarray(off, off + icon.size);
    if (data.readUInt32BE(0) === 0x89504e47) {
      fs.writeFileSync(path.join(outDir, `grp${g.id}-${w}x${h}.png`), data);
      report.push(`  ${w}x${h}  PNG 直存`);
    } else {
      const r = dibToPng(data);
      if (r) {
        fs.writeFileSync(path.join(outDir, `grp${g.id}-${r.w}x${r.h}.png`), r.png);
        // 四角 alpha
        const a = (x, y) => r.bgra[(y * r.w + x) * 4 + 3];
        report.push(`  ${r.w}x${r.h}  DIB  角alpha=${a(0, 0)},${a(r.w - 1, 0)},${a(0, r.h - 1)},${a(r.w - 1, r.h - 1)}`);
      } else {
        report.push(`  ${w}x${h}  DIB  非 32bit，跳过`);
      }
    }
  }
}
console.log(report.join('\n'));
console.log(`\n输出目录: ${outDir}`);
