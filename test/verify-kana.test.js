const test = require('node:test');
const assert = require('node:assert/strict');
const STROKES = require('../strokes.js');
const { verify, verifyKana, verifyPrepared, prepareInk, rankKana, VOICE } = require('../recog.js');

const chars = Object.keys(STROKES);
// a small kana is written with the big shape - same mapping recog.test.js keeps
const BIG = { 'ぁ': 'あ', 'ぃ': 'い', 'ぅ': 'う', 'ぇ': 'え', 'ぉ': 'お', 'っ': 'つ', 'ゃ': 'や', 'ゅ': 'ゆ', 'ょ': 'よ',
  'ァ': 'ア', 'ィ': 'イ', 'ゥ': 'ウ', 'ェ': 'エ', 'ォ': 'オ', 'ッ': 'ツ', 'ャ': 'ヤ', 'ュ': 'ユ', 'ョ': 'ヨ' };
const same = (a, b) => a === b || BIG[a] === b || BIG[b] === a;

// synthetic sloppy writing, copied from recog.test.js so the seeds reproduce the
// same distortions: affine wobble, elastic warp, jitter, stroke merge/split/shuffle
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

const verdictOf = v => [v.ok, v.reason ?? null, v.d ?? null, v.looksLike ?? null];

test('verifyKana returns the full public structure on success', () => {
  const v = verifyKana(STROKES['あ'], 'あ');
  assert.deepEqual(Object.keys(v).sort(),
    ['candidates', 'd', 'expected', 'looksLike', 'margin', 'ok', 'reason', 'recognized']);
  assert.equal(v.ok, true);
  assert.equal(v.reason, null);
  assert.equal(v.expected, 'あ');
  assert.equal(v.recognized, 'あ');
  assert.equal(v.d, 0);
  assert.equal(v.looksLike, null);
  assert.equal(v.margin, v.candidates[1].distance - v.candidates[0].distance);
  assert.equal(v.candidates.length, 5);
  for (const c of v.candidates)
    assert.deepEqual(Object.keys(c).sort(), ['char', 'distance', 'script', 'shapeGroup']);
});

test('verify and verifyKana agree on every clean template', () => {
  let bad = 0;
  for (const c of chars) {
    const a = verdictOf(verify(STROKES[c], c)), b = verdictOf(verifyKana(STROKES[c], c));
    if (a.some((x, i) => x !== b[i])) bad++;
  }
  assert.equal(bad, 0);
});

test('verify and verifyKana agree on sloppy writing and scribbles', () => {
  const checks = [];
  for (const c of chars) {
    checks.push([hand(STROKES[c], 'medium', c.codePointAt(0) % 1000 + 5, null), c]);
    checks.push([hand(STROKES[c], 'heavy', c.codePointAt(0) % 1000 + 77, 'merge'), c]);
  }
  checks.push([[], 'あ'], [[[10, 10]]], [[[20, 30], [80, 40], [20, 60], [80, 70]]]);
  for (const [raw, c] of checks) {
    const a = verdictOf(verify(raw, c)), b = verdictOf(verifyKana(raw, c));
    assert.deepEqual(a, b, c);
  }
});

test('verifyPrepared gives the same verdict as verify on the same ink', () => {
  for (const c of chars) {
    const a = verdictOf(verify(STROKES[c], c));
    const b = verdictOf(verifyPrepared(prepareInk(STROKES[c]), c));
    assert.deepEqual(a, b, c);
  }
});

