// textbook-shaped imports: 新标日-style "1 中国（ちゅうごく）①［名］" lists
const test = require('node:test');
const assert = require('node:assert/strict');
const UW = require('../words.js');
const { memory } = require('../storage.js');
const STROKES = require('../strokes.js');
const { verify } = require('../recog.js');
const LESSONS = require('../lessons.js');

// node has no localStorage: say where the list lives (an explicit in-memory storage)
UW.use(memory());

const WRITABLE = new Set(Object.keys(STROKES));
const lesson1 = LESSONS[0].text;

test('textbook row: kanji, kana, pitch and part of speech are split apart', () => {
  UW.clear();
  const r = UW.parse(lesson1, WRITABLE);
  assert.deepEqual(r.errors, []);
  assert.equal(r.added.length, 23);
  const cn = r.added.find(w => w.km === '中国');
  assert.equal(cn.k, 'ちゅうごく');
  assert.equal(cn.pt, '①');
  assert.equal(cn.cat, '名');
  assert.equal(cn.s, 'h');
  // katakana entry without a kanji headword
  const us = r.added.find(w => w.k === 'アメリカ');
  assert.equal(us.km, undefined);
  assert.equal(us.cat, '专');
  // kanji + katakana inside the ruby
  assert.equal(r.added.find(w => w.km === 'アメリカ人').k, 'アメリカじん');
  assert.equal(r.added.find(w => w.km === 'あの人').k, 'あのひと');
  UW.clear();
});

test('textbook row with a meaning in the next column still works', () => {
  UW.clear();
  const r = UW.parse('1\t中国（ちゅうごく）①［名］\t中国\n2\t学生（がくせい）⓪［名］\t学生、学生\n', WRITABLE);
  assert.deepEqual(r.errors, []);
  assert.equal(r.added[0].m, '中国');
  assert.equal(r.added[1].m, '学生、学生');
  UW.clear();
});

test('every kana in the sample lesson is writable and recognised', () => {
  const kana = [...new Set([...lesson1.replace(/[\u3400-\u9fff\w\s（）［］①②③④⓪\t.,]/g, '')])]
    .filter(c => c >= '\u3040' && c <= '\u30ff');
  const missing = kana.filter(c => !WRITABLE.has(c));
  assert.deepEqual(missing, [], 'kana without a stroke template');
  const refused = kana.filter(c => !verify(STROKES[c], c).ok);
  assert.deepEqual(refused, [], 'kana the recogniser rejects when written from its own template');
  console.log(`  ${kana.length} distinct kana from lesson 1 all writable and recognised`);
});

test('kana outside the recogniser are imported but flagged', () => {
  UW.clear();
  // ゔ and the small hiragana vowels have no stroke template; the word still imports
  const r = UW.parse('ゔぁいおりん,小提琴\nかばん,书包', WRITABLE);
  assert.equal(r.added.length, 2);
  assert.ok(r.added[0].nw.includes('ゔ'));
  assert.ok(r.notes.length >= 1);
  assert.equal(r.added[1].nw, undefined);
  UW.clear();
});

test('export round-trips through parse without losing kanji or pitch', () => {
  UW.clear();
  UW.add(UW.parse(lesson1, WRITABLE).added);
  const again = UW.parse(UW.exportText(), WRITABLE);
  assert.deepEqual(again.errors, []);
  assert.equal(again.dup.length, 23);
  UW.clear();
});

test('line numbers survive when a list has junk rows', () => {
  UW.clear();
  const r = UW.parse('かいもの,购物\n没什么\n\n1 学校（がっこう）①［名］', WRITABLE);
  assert.equal(r.added.length, 2);
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0], /第 2 行/);
  UW.clear();
});
