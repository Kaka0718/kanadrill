const test = require('node:test');
const assert = require('node:assert/strict');
const STROKES = require('../strokes.js');
const { rankKana } = require('../recog.js');

const chars = Object.keys(STROKES);

test('every template char yields candidates', () => {
  const empty = [];
  for (const c of chars) {
    const r = rankKana(STROKES[c], { topK: 1, script: 'all' });
    assert.equal(r.ok, true, c);
    assert.equal(r.candidates.length, 1, c);
    assert.equal(r.reason, null, c);
    assert.equal(typeof r.recognized, 'string', c);
    empty.push(r.recognized === c);
  }
  // informational: strict top-1 rate on clean templates (the contract is top-3)
  console.log(`  clean top-1 rate: ${empty.filter(Boolean).length}/${chars.length}`);
});

test('the true char of every clean template appears in the top 3', () => {
  const miss = [];
  for (const c of chars) {
    const r = rankKana(STROKES[c], { topK: 3, script: 'all' });
    if (!r.candidates.some(x => x.char === c)) miss.push(c);
  }
  assert.deepEqual(miss, []);
});

test('repeated recognition of the same ink is identical', () => {
  const a = rankKana(STROKES['ぬ'], { topK: 5, script: 'all' });
  const b = rankKana(STROKES['ぬ'], { topK: 5, script: 'all' });
  assert.deepEqual(a, b);
});

test('topK controls output length only', () => {
  assert.equal(rankKana(STROKES['あ'], { topK: 1, script: 'all' }).candidates.length, 1);
  assert.equal(rankKana(STROKES['あ'], { topK: 3, script: 'all' }).candidates.length, 3);
  assert.equal(rankKana(STROKES['あ'], { topK: 5, script: 'all' }).candidates.length, 5);
  // asking for more than the pool holds returns the whole pool, nothing invented
  assert.equal(rankKana(STROKES['あ'], { topK: 500, script: 'all' }).candidates.length, chars.length);
});

test('script=hiragana keeps hiragana plus the mark, never katakana', () => {
  const r = rankKana(STROKES['あ'], { topK: 76, script: 'hiragana' });
  assert.equal(r.candidates.length, 76);   // 75 hiragana + the long-vowel mark
  assert.ok(r.candidates.every(c => c.script === 'hiragana' || c.script === 'common'));
  assert.ok(!r.candidates.some(c => c.script === 'katakana'));
  assert.ok(r.candidates.some(c => c.char === 'ー'));
});

test('script=katakana keeps katakana plus the mark, never hiragana', () => {
  const r = rankKana(STROKES['ア'], { topK: 82, script: 'katakana' });
  assert.equal(r.candidates.length, 82);   // 81 katakana + the long-vowel mark
  assert.ok(r.candidates.every(c => c.script === 'katakana' || c.script === 'common'));
  assert.ok(!r.candidates.some(c => c.script === 'hiragana'));
  assert.ok(r.candidates.some(c => c.char === 'ー'));
});

test('script=all spans both scripts', () => {
  const r = rankKana(STROKES['あ'], { topK: 500, script: 'all' });
  assert.ok(r.candidates.some(c => c.script === 'hiragana'));
  assert.ok(r.candidates.some(c => c.script === 'katakana'));
  assert.ok(r.candidates.some(c => c.script === 'common'));
});

test('small kana and their big counterparts stay separate candidates', () => {
  const r = rankKana(STROKES['つ'], { topK: chars.length, script: 'all' });
  const both = r.candidates.filter(c => c.char === 'つ' || c.char === 'っ');
  assert.equal(both.length, 2);
  assert.notEqual(both[0].distance, both[1].distance);
  const r2 = rankKana(STROKES['ッ'], { topK: chars.length, script: 'all' });
  assert.ok(r2.candidates.some(c => c.char === 'ッ') && r2.candidates.some(c => c.char === 'ツ'));
});

test('empty and invalid input does not crash', () => {
  for (const raw of [[], null, undefined, [[[NaN, 1]]], [[[50, Infinity]]], 'x', 42]) {
    const r = rankKana(raw, { topK: 5, script: 'all' });
    assert.equal(r.ok, false, JSON.stringify(raw));
    assert.equal(r.reason, 'empty', JSON.stringify(raw));
    assert.deepEqual(r.candidates, [], JSON.stringify(raw));
    assert.equal(r.margin, null, JSON.stringify(raw));
    assert.equal(r.recognized, null, JSON.stringify(raw));
  }
});

test('unknown script and bad topK throw a RangeError', () => {
  assert.throws(() => rankKana(STROKES['あ'], { script: 'kanji' }), RangeError);
  assert.throws(() => rankKana(STROKES['あ'], { script: '' }), RangeError);
  assert.throws(() => rankKana(STROKES['あ'], { topK: 0 }), RangeError);
  assert.throws(() => rankKana(STROKES['あ'], { topK: 1.5 }), RangeError);
  assert.throws(() => rankKana(STROKES['あ'], { topK: -3 }), RangeError);
});

test('candidates expose only public fields with real sorted distances', () => {
  const r = rankKana(STROKES['あ'], { topK: 5, script: 'all' });
  for (const c of r.candidates) {
    assert.deepEqual(Object.keys(c).sort(), ['char', 'distance', 'script', 'shapeGroup']);
    assert.equal(typeof c.distance, 'number');
    assert.ok(Number.isFinite(c.distance));
    assert.equal(typeof c.shapeGroup, 'string');
    assert.ok(['hiragana', 'katakana', 'common'].includes(c.script));
  }
  for (let i = 1; i < r.candidates.length; i++)
    assert.ok(r.candidates[i - 1].distance <= r.candidates[i].distance);
  // a clean template matches itself exactly - the raw distance is kept, no confidence
  assert.equal(r.candidates[0].distance, 0);
});

test('margin is the runner-up gap, null when fewer than two candidates', () => {
  const r5 = rankKana(STROKES['あ'], { topK: 5, script: 'all' });
  assert.equal(r5.recognized, r5.candidates[0].char);
  assert.equal(r5.margin, r5.candidates[1].distance - r5.candidates[0].distance);
  const r1 = rankKana(STROKES['あ'], { topK: 1, script: 'all' });
  assert.equal(r1.candidates.length, 1);
  assert.equal(r1.margin, null);
});

test('every template char carries an explicit script and shape group', () => {
  for (const c of chars) {
    const top = rankKana(STROKES[c], { topK: 1, script: 'all' }).candidates[0];
    assert.ok(['hiragana', 'katakana', 'common'].includes(top.script), c + ' -> ' + top.script);
    assert.equal(typeof top.shapeGroup, 'string', c);
    // small kana report their big counterpart as shape group
    const r = rankKana(STROKES[c], { topK: chars.length, script: 'all' });
    const self = r.candidates.find(x => x.char === c);
    const small = { 'っ': 'つ', 'ゃ': 'や', 'ッ': 'ツ', 'ョ': 'ヨ' }[c];
    if (small) assert.equal(self.shapeGroup, small, c);
  }
});
