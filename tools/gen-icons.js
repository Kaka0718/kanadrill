// Generate icon-192.png / icon-512.png: blue rounded square + white kana stroke.
// Zero dependencies — the PNG container is hand-assembled with node's built-in zlib.
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');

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

function render(S) {
  const px = Buffer.alloc(S * S * 3);
  const PAPER = [250, 250, 247], BLUE = [31, 78, 121], WHITE = [255, 255, 255];
  const m = 0.06 * S, r = 0.16 * S;                                        // rounded square
  const cx = 0.47 * S, cy = 0.51 * S, R = 0.27 * S, W = 0.075 * S;         // kana arc
  const a0 = 30 * Math.PI / 180, a1 = 290 * Math.PI / 180;                 // gap faces upper-right
  const caps = [[cx + R * Math.cos(a0), cy + R * Math.sin(a0)], [cx + R * Math.cos(a1), cy + R * Math.sin(a1)]];
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const px_ = x + 0.5, py_ = y + 0.5;
    const qx = Math.abs(px_ - S / 2) - (S / 2 - m - r), qy = Math.abs(py_ - S / 2) - (S / 2 - m - r);
    const boxd = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
    let col = boxd <= 0 ? BLUE : PAPER;
    if (boxd <= 0) {
      const dx = px_ - cx, dy = py_ - cy, d = Math.hypot(dx, dy);
      let th = Math.atan2(dy, dx); if (th < 0) th += 2 * Math.PI;
      const ring = Math.abs(d - R) - W / 2;
      let capd = Infinity;
      for (const [ex, ey] of caps) capd = Math.min(capd, Math.hypot(px_ - ex, py_ - ey) - W / 2);
      const ink = Math.min(th >= a0 && th <= a1 ? ring : Infinity, capd);
      if (ink < 0.5) {
        const a = Math.max(0, Math.min(1, 0.5 - ink));                     // 1px feather
        col = [BLUE[0] + (WHITE[0] - BLUE[0]) * a, BLUE[1] + (WHITE[1] - BLUE[1]) * a, BLUE[2] + (WHITE[2] - BLUE[2]) * a];
      }
    }
    const o = (y * S + x) * 3;
    px[o] = Math.round(col[0]); px[o + 1] = Math.round(col[1]); px[o + 2] = Math.round(col[2]);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(S, 0); ihdr.writeUInt32BE(S, 4); ihdr[8] = 8; ihdr[9] = 2; // 8-bit RGB
  const raw = Buffer.alloc((S * 3 + 1) * S);
  for (let y = 0; y < S; y++) { raw[y * (S * 3 + 1)] = 0; px.copy(raw, y * (S * 3 + 1) + 1, y * S * 3, (y + 1) * S * 3); }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ]);
}

for (const S of [192, 512]) {
  const f = path.join(__dirname, '..', `icon-${S}.png`);
  fs.writeFileSync(f, render(S));
  console.log('wrote', f, fs.statSync(f).size, 'bytes');
}
