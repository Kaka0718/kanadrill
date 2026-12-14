const test = require('node:test');
const assert = require('node:assert/strict');
const STROKES = require('../strokes.js');
const { verify, prepareInk } = require('../recog.js');

// lehmer, warmed up - same construction as recog.test.js so the draws are stable
const rnd = seed => {
  let s = seed % 2147483647 || 1;
  for (let i = 0; i < 12; i++) s = (s * 16807) % 2147483647;
  return () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
};
// resample every stroke to ~step spacing along its arc, with sub-step jitter - a slow
// hand recording hundreds of points per stroke
function densify(strokes, step, jit, r) {
  return strokes.map(s => {
    let L = 0; for (let i = 1; i < s.length; i++) L += Math.hypot(s[i][0] - s[i - 1][0], s[i][1] - s[i - 1][1]);
    const n = Math.max(3, Math.round(L / step) + 1), I = L / (n - 1), out = [];
    for (let k = 0; k < n; k++) {
      const t = k * I; let acc = 0, p = s[0];
      for (let i = 1; i < s.length; i++) {
        const d = Math.hypot(s[i][0] - s[i - 1][0], s[i][1] - s[i - 1][1]);
        if (acc + d >= t && d > 0) { const u = (t - acc) / d; p = [s[i - 1][0] + u * (s[i][0] - s[i - 1][0]), s[i - 1][1] + u * (s[i][1] - s[i - 1][1])]; break; }
        acc += d; p = s[i];
      }
      out.push([p[0] + (r() - 0.5) * jit, p[1] + (r() - 0.5) * jit]);
    }
    return out;
  });
}

test('empty and invalid input is rejected as empty', () => {
  const bad = [[], [null], [[]], [[[]]], [[null]], [10, 10], null, undefined, 'あ', 42, {}];
  for (const raw of bad) {
    assert.equal(prepareInk(raw), null, JSON.stringify(raw));
    assert.equal(verify(raw, 'あ').ok, false, JSON.stringify(raw));
    assert.equal(verify(raw, 'あ').reason, 'empty', JSON.stringify(raw));
  }
});

test('a single-point trace is rejected; a stray single point in real ink is kept', () => {
  assert.equal(prepareInk([[[10, 10]]]), null);
  assert.equal(verify([[[10, 10]]], 'あ').reason, 'empty');
  // one stray single-point stroke next to a real stroke is still featurised, as before
  const pre = prepareInk([[[50, 50]], STROKES['つ'][0]]);
  assert.ok(pre);
  assert.ok(Array.isArray(pre.features.coarse));
});

test('abnormal coordinates never pass as ink', () => {
  const bad = [
    [[[NaN, 50], [60, 70]]],
    [[[50, NaN], [60, 70]]],
    [[[50, Infinity], [60, 70]]],
    [[[-Infinity, 50], [60, 70]]],
    [[['31', '33'], ['33', '34']]],
    [[[true, false]]],
    [[[50]]],
    [[[31, 33], [33, 34], [NaN, 40]]],   // one bad point poisons the whole ink
  ];
  for (const raw of bad) {
    assert.equal(prepareInk(raw), null, JSON.stringify(raw));
    assert.equal(verify(raw, 'あ').ok, false, JSON.stringify(raw));
    assert.equal(verify(raw, 'あ').reason, 'empty', JSON.stringify(raw));
  }
  // no partial cleaning: a bad point in one stroke refuses the whole trace
  const mixed = [STROKES['あ'][0], [[NaN, 50], [60, 70]]];
  assert.equal(prepareInk(mixed), null);
  assert.equal(verify(mixed, 'あ').ok, false);
  // the string-coordinate hole is closed: the clean template with stringified
  // coordinates used to be featurised as normal ink, now it is refused
  const strA = STROKES['あ'].map(s => s.map(p => [String(p[0]), String(p[1])]));
  assert.equal(verify(strA, 'あ').ok, false);
});

test('normal multi-stroke ink returns the full preparation', () => {
  const pre = prepareInk(STROKES['あ']);
  assert.ok(pre);
  assert.equal(pre.strokes.length, 3);
  assert.ok(Number.isFinite(pre.inkSize) && pre.inkSize > 0);
  assert.ok(Number.isFinite(pre.turning) && pre.turning > 0);
  assert.equal(pre.features.coarse.length, 27);   // every pre-warp frame produced a map
  for (const f of pre.features.coarse) assert.equal(f.length, 10 * 10 * 4);
  assert.equal(pre.features.fine.length, 27);
  for (const f of pre.features.fine) assert.equal(f.length, 16 * 16 * 4);
  // an empty options object is the same as no options
  assert.deepEqual(prepareInk(STROKES['あ'], {}), prepareInk(STROKES['あ']));
});

test('ink with hundreds of points per stroke still verifies', () => {
  const r = rnd(7);
  for (const c of ['あ', 'き', 'ツ', 'ぱ', 'ー', 'ぬ']) {
    const ink = densify(STROKES[c], 0.5, 0.7, r);
    assert.ok(prepareInk(ink), c);
    assert.equal(verify(ink, c).ok, true, c);
  }
});

test('preparation is deterministic and smoothing does its work', () => {
  const r = rnd(11);
  const shaky = densify(STROKES['き'], 1.2, 2.5, r);
  const pre1 = prepareInk(shaky), pre2 = prepareInk(shaky);
  assert.deepEqual(pre1, pre2);   // same ink in, same preparation out
  // smoothing actually moved points on a tremoring trace, stroke and index aligned
  let moved = 0;
  pre1.strokes.forEach((s, i) => s.forEach(([x, y], j) => {
    moved = Math.max(moved, Math.hypot(x - shaky[i][j][0], y - shaky[i][j][1]));
  }));
  assert.ok(moved > 0.3, 'smooth did nothing on a tremoring trace');
});

// the smoothing inside verify must not flip verdicts: preparing a clean template and
// verifying the prepared ink again (a second smoothing pass) stays accepted
test('re-feeding prepared strokes keeps every clean template accepted', () => {
  const miss = [];
  for (const c of Object.keys(STROKES)) {
    const pre = prepareInk(STROKES[c]);
    if (!verify(pre.strokes, c).ok) miss.push(c);
  }
  assert.deepEqual(miss, []);
});
