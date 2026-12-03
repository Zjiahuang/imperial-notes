'use strict';

/**
 * 解析 animated WebP 的帧数与总时长，回填到 renderer/pet/animations/layout.json。
 * 桌宠播放一次性动画时靠这个时长决定「什么时候回到待机」，不依赖图片加载的回调。
 *
 * 用法：node tools/pet-layout.js
 */

const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', 'renderer', 'pet', 'animations');
const layout = JSON.parse(fs.readFileSync(path.join(DIR, 'layout.json'), 'utf8'));

/** 读 RIFF 容器里的 ANMF 帧，累加 Duration（毫秒） */
function webpDuration(buf) {
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WEBP') return null;
  let off = 12;
  let frames = 0;
  let total = 0;
  let loop = 1;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    const body = off + 8;
    if (id === 'ANIM') {
      // payload: background(4) loopCount(2)
      if (size >= 6) loop = buf.readUInt16LE(body + 4);
    } else if (id === 'ANMF') {
      // payload: x(3) y(3) w-1(3) h-1(3) duration(3) flags(1) ...
      if (size >= 16) {
        const dur = buf[body + 12] | (buf[body + 13] << 8) | (buf[body + 14] << 16);
        total += dur;
        frames++;
      }
    }
    off = body + size + (size & 1); // 奇数长度补 1 字节对齐
  }
  if (!frames) return null;
  return { frames, durationMs: total, loopCount: loop };
}

let changed = 0;
for (const file of fs.readdirSync(DIR)) {
  if (!file.endsWith('.webp')) continue;
  const key = file.replace(/\.webp$/, '');
  const info = webpDuration(fs.readFileSync(path.join(DIR, file)));
  if (!info) continue;
  layout[key] = layout[key] || {};
  layout[key].frames = info.frames;
  layout[key].durationMs = info.durationMs;
  layout[key].loopCount = info.loopCount;
  changed++;
}

// 静态图（png）给一个占位时长
for (const key of Object.keys(layout)) {
  if (!layout[key].durationMs) {
    layout[key].durationMs = 0;
    layout[key].frames = layout[key].frames || 1;
  }
}

fs.writeFileSync(path.join(DIR, 'layout.json'), JSON.stringify(layout, null, 1));
console.log(`已回填 ${changed} 段动画时长`);
const rows = Object.entries(layout)
  .filter(([, v]) => v.durationMs)
  .sort((a, b) => b[1].durationMs - a[1].durationMs);
for (const [k, v] of rows.slice(0, 8)) {
  console.log(`  ${k}: ${v.frames} 帧 / ${(v.durationMs / 1000).toFixed(1)}s`);
}
