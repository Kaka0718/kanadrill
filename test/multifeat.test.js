// multifeat.js: the two-stage multi-feature scorer behind the hybrid dictation
// check. The stage-2 refinement (structure channels + the fine-map dakuten
// signal) can only ever INCREASE a distance, so candidates outside the
// refinement head can never overtake refined ones. These tests pin the public
// shape parity with verifyKana/rankKana, that monotonicity invariant, the
// dakuten discrimination the legacy ranking lacks, and full-window equivalence
// with the single-stage reference ranking.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const repo = p => path.join(__dirname, '..', p);

const M = require(repo('multifeat.js'));
const R = require(repo('recog.js'));
const STROKES = require(repo('strokes.js'));
const ink = c => JSON.parse(JSON.stringify(STROKES[c]));

test('verifyKanaMulti returns exactly the verifyKana shape', () => {
  const v = M.verifyKanaMulti(ink('が'), 'が');
  assert.deepEqual(Object.keys(v), Object.keys(R.verifyKana(ink('が'), 'が')));
  assert.equal(v.ok, true);
  assert.equal(v.expected, 'が');
  assert.equal(v.recognized, 'が');
  assert.equal(v.candidates.length, 5);
  v.candidates.forEach(c => {
    assert.equal(typeof c.char, 'string');
    assert.equal(typeof c.distance, 'number');
    assert.ok(Number.isFinite(c.distance));
  });
});

test('rankKanaMulti returns exactly the rankKana shape', () => {
  const a = M.rankKanaMulti(ink('き'), { topK: 5 });
  const b = R.rankKana(ink('き'), { topK: 5 });
  assert.deepEqual(Object.keys(a), Object.keys(b));
  assert.equal(a.ok, true);
  assert.equal(a.candidates.length, 5);
});

test('stage-2 refinement never decreases a head candidate distance', () => {
  const prepared = R.prepareInk(ink('ば'));
  const pool = R.internals.getCandidatePool('all');
  const coarse = pool.map(c => R.internals.scoreCandidate(prepared, c).distance);
  const head = pool.map((c, i) => ({ c, d: coarse[i] }))
    .sort((x, y) => x.d - y.d).slice(0, 40);
  const ranked = M.rankPreparedMulti(prepared, {});
  const byChar = new Map(ranked.map(s => [s.char, s.distance]));
  for (const { c, d } of head)
    assert.ok(byChar.get(c) >= d - 1e-12, `refined distance for ${c} must be >= its coarse distance`);
});

test('multi ranking separates dakuten/handakuten twins the legacy ranking collides on', () => {
  // the legacy rankKana never consults the fine map, so voiced and unvoiced
  // twins nearly tie there; the multi scorer must put the true char first
  for (const c of ['が', 'ば', 'ぱ', 'ガ', 'パ']) {
    const m = M.rankKanaMulti(ink(c), { topK: 3 });
    assert.equal(m.candidates[0].char, c, `multi top-1 for a ${c} ink should be ${c}, got ${m.candidates[0].char}`);
  }
});

test('a full-window stage 2 reproduces the single-stage ranking exactly', () => {
  for (const c of ['が', 'き', 'ょ', 'ー']) {
    const prepared = R.prepareInk(ink(c));
    const two = M.rankPreparedMulti(prepared, {});
    const one = M.rankPreparedMulti(prepared, { stage2Top: 999 });
    assert.deepEqual(two.map(s => s.char), one.map(s => s.char));
    assert.deepEqual(two.map(s => s.distance), one.map(s => s.distance));
  }
});

test('verifyKanaMulti still refuses a scribble and an empty box', () => {
  const v = M.verifyKanaMulti([[[10, 90], [40, 20], [70, 85], [95, 15], [30, 50]]], 'あ');
  assert.equal(v.ok, false);
  const e = M.verifyKanaMulti([], 'あ');
  assert.equal(e.ok, false);
  assert.equal(e.reason, 'empty');
});
