// Synthetic handwriting generator for the dataset tooling.
//
// Same distortion model as recog.test.js's `hand()`: affine wobble (rotation,
// aspect, scale, shear, offset), elastic warp, per-point jitter, plus the
// structural quirks people actually do - merging two strokes, splitting one,
// writing them out of order. An independent implementation (the test helpers
// are test-only), so the evaluation fixtures and the shipped synthetic dataset
// can be regenerated deterministically without reaching into test files.
//
// The output is ALWAYS synthetic: records carry no real-person data and the
// generator stamps createdAt from a fixed base date, not from the clock, so a
// regenerated dataset is byte-identical for the same seed.

const { newWriterId } = require('./schema.js');

// lehmer, warmed up - same construction as the tests so the draws behave well
const rnd = seed => {
  let s = seed % 2147483647 || 1;
  for (let i = 0; i < 12; i++) s = (s * 16807) % 2147483647;
  return () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
};

const PROFILE = {
  clean: [0, 0, 0, 0, 0, 0, 0],
  light: [0.8, 0.06, 0.08, 0.10, 0.04, 1.5, 0.8],
  medium: [1.8, 0.12, 0.18, 0.20, 0.09, 3.0, 1.8],
  heavy: [3.2, 0.20, 0.30, 0.28, 0.16, 5.0, 3.0],
};

const len = s => { let L = 0; for (let i = 1; i < s.length; i++) L += Math.hypot(s[i][0] - s[i - 1][0], s[i][1] - s[i - 1][1]); return L; };

// resample a stroke to roughly `step`-spaced points along its arc - the pad
// records one point per pointer move, not 16 per stroke
function pen(s, step) {
  const n = Math.max(3, Math.round(len(s) / step) + 1), I = len(s) / (n - 1) || 1;
  const out = [s[0]], src = s.slice();
  let D = 0;
  for (let i = 1; i < src.length && out.length < n; i++) {
    const [ax, ay] = src[i - 1], [bx, by] = src[i], d = Math.hypot(bx - ax, by - ay);
    if (D + d >= I && d > 0) { const t = (I - D) / d, q = [ax + t * (bx - ax), ay + t * (by - ay)]; out.push(q); src.splice(i, 0, q); D = 0; }
    else D += d;
  }
  while (out.length < n) out.push(s[s.length - 1]);
  return out;
}

// distort one template into a synthetic trace
function distort(strokes, profile, seed, quirk) {
  const r = rnd(seed), g = () => (r() + r() + r() + r() - 2) * 1.05;
  const [jit, rot, asp, sc, shear, warp, off] = PROFILE[profile];
  const a = (r() - 0.5) * 2 * rot, cos = Math.cos(a), sin = Math.sin(a);
  const S = 1 + (r() - 0.5) * 2 * sc, A = 1 + (r() - 0.5) * 2 * asp, sh = (r() - 0.5) * 2 * shear;
  const dx = (r() - 0.5) * 20 * (sc > 0 ? 1 : 0), dy = (r() - 0.5) * 20 * (sc > 0 ? 1 : 0);
  const f1 = 0.02 + r() * 0.05, f2 = 0.02 + r() * 0.05, p1 = r() * 6.28, p2 = r() * 6.28;
  let out = strokes.map(s => {
    const ox = g() * off, oy = g() * off;
    return pen(s, 2.4).map(([x, y]) => {
      let px = (x - 54.5) * S * A, py = (y - 54.5) * S / A;
      px += py * sh;
      let X = px * cos - py * sin + 54.5 + dx + ox, Y = px * sin + py * cos + 54.5 + dy + oy;
      X += warp * Math.sin(f1 * Y + p1); Y += warp * Math.sin(f2 * X + p2);
      return [X + g() * jit, Y + g() * jit];
    });
  });
  if (quirk === 'merge' && out.length > 1) { const i = Math.floor(r() * (out.length - 1)); out.splice(i, 2, out[i].concat(out[i + 1])); }
  if (quirk === 'split') { const i = out.findIndex(s => s.length >= 6); if (i >= 0) { const m = Math.floor(out[i].length / 2); out.splice(i, 1, out[i].slice(0, m + 1), out[i].slice(m)); } }
  if (quirk === 'shuffle') for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; }
  return out;
}

/**
 * Build one synthetic record. All inputs control the outcome deterministically:
 * same seed + same options -> byte-identical record (except a caller-supplied
 * createdAt). `createdAt` defaults to a fixed base so nothing depends on the
 * wall clock.
 */
function makeRecord({ STROKES, char, script, writerId, seed, profile = 'medium', quirk = null, device = 'finger', createdAt }) {
  if (!STROKES[char]) throw new Error(`no template for "${char}"`);
  const strokes = distort(STROKES[char], profile, seed, quirk);
  return {
    writerId,
    expected: char,
    script,
    strokes,
    device,
    createdAt: createdAt || '2026-12-01T09:00:00Z',
  };
}

// run an LCG-ish shuffle so character / profile / device selection is seeded too
function shuffle(arr, seed) {
  const r = rnd(seed);
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

/**
 * Generate a whole synthetic writer: `count` records over a seeded slice of the
 * template pool, rotating distortion profiles and devices. Characters that are
 * common to both scripts (the long-vowel mark) are skipped - a record must
 * declare hiragana or katakana, and a bare ー carries no such intent. Returns
 * the writer file object ready for writeWriterFile() / JSON.stringify.
 */
function makeWriter({ STROKES, scriptOf, count = 20, seed = 1, writerId = null, source = 'synthetic', createdAtBase = '2026-12-01T09:00:00Z' }) {
  const id = writerId || newWriterId();
  const r = rnd(seed ^ 0x9e3779b9);
  const pool = Object.keys(STROKES).filter(c => scriptOf(c) === 'hiragana' || scriptOf(c) === 'katakana');
  const chars = shuffle(pool, seed).slice(0, count);
  const profiles = ['light', 'medium', 'heavy'];
  const devices = ['finger', 'stylus', 'mouse'];
  const base = Date.parse(createdAtBase);

  const records = chars.map((c, i) => {
    const profile = profiles[Math.floor(r() * profiles.length)];
    const quirk = r() < 0.25 ? ['merge', 'split', 'shuffle'][Math.floor(r() * 3)] : null;
    const device = devices[i % devices.length];
    return makeRecord({
      STROKES, char: c, script: scriptOf(c), writerId: id,
      seed: (seed * 100003 + i * 7919) >>> 0,
      profile, quirk, device,
      createdAt: new Date(base + i * 60000).toISOString(),
    });
  });

  return { formatVersion: 1, writerId: id, source, records };
}

module.exports = { makeRecord, makeWriter, distort, shuffle, PROFILE };
