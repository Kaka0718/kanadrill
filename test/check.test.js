const test = require('node:test');
const assert = require('node:assert/strict');
const { KANA, TABLES, LOOKUP, tokenize, toRomaji, checkAnswer, firstMismatch, difficulty, kanaOutcomes } = require('../check.js');
const DATA = require('../data.js');

test('tokenize keeps the kana each slot came from', () => {
  assert.deepEqual(tokenize('きょうと').map(s => s.t), ['きょ', 'う', 'と']);
  assert.deepEqual(tokenize('しんぶん').map(s => s.t), ['し', 'ん', 'ぶ', 'ん']);
  assert.deepEqual(tokenize('サッカー').map(s => s.t), ['サ', undefined, 'カ', undefined]);
});

test('firstMismatch points at the kana the input got wrong', () => {
  assert.equal(firstMismatch('ねこ', 'neko'), -1);
  assert.equal(firstMismatch('ねこ', 'neka'), 1);
  assert.equal(firstMismatch('ねこ', 'meko'), 0);
  assert.equal(firstMismatch('きょうと', 'kyoto'), 1);
  assert.equal(firstMismatch('しんぶん', 'shinbu'), 3);
  assert.equal(firstMismatch('ねこ', 'nekoo'), 1);
  assert.equal(firstMismatch('ねこ', ''), 0);
});

test('toRomaji: plain, dakuten, yoon, long vowels', () => {
  assert.equal(toRomaji('あさ'), 'asa');
  assert.equal(toRomaji('たまご'), 'tamago');
  assert.equal(toRomaji('きょう'), 'kyou');
  assert.equal(toRomaji('おおさか'), 'oosaka');
  assert.equal(toRomaji('とうきょう'), 'toukyou');
  assert.equal(toRomaji('ぎゅうにゅう'), 'gyuunyuu');
  assert.equal(toRomaji('ちょうちょ'), 'choucho');
  assert.equal(toRomaji('せんせい'), 'sensei');
});

test('toRomaji: sokuon doubles the next consonant, tch before ch', () => {
  assert.equal(toRomaji('きって'), 'kitte');
  assert.equal(toRomaji('ざっし'), 'zasshi');
  assert.equal(toRomaji('まっちゃ'), 'matcha');
  assert.equal(toRomaji('サッカー'), 'sakkaa');
});

test('toRomaji: katakana long mark repeats the vowel', () => {
  assert.equal(toRomaji('コーヒー'), 'koohii');
  assert.equal(toRomaji('インターネット'), 'intaanetto');
  assert.equal(toRomaji('キュー'), 'kyuu');
});

test('toRomaji: n gets an apostrophe before a vowel or y', () => {
  assert.equal(toRomaji('ぜんいん'), "zen'in");
  assert.equal(toRomaji('きんようび'), "kin'youbi");
  assert.equal(toRomaji('しんぶん'), 'shinbun');
  assert.equal(toRomaji('ほん'), 'hon');
});

test('toRomaji: loanword kana', () => {
  assert.equal(toRomaji('ファミリー'), 'famirii');
  assert.equal(toRomaji('パーティー'), 'paatii');
  assert.equal(toRomaji('ヴァイオリン'), 'vaiorin');
  assert.equal(toRomaji('ディズニー'), 'dizunii');
  assert.equal(toRomaji('ウェブ'), 'webu');
});

test('toRomaji: fixed phrases with particle は', () => {
  assert.equal(toRomaji('こんにちは'), 'konnichiwa');
  assert.equal(toRomaji('こんばんは'), 'konbanwa');
  assert.ok(checkAnswer('こんにちは', 'konnichiwa'));
  assert.ok(checkAnswer('こんにちは', 'konnichiha'));
});

test('tokenize flags unknown characters', () => {
  assert.ok(tokenize('漢字').every(s => s.unk));
  assert.ok(tokenize('あゃ').some(s => s.unk));
  assert.ok(tokenize('きゃ').every(s => s.e));
  assert.equal(toRomaji('日'), '?');
});