// expected located in the FULL ranking even when it ranks below the reported top-K:
// d must equal that candidate's true distance, whatever the verdict turns out to be
test('expected outside the top-5 is still found and judged', () => {
  const RUNS = [['medium', null], ['heavy', null], ['heavy', 'merge'], ['heavy', 'split'], ['heavy', 'shuffle']];
  let found = 0, accepted = 0, refused = 0, bad = 0;
  for (const c of chars) {
    for (let j = 0; j < RUNS.length; j++) {
      const [p, q] = RUNS[j];
      const raw = hand(STROKES[c], p, c.codePointAt(0) * 31 + j * 7 + 1, q);
      const ranked = rankKana(raw, { topK: chars.length, script: 'all' }).candidates;
      const pos = ranked.findIndex(x => same(x.char, c));
      if (pos <= 5) continue;
      found++;
      const v = verifyKana(raw, c);
      if (v.d !== ranked[pos].distance) bad++;
      if (v.ok) { accepted++; assert.equal(v.reason, null, c); }
      else { refused++; assert.ok(['shape', 'voice'].includes(v.reason), c); }
    }
  }
  assert.ok(found > 0, 'search produced no beyond-top-5 samples');
  assert.equal(bad, 0);
  console.log(`  beyond-top-5 samples: ${found} (accepted ${accepted}, refused ${refused}); d always the expected candidate's true distance`);
});

test('topK trims candidates but never changes the verdict', () => {
  const raw = hand(STROKES['め'], 'medium', 42, null);
  const base = verifyKana(raw, 'ぬ', { topK: 30 });
  for (const tk of [1, 3, 5]) {
    const v = verifyKana(raw, 'ぬ', { topK: tk });
    assert.equal(v.candidates.length, tk);
    assert.deepEqual(verdictOf(v), verdictOf(base));
    assert.equal(v.expected, 'ぬ');
    assert.equal(v.recognized, base.recognized);
  }
  const one = verifyKana(raw, 'ぬ', { topK: 1 });
  assert.equal(one.margin, null);
});

test('the voice refusal keeps its full structure', () => {
  const v = verifyKana(STROKES['は'], 'ぱ');
  assert.equal(v.ok, false);
  assert.equal(v.reason, 'voice');
  assert.equal(v.looksLike, 'は');
  assert.equal(v.expected, 'ぱ');
  assert.equal(v.recognized, 'は');
  assert.ok(Number.isFinite(v.d) && v.d > 0);
  assert.ok(v.candidates.some(c => c.char === 'ぱ'));
  // the shape refusal names the rival and reports the expected shape's distance
  const s = verifyKana(STROKES['め'], 'ぬ');
  assert.equal(s.ok, false);
  assert.equal(s.reason, 'shape');
  assert.equal(s.looksLike, 'め');
  assert.ok(Number.isFinite(s.d));
});

test('empty and invalid input returns the structured empty result', () => {
  for (const raw of [[], null, [[[NaN, 1]]], 'x']) {
    const v = verifyKana(raw, 'あ');
    assert.deepEqual(Object.keys(v).sort(),
      ['candidates', 'd', 'expected', 'looksLike', 'margin', 'ok', 'reason', 'recognized']);
    assert.equal(v.ok, false);
    assert.equal(v.reason, 'empty');
    assert.deepEqual(v.candidates, []);
    assert.equal(v.margin, null);
    assert.equal(v.d, null);
    assert.equal(v.looksLike, null);
    assert.equal(v.recognized, null);
    assert.equal(v.expected, 'あ');
  }
});

test('bad options throw, the same way rankKana does', () => {
  assert.throws(() => verifyKana(STROKES['あ'], 'あ', { topK: 0 }), RangeError);
  assert.throws(() => verifyKana(STROKES['あ'], 'あ', { topK: 2.5 }), RangeError);
  assert.throws(() => verifyKana(STROKES['あ'], 'あ', { script: 'kanji' }), RangeError);
});

test('app.js destructure style and the export surface keep working', () => {
  const api = require('../recog.js');
  for (const k of ['verify', 'verifyKana', 'verifyPrepared', 'prepareInk', 'rankKana', 'VOICE'])
    assert.ok(api[k], k);
  const { verify: verifyAlias } = api;   // exactly how app.js consumes the module
  assert.equal(typeof verifyAlias, 'function');
  assert.equal(verifyAlias(STROKES['つ'], 'っ').ok, true);   // BIG compatibility intact
  assert.equal(verifyAlias(STROKES['は'], 'ぱ').reason, 'voice');
  assert.equal(typeof VOICE['か'][0], 'string');   // VOICE export untouched
});
