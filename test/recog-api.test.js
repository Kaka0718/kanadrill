// system-level regression metrics for the recogniser, measured on SYNTHETIC writing
// only - every sample below comes from the seeded generator copied verbatim from
// recog.test.js, so all accuracy numbers reproduce exactly. timing numbers vary with
// the machine; no real-user measurements exist yet, so these are not user accuracy
// claims. run `npm test` to see the metric report in the output.
const test = require('node:test');
const assert = require('node:assert/strict');
const STROKES = require('../strokes.js');
const { verifyKana, rankKana } = require('../recog.js');

const chars = Object.keys(STROKES);
// a small kana is written with the big shape - same mapping recog.test.js keeps
const BIG = { 'ぁ': 'あ', 'ぃ': 'い', 'ぅ': 'う', 'ぇ': 'え', 'ぉ': 'お', 'っ': 'つ', 'ゃ': 'や', 'ゅ': 'ゆ', 'ょ': 'よ',
  'ァ': 'ア', 'ィ': 'イ', 'ゥ': 'ウ', 'ェ': 'エ', 'ォ': 'オ', 'ッ': 'ツ', 'ャ': 'ヤ', 'ュ': 'ユ', 'ョ': 'ヨ' };
const same = (a, b) => a === b || BIG[a] === b || BIG[b] === a;
const scriptOf = c => (c === 'ー' ? 'common' : (c >= 'ぁ' && c <= 'ゖ') ? 'hiragana' : 'katakana');