test('tokenize says where in the word each slot sits', () => {
  // [t, from, len] per token; a yoon slot covers both of its characters
  const spans = w => tokenize(w).map(s => [s.t, s.from, s.len]);
  assert.deepEqual(spans('きゃく'), [['きゃ', 0, 2], ['く', 2, 1]]);
  assert.deepEqual(spans('サッカー'), [['サ', 0, 1], [undefined, 1, 1], ['カ', 2, 1], [undefined, 3, 1]]);
  assert.deepEqual(spans('しんぶん'), [['し', 0, 1], ['ん', 1, 1], ['ぶ', 2, 1], ['ん', 3, 1]]);
  // an unknown character is a token of its own
  assert.deepEqual(spans('あゃ'), [['あ', 0, 1], [undefined, 1, 1]]);
  assert.deepEqual(spans(''), []);
});

test('token ranges cover every word end to end', () => {
  const words = DATA.words.map(w => w.k).concat(KANA.map(e => e.k), KANA.map(e => e.h).filter(Boolean));
  for (const w of words) {
    let end = 0;
    for (const s of tokenize(w)) {
      assert.equal(s.from, end, w);
      if (s.t) assert.equal(w.slice(s.from, s.from + s.len), s.t, w);
      end += s.len;
    }
    assert.equal(end, w.length, w);
  }
});

/* ---------- kanaOutcomes: what one answered item says about its kana ---------- */

test('kanaOutcomes: a wrong handwritten word is wrong only where a box failed', () => {
  const hand = (boxes, rescued) => ({ src: 'hand', boxes, rescued });
  const K = (kana, ok) => ({ kana, ok });
  // by place, not by value: only the second こ
  assert.deepEqual(kanaOutcomes('ここ', false, hand([true, false], [])), [K('こ', true), K('こ', false)]);
  assert.deepEqual(kanaOutcomes('ここ', false, hand([false, true], [])), [K('こ', false), K('こ', true)]);
  // a syllable over two boxes is wrong once, whichever of them failed
  assert.deepEqual(kanaOutcomes('きゃく', false, hand([true, false, true], [])), [K('きゃ', false), K('く', true)]);
  assert.deepEqual(kanaOutcomes('きゃく', false, hand([false, false, true], [])), [K('きゃ', false), K('く', true)]);
  assert.deepEqual(kanaOutcomes('きゃく', false, hand([false, true, true], [])), [K('きゃ', false), K('く', true)]);
  // a rescued box is not wrong
  assert.deepEqual(kanaOutcomes('さかな', false, hand([true, false, true], [1])), [K('さ', true), K('か', true), K('な', true)]);
  // rescued next to unrescued: only the unrescued one counts
  assert.deepEqual(kanaOutcomes('さかな', false, hand([false, false, true], [0])), [K('さ', true), K('か', false), K('な', true)]);
  // っ and ー are no kana of their own: their boxes belong to nobody
  assert.deepEqual(kanaOutcomes('サッカー', false, hand([true, false, true, false], [])), [K('サ', true), K('カ', true)]);
  // an unknown character has no slot either
  assert.deepEqual(kanaOutcomes('あゃ', false, hand([true, false], [])), [K('あ', true)]);
});

test('kanaOutcomes: a typed answer is wrong at the slot it failed at, nowhere else', () => {
  const type = miss => ({ src: 'type', miss });
  const K = (kana, ok) => ({ kana, ok });
  assert.deepEqual(kanaOutcomes('ここ', false, type(firstMismatch('ここ', 'koka'))), [K('こ', true), K('こ', false)]);
  assert.deepEqual(kanaOutcomes('さかな', false, type(firstMismatch('さかな', 'sagana'))), [K('さ', true), K('か', false), K('な', true)]);
  // a miss on a sokuon or chouon names no kana
  assert.deepEqual(kanaOutcomes('きって', false, type(1)), [K('き', true), K('て', true)]);
  // a miss out of range names none either
  assert.deepEqual(kanaOutcomes('ねこ', false, type(99)), [K('ね', true), K('こ', true)]);
});

test('kanaOutcomes: without per-kana evidence the answer is null - nothing is guessed', () => {
  for (const src of ['paper', 'mcq', 'giveup']) {
    assert.equal(kanaOutcomes('さかな', false, { src }), null);
    assert.equal(kanaOutcomes('さかな', true, { src }), null);
  }
  assert.equal(kanaOutcomes('さかな', false, undefined), null);
  assert.equal(kanaOutcomes('さかな', true, null), null);
  // the pad was overruled and the word declared wrong: nothing says which kana
  assert.equal(kanaOutcomes('さかな', false, { src: 'hand' }), null);
});

