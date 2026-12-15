#!/usr/bin/env node
/* 从项目现有图标设计（tools/gen-icons.js 的蓝底假名弧）生成 Android 启动图标。
 * 零第三方依赖：用 node 内置 zlib 手工组装 PNG，与原图标生成器同法。
 *  - 传统图标 ic_launcher(_round).png：蓝底圆角方形 + 白色假名弧
 *  - 自适应前景 ic_launcher_foreground.png：透明底 + 白色假名弧（缩到安全区）
 *  - 自适应背景色由 values/ic_launcher_background.xml 提供（品牌蓝） */
'use strict';

const zlib = require('node:zlib');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const RES = path.join(ROOT, 'android', 'app', 'src', 'main', 'res');

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1); t[n] = c; }
  return t;
})();
const crc32 = buf => { let c = -1; for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8); return (c ^ -1) >>> 0; };
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};
const png = (S, channels, px) => {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(S, 0); ihdr.writeUInt32BE(S, 4);
  ihdr[8] = 8; ihdr[9] = channels === 4 ? 6 : 2; // RGBA / RGB
  const raw = Buffer.alloc((S * channels + 1) * S);
  for (let y = 0; y < S; y++) { raw[y * (S * channels + 1)] = 0; px.copy(raw, y * (S * channels + 1) + 1, y * S * channels, (y + 1) * S * channels); }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ]);
};

const PAPER = [250, 250, 247], BLUE = [31, 78, 121], WHITE = [255, 255, 255];

/* 传统启动图标：圆角方形蓝底 + 白色假名弧。 */
function renderLauncher(S) {
  const px = Buffer.alloc(S * S * 3);
  const m = 0.06 * S, r = 0.16 * S;
  const cx = 0.47 * S, cy = 0.51 * S, R = 0.27 * S, W = 0.075 * S;
  const a0 = 30 * Math.PI / 180, a1 = 290 * Math.PI / 180;
  const caps = [[cx + R * Math.cos(a0), cy + R * Math.sin(a0)], [cx + R * Math.cos(a1), cy + R * Math.sin(a1)]];
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const X = x + 0.5, Y = y + 0.5;
    const qx = Math.abs(X - S / 2) - (S / 2 - m - r), qy = Math.abs(Y - S / 2) - (S / 2 - m - r);
    const boxd = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
    let col = boxd <= 0 ? BLUE : PAPER;
    if (boxd <= 0) {
      const dx = X - cx, dy = Y - cy, d = Math.hypot(dx, dy);
      let th = Math.atan2(dy, dx); if (th < 0) th += 2 * Math.PI;
      const ring = Math.abs(d - R) - W / 2;
      let capd = Infinity;
      for (const [ex, ey] of caps) capd = Math.min(capd, Math.hypot(X - ex, Y - ey) - W / 2);
      const ink = Math.min(th >= a0 && th <= a1 ? ring : Infinity, capd);
      if (ink < 0.5) {
        const a = Math.max(0, Math.min(1, 0.5 - ink));
        col = [BLUE[0] + (WHITE[0] - BLUE[0]) * a, BLUE[1] + (WHITE[1] - BLUE[1]) * a, BLUE[2] + (WHITE[2] - BLUE[2]) * a];
      }
    }
    const o = (y * S + x) * 3;
    px[o] = Math.round(col[0]); px[o + 1] = Math.round(col[1]); px[o + 2] = Math.round(col[2]);
  }
  return png(S, 3, px);
}

/* 自适应前景：透明底，白色假名弧居中，缩放进 66/108 安全区。 */
function renderForeground(S) {
  const px = Buffer.alloc(S * S * 4);
  const cx = 0.5 * S, cy = 0.5 * S, R = 0.165 * S, W = 0.046 * S;
  const a0 = 30 * Math.PI / 180, a1 = 290 * Math.PI / 180;
  const caps = [[cx + R * Math.cos(a0), cy + R * Math.sin(a0)], [cx + R * Math.cos(a1), cy + R * Math.sin(a1)]];
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const X = x + 0.5, Y = y + 0.5;
    const dx = X - cx, dy = Y - cy, d = Math.hypot(dx, dy);
    let th = Math.atan2(dy, dx); if (th < 0) th += 2 * Math.PI;
    const ring = Math.abs(d - R) - W / 2;
    let capd = Infinity;
    for (const [ex, ey] of caps) capd = Math.min(capd, Math.hypot(X - ex, Y - ey) - W / 2);
    const ink = Math.min(th >= a0 && th <= a1 ? ring : Infinity, capd);
    const a = ink < 0.5 ? Math.max(0, Math.min(1, 0.5 - ink)) : 0;
    const o = (y * S + x) * 4;
    px[o] = 255; px[o + 1] = 255; px[o + 2] = 255; px[o + 3] = Math.round(a * 255);
  }
  return png(S, 4, px);
}

/* density -> [传统图标边长(48dp 基准), 自适应前景边长(108dp 基准)] */
const DENSITIES = {
  'mdpi': [48, 108],
  'hdpi': [72, 162],
  'xhdpi': [96, 216],
  'xxhdpi': [144, 324],
  'xxxhdpi': [192, 432],
};

for (const [den, [ls, fg]] of Object.entries(DENSITIES)) {
  const dir = path.join(RES, `mipmap-${den}`);
  if (!fs.existsSync(dir)) { console.warn('skip missing', dir); continue; }
  const launcher = renderLauncher(ls);
  fs.writeFileSync(path.join(dir, 'ic_launcher.png'), launcher);
  fs.writeFileSync(path.join(dir, 'ic_launcher_round.png'), launcher);
  fs.writeFileSync(path.join(dir, 'ic_launcher_foreground.png'), renderForeground(fg));
  console.log(`wrote mipmap-${den}: launcher ${ls}px, foreground ${fg}px`);
}

/* 自适应背景色 = 品牌蓝，与前景白弧形成原图标观感。 */
fs.writeFileSync(
  path.join(RES, 'values', 'ic_launcher_background.xml'),
  `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#1F4E79</color>\n</resources>\n`
);
console.log('wrote values/ic_launcher_background.xml (#1F4E79)');