// synthetic sloppy writing, copied verbatim from recog.test.js (do not modify
// either copy - both must stay in lockstep to keep their baselines comparable)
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
function hand(strokes, profile, seed, quirk) {
  const r = rnd(seed), g = () => (r() + r() + r() + r() - 2) * 1.05;
  const [jit, rot, asp, sc, shear, warp, off] = PROFILE[profile];
  const a = (r() - 0.5) * 2 * rot, cos = Math.cos(a), sin = Math.sin(a);
  const S1 = 1 + (r() - 0.5) * 2 * sc, A = 1 + (r() - 0.5) * 2 * asp, sh = (r() - 0.5) * 2 * shear;
  const dx = (r() - 0.5) * 20 * (sc > 0 ? 1 : 0), dy = (r() - 0.5) * 20 * (sc > 0 ? 1 : 0);
  const f1 = 0.02 + r() * 0.05, f2 = 0.02 + r() * 0.05, p1 = r() * 6.28, p2 = r() * 6.28;
  let out = strokes.map(s => {
    const ox = g() * off, oy = g() * off;
    return pen(s, 2.4).map(([x, y]) => {
      let px = (x - 54.5) * S1 * A, py = (y - 54.5) * S1 / A;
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

test('clean templates: verifyKana accepts all, rankKana ranks all first', () => {
  let t1 = 0, t3 = 0, vOk = 0;
  for (const c of chars) {
    const r = rankKana(STROKES[c], { topK: 3, script: 'all' });
    if (r.candidates[0].char === c) t1++;
    if (r.candidates.some(x => x.char === c)) t3++;
    if (verifyKana(STROKES[c], c).ok) vOk++;
  }
  console.log(`  METRICS synthetic clean: top1 ${t1}/${chars.length}  top3 ${t3}/${chars.length}  verifyOk ${vOk}/${chars.length}`);
  assert.equal(t1, chars.length);
  assert.equal(t3, chars.length);
  assert.equal(vOk, chars.length);
});

// baselines with the fixed seeds below: light/medium(+shuffle) top3 is 157/157,
// heavy 150/157 and 153/157; overall accept 931/942 (98.8%), heavy >= 96.2%.
// thresholds keep ~2pt cross-platform float margin below the baselines.
test('accuracy metrics on synthetic sloppy writing, six runs of 157 chars', () => {
  const RUNS = [['light', null], ['medium', null], ['heavy', null],
    ['light', 'shuffle'], ['medium', 'shuffle'], ['heavy', 'shuffle']];
  const per = {};
  let acc = 0, n = 0, xleak = 0;
  for (const c of chars) {
    for (let j = 0; j < RUNS.length; j++) {
      const [p, q] = RUNS[j];
      const raw = hand(STROKES[c], p, c.codePointAt(0) * 31 + j * 13 + 1, q);
      const r = rankKana(raw, { topK: 3, script: 'all' });
      const ok = verifyKana(raw, c).ok;
      const key = p + (q ? '+' + q : '');
      per[key] = per[key] || { n: 0, t1: 0, t3: 0, ok: 0 };
      per[key].n++;
      if (r.candidates[0].char === c) per[key].t1++;
      if (r.candidates.some(x => x.char === c)) per[key].t3++;
      if (ok) per[key].ok++;
      acc += ok ? 1 : 0; n++;
      const top = r.candidates[0].char;
      if (!same(top, c) && scriptOf(top) !== 'common' && scriptOf(c) !== 'common' && scriptOf(top) !== scriptOf(c)) xleak++;
    }
  }
  for (const [k, v] of Object.entries(per))
    console.log(`  METRICS synthetic ${k.padEnd(15)} top1 ${(v.t1 / v.n * 100).toFixed(1)}%  top3 ${(v.t3 / v.n * 100).toFixed(1)}%  accept ${(v.ok / v.n * 100).toFixed(1)}% (${v.ok}/${v.n})`);
  console.log(`  METRICS synthetic total accept ${acc}/${n} (${(acc / n * 100).toFixed(1)}%); cross-script top-1 leaks ${xleak}/${n} (${(xleak / n * 100).toFixed(1)}%)`);

  assert.equal(per['light'].t3, chars.length);
  assert.equal(per['medium'].t3, chars.length);
  assert.equal(per['light+shuffle'].t3, chars.length);
  assert.equal(per['medium+shuffle'].t3, chars.length);
  assert.ok(per['heavy'].t3 / chars.length >= 0.94, `heavy top3 ${per['heavy'].t3}/${chars.length}`);
  assert.ok(per['heavy+shuffle'].t3 / chars.length >= 0.94, `heavy+shuffle top3 ${per['heavy+shuffle'].t3}/${chars.length}`);
  assert.ok(acc / n >= 0.98, `total accept ${acc}/${n}`);
  assert.ok(per['heavy'].ok / chars.length >= 0.95, `heavy accept ${per['heavy'].ok}/${chars.length}`);
  assert.ok(per['heavy+shuffle'].ok / chars.length >= 0.95, `heavy+shuffle accept ${per['heavy+shuffle'].ok}/${chars.length}`);
  assert.ok(xleak / n <= 0.04, `cross-script top-1 leak ${xleak}/${n}`);
});

// baselines with the fixed seeds below: mean 3.62ms, P95 5.71ms on node v22.23.4
// (desktop). only the ceiling is asserted - absolute times differ across machines.
test('timing: single-character verifyKana mean and P95 on synthetic ink', () => {
  const times = [];
  for (const c of chars) {
    const t0 = performance.now();
    verifyKana(STROKES[c], c);
    times.push(performance.now() - t0);
  }
  for (const c of chars) {
    const raw = hand(STROKES[c], 'heavy', c.codePointAt(0), 'shuffle');
    const t0 = performance.now();
    verifyKana(raw, c);
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  const mean = times.reduce((s, t) => s + t, 0) / times.length;
  const p50 = times[Math.floor(times.length * 0.5)];
  const p95 = times[Math.ceil(times.length * 0.95) - 1];
  console.log(`  METRICS timing (verifyKana, synthetic, n=${times.length}, node ${process.version}): mean ${mean.toFixed(2)}ms  P50 ${p50.toFixed(2)}ms  P95 ${p95.toFixed(2)}ms  max ${times[times.length - 1].toFixed(2)}ms`);
  assert.ok(p95 < 50, `P95 ${p95.toFixed(2)}ms too slow`);
});

// scale-normalised matching: a two-point horizontal dash is a legitimate ー, while
// tiny traces of other shapes are refused on distance, never accepted
test('very short ink is judged by shape, not by length', () => {
  assert.equal(verifyKana([[[20, 50], [30, 50]]], 'ー').ok, true);
  for (const [raw, e] of [
    [[[[50, 50], [52, 51]]], 'あ'],
    [[[[50, 50], [52, 51], [54, 53]]], 'あ'],
    [[[[50, 50], [52, 51]]], 'ぬ'],
    [[[[50, 50], [52, 51], [54, 53]]], 'ツ'],
  ]) {
    const v = verifyKana(raw, e);
    assert.equal(v.ok, false, JSON.stringify(raw) + ' as ' + e);
    assert.equal(v.reason, 'shape');
  }
});

// script restriction on the check API: with the pool narrowed, an expected kana
// outside the pool is silently absent from the ranking, so the verdict is shape
test('verifyKana with a restricted script pool refuses a foreign expected char', () => {
  const v = verifyKana(STROKES['ア'], 'あ', { script: 'katakana' });
  assert.equal(v.ok, false);
  assert.equal(v.reason, 'shape');
  assert.equal(v.expected, 'あ');
  assert.ok(v.candidates.every(c => c.script !== 'hiragana'));
  // same pool, matching script: still a clean accept
  const k = verifyKana(STROKES['ア'], 'ア', { script: 'katakana' });
  assert.equal(k.ok, true);
  assert.equal(k.d, 0);
});