test('kanaOutcomes: a correct word is right in every kana, whatever the pad first said', () => {
  const K = (kana, ok) => ({ kana, ok });
  const all = ks => ks.map(k => K(k, true));
  assert.deepEqual(kanaOutcomes('ここ', true, { src: 'hand', boxes: [true, false], rescued: [1] }), all(['こ', 'こ']));
  assert.deepEqual(kanaOutcomes('さかな', true, { src: 'hand' }), all(['さ', 'か', 'な']));
  assert.deepEqual(kanaOutcomes('ここ', true, { src: 'type', miss: -1 }), all(['こ', 'こ']));
  assert.deepEqual(kanaOutcomes('きゃくサッカー', true, { src: 'type', miss: -1 }), all(['きゃ', 'く', 'サ', 'カ']));
});

test('checkAnswer accepts hepburn variants', () => {
  assert.ok(checkAnswer('ふじさん', 'fujisan'));
  assert.ok(checkAnswer('ふじさん', 'huzisan'));
  assert.ok(checkAnswer('しんぶん', 'shimbun'));
  assert.ok(checkAnswer('しんぶん', 'shinbun'));
  assert.ok(checkAnswer('がっこう', 'gakkō'));
  assert.ok(checkAnswer('がっこう', 'Gakkou'));
  assert.ok(checkAnswer('とうきょう', 'tōkyō'));
  assert.ok(checkAnswer('おおさか', 'ōsaka'));
  assert.ok(checkAnswer('まっちゃ', 'matcha'));
  assert.ok(checkAnswer('まっちゃ', 'maccha'));
  assert.ok(checkAnswer('ざっし', 'zasshi'));
  assert.ok(checkAnswer('ぜんいん', "zen'in"));
  assert.ok(checkAnswer('ぜんいん', 'zenin'));
  assert.ok(checkAnswer('ほん', 'honn'));
  assert.ok(checkAnswer('こんな', 'konna'));
  assert.ok(checkAnswer('はなぢ', 'hanadi'));
  assert.ok(checkAnswer('はなぢ', 'hanaji'));
  assert.ok(checkAnswer('つづく', 'tsuduku'));
  assert.ok(checkAnswer('を', 'wo'));
  assert.ok(checkAnswer('ディズニー', 'dizunii'));
  assert.ok(checkAnswer('ヴ', 'bu'));
});

test('checkAnswer accepts spaces and hyphens in the input', () => {
  assert.ok(checkAnswer('おはよう', 'o ha yo u'));
  assert.ok(checkAnswer('おはよう', 'o-ha-you'));
});

test('checkAnswer rejects wrong readings', () => {
  assert.ok(!checkAnswer('ねこ', 'neka'));
  assert.ok(!checkAnswer('きって', 'kite'));
  assert.ok(!checkAnswer('コーヒー', 'kohi'));
  assert.ok(!checkAnswer('コーヒー', 'kouhii'));
  assert.ok(!checkAnswer('しんぶん', 'shinbu'));
  assert.ok(checkAnswer('しんぶん', 'shinbunn'));
  assert.ok(!checkAnswer('ねこ', ''));
  assert.ok(!checkAnswer('ねこ', '   '));
  assert.ok(!checkAnswer('漢字', 'kanji'));
});

test('difficulty buckets', () => {
  assert.equal(difficulty('ねこ'), 0);
  assert.equal(difficulty('さかな'), 0);
  assert.equal(difficulty('たまご'), 1);
  assert.equal(difficulty('きょう'), 1);
  assert.equal(difficulty('がっこう'), 2);
  assert.equal(difficulty('ぎゅうにゅう'), 2);
});

test('kana table shape', () => {
  assert.equal(TABLES.sei.length, 11);
  assert.equal(TABLES.dak.length, 4);
  assert.equal(TABLES.han.length, 1);
  assert.equal(TABLES.yo.length, 12);
  assert.ok(TABLES.gai.length >= 8);
  assert.equal(TABLES.sei[0].cells.length, 5);
  assert.equal(TABLES.sei[7].cells[1], null);
  assert.ok(KANA.every(e => e.r && e.k));
  assert.ok(TABLES.gai.every(row => row.cells.every(c => c.h === '')));
  assert.equal(LOOKUP['ぢゃ'].r, 'ja');
  assert.equal(LOOKUP['を'].show, 'o (wo)');
  assert.equal(LOOKUP['ぢゃ'].rare, true);
  assert.equal(LOOKUP['を'].rare, false);
  assert.equal(new Set(KANA.map(e => e.k)).size, KANA.length);
});
