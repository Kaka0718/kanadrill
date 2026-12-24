const test = require('node:test');
const assert = require('node:assert');
const UW = require('../words.js');
const { memory } = require('../storage.js');
const { toRomaji } = require('../check.js');
// node has no localStorage: say where the list should live
UW.use(memory());

test('import: comma / tab / space / full-width separators', () => {
  UW.clear();
  const r = UW.parse('かばん,书包\nデパート\t百货商店\nくるま 汽车\nあした，明天');
  assert.strictEqual(r.errors.length, 0);
  assert.deepStrictEqual(r.added.map(w => w.k), ['かばん', 'デパート', 'くるま', 'あした']);
  assert.deepStrictEqual(r.added.map(w => w.m), ['书包', '百货商店', '汽车', '明天']);
  assert.strictEqual(r.added[0].s, 'h');
  assert.strictEqual(r.added[1].s, 'k');
  UW.clear();
});

test('import: rejects kanji and missing separator with line numbers', () => {
  UW.clear();
  const r = UW.parse('犬,dog\nかばん\n# comment\n\nパソコン,电脑');
  // a bare kana line is valid now (textbook lists often have no meaning column)
  assert.deepStrictEqual(r.added.map(w => w.k), ['かばん', 'パソコン']);
  assert.strictEqual(r.errors.length, 1);
  assert.ok(r.errors[0].includes('第 1 行'));
  UW.clear();
});

test('import: duplicates against existing list are skipped', () => {
  UW.clear();
  UW.add([{ k: 'かばん', m: '书包', s: 'h' }]);
  const r = UW.parse('かばん,包\nねこ,猫');
  assert.strictEqual(r.added.length, 1);
  assert.deepStrictEqual(r.dup, ['かばん']);
  UW.clear();
});

test('romaji and difficulty derived for imported words', () => {
  assert.strictEqual(toRomaji('かばん'), 'kaban');
  assert.strictEqual(toRomaji('がっこう'), 'gakkou');
  assert.strictEqual(toRomaji('コーヒー'), 'koohii');
});
