// word-recog.js: whole-word candidate combination + dictionary-assisted
// disambiguation. recognition itself always comes from recog.js; this suite
// covers the beam search, the weak dictionary prior and its two refusal paths
// (plausibility gate + tolerance band), partial/empty boxes, small-kana handling
// and the output contract.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');

const repo = p => path.join(__dirname, '..', p);
process.chdir(__dirname + '/..');   // word-recog resolves ./data.js relative to itself; keep cwd sane anyway

const WR = require(repo('word-recog.js'));
const STROKES = require(repo('strokes.js'));
const DATA = require(repo('data.js'));
const R = require(repo('recog.js'));

// perfect ink: a deep copy of a stroke template. tremor is 0 so prepareInk's
// smoothing is a no-op and the true char scores distance 0.
const ink = c => JSON.parse(JSON.stringify(STROKES[c]));
const inkFor = w => [...w].map(ink);
const BANK = DATA.words.map(w => w.k);
const EPS = 1e-9;

/* ---------- 1. every box top-1 correct ---------- */

test('perfect ink, no dictionary: per-box top1 wins and no dictionary match is claimed', () => {
  const r = WR.recognizeWord(inkFor('かさ'), { dictionary: [] });
  assert.equal(r.recognized, 'かさ');
  assert.equal(r.reason, 'top1');
  assert.equal(r.dictionaryMatch, null);
  assert.ok(r.score < 0.001, `score should be ~0, got ${r.score}`);
  assert.ok(r.margin > 0, 'a real gap separates the top1 path from the runner-up');
  assert.deepEqual(r.missing, []);
  r.boxes.forEach((b, i) => {
    assert.equal(b.chosen, 'かさ'[i]);
    assert.equal(b.top1, 'かさ'[i]);
    assert.equal(b.plausible, true);
  });
});

test('perfect ink with the word in the dictionary: the prior confirms it', () => {
  const r = WR.recognizeWord(inkFor('かさ'), { dictionary: ['かさ'] });
  assert.equal(r.recognized, 'かさ');
  assert.equal(r.reason, 'dictionary');
  assert.deepEqual(r.dictionaryMatch, { word: 'かさ', via: 'exact', source: 'custom' });
});

test('every box top-1 correct, longer katakana word with long vowels, script narrowed', () => {
  const r = WR.recognizeWord(inkFor('コーヒー'), { script: 'katakana', dictionary: [] });
  assert.equal(r.recognized, 'コーヒー');
  assert.equal(r.reason, 'top1');
});

/* ---------- 2. top-1 wrong but the right char is in top-K ---------- */

const AMBIGUOUS_S = [
  [{ char: 'か', distance: 0.12 }, { char: 'が', distance: 0.20 }, { char: 'さ', distance: 0.30 }],
  [{ char: 'ざ', distance: 0.10 }, { char: 'さ', distance: 0.20 }, { char: 'し', distance: 0.35 }],
];

test('top-1 miss rescued by the dictionary within the tolerance band', () => {
  const r = WR.recognizeWord(AMBIGUOUS_S, { dictionary: ['かさ'] });
  // かざ = 0.22 beats かさ = 0.32 on raw ink, but the gap (0.10) is inside
  // DIC_TOL and every box is plausible ink, so the word wins
  assert.equal(r.recognized, 'かさ');
  assert.equal(r.reason, 'dictionary');
  assert.equal(r.dictionaryMatch.word, 'かさ');
  assert.equal(r.dictionaryMatch.via, 'exact');
  assert.ok(Math.abs(r.margin - 0.10) < EPS, `margin should be 0.10, got ${r.margin}`);
  assert.equal(r.candidates[0].word, 'かさ');
  assert.equal(r.candidates[0].dictionaryMatch, true);
  assert.equal(r.candidates[1].word, 'かざ');
  assert.equal(r.candidates[1].dictionaryMatch, false);
});

test('the same ink with beamWidth 1 cannot be rescued: only the top1 path survives', () => {
  const r = WR.recognizeWord(AMBIGUOUS_S, { dictionary: ['かさ'], beamWidth: 1 });
  assert.equal(r.recognized, 'かざ');
  assert.equal(r.reason, 'top1');
  assert.equal(r.candidates.length, 1);
});

/* ---------- 3. dictionary refuses to override clearly wrong ink ---------- */

test('garbage box past the plausibility gate blocks any dictionary correction', () => {
  const boxes = [
    [{ char: 'が', distance: 0.08 }, { char: 'か', distance: 0.10 }],
    [{ char: 'な', distance: 0.50 }, { char: 'っ', distance: 0.55 }],   // everything past 0.46
    [{ char: 'こ', distance: 0.06 }],
    [{ char: 'う', distance: 0.07 }],
  ];
  const r = WR.recognizeWord(boxes, { dictionary: ['がっこう'] });
  assert.equal(r.recognized, 'がなこう');
  assert.equal(r.reason, 'top1');
  assert.equal(r.dictionaryMatch, null);
  assert.equal(r.boxes[1].plausible, false);
  assert.ok(r.candidates.every(c => c.dictionaryMatch === false));
});

test('a clean but clearly different reading wins over a far dictionary word', () => {
  const boxes = [
    [{ char: 'か', distance: 0.05 }, { char: 'き', distance: 0.30 }],
    [{ char: 'な', distance: 0.08 }, { char: 'さ', distance: 0.35 }],
  ];
  const r = WR.recognizeWord(boxes, { dictionary: ['かさ'] });
  // かさ = 0.40 is plausible ink but 0.27 behind かな = 0.13, far past DIC_TOL
  assert.equal(r.recognized, 'かな');
  assert.equal(r.reason, 'top1');
  assert.equal(r.dictionaryMatch, null);
  const dic = r.candidates.find(c => c.word === 'かさ');
  assert.ok(dic && dic.dictionaryMatch, 'the refused word stays visible among the alternatives');
});

/* ---------- 4. non-dictionary words ---------- */

test('a word outside the dictionary is still recognised per-box', () => {
  const r = WR.recognizeWord(inkFor('みかん'), { dictionary: ['かさ'] });
  assert.equal(r.recognized, 'みかん');
  assert.equal(r.reason, 'top1');
  assert.equal(r.dictionaryMatch, null);
});

test('a single box works the same way', () => {
  const r = WR.recognizeWord([ink('め')], { dictionary: [] });
  assert.equal(r.recognized, 'め');
  assert.equal(r.reason, 'top1');
});

/* ---------- 5. sokuon / yoon / choon / dakuten ---------- */

test('sokuon: correct small っ ink is top-1 even without a dictionary', () => {
  const r = WR.recognizeWord(inkFor('きって'), { dictionary: [] });
  assert.equal(r.recognized, 'きって');
  assert.equal(r.reason, 'top1');
});

test('sokuon written as big つ still matches the word via shape equivalence', () => {
  // topK=2 keeps っ out of the box candidates entirely
  const boxes = [
    [{ char: 'き', distance: 0.05 }, { char: 'ぎ', distance: 0.15 }],
    [{ char: 'つ', distance: 0.06 }, { char: 'な', distance: 0.30 }],
    [{ char: 'て', distance: 0.08 }, { char: 'で', distance: 0.12 }],
  ];
  const r = WR.recognizeWord(boxes, { topK: 2, dictionary: ['きって'] });
  assert.equal(r.recognized, 'きつて', 'the raw ink sequence is reported, never silently rewritten');
  assert.deepEqual(r.dictionaryMatch, { word: 'きって', via: 'shape', source: 'custom' });
  assert.equal(r.reason, 'dictionary');
});

test('yoon: correct small ょ ink is top-1 even without a dictionary', () => {
  const r = WR.recognizeWord(inkFor('りょこう'), { dictionary: [] });
  assert.equal(r.recognized, 'りょこう');
  assert.equal(r.reason, 'top1');
});

test('yoon with the dictionary: exact match wins over the shape-normalised rival', () => {
  const r = WR.recognizeWord(inkFor('りょこう'), { dictionary: ['りょこう'] });
  assert.equal(r.recognized, 'りょこう');
  assert.equal(r.dictionaryMatch.via, 'exact');
});

test('choon: katakana long-vowel mark survives the katakana-scoped pool', () => {
  const r = WR.recognizeWord(inkFor('コーヒー'), { script: 'katakana', dictionary: ['コーヒー'] });
  assert.equal(r.recognized, 'コーヒー');
  assert.equal(r.dictionaryMatch.word, 'コーヒー');
});

test('dakuten + sokuon together, against the built-in bank', () => {
  const r = WR.recognizeWord(inkFor('がっこう'));
  assert.equal(r.recognized, 'がっこう');
  assert.equal(r.dictionaryMatch.word, 'がっこう');
  assert.equal(r.dictionaryMatch.source, 'bank');
  assert.equal(r.boxes[0].chosen, 'が');
});

test('handakuten: ぱ ink keeps ぱ on top and the word matches the bank', () => {
  const r = WR.recognizeWord(inkFor('しんぱい'));
  assert.equal(r.recognized, 'しんぱい');
  assert.equal(r.dictionaryMatch.word, 'しんぱい');
  assert.equal(r.boxes[2].top1, 'ぱ');
  assert.equal(r.boxes[2].chosen, 'ぱ');
});

test('the user word list feeds the prior: bank-absent words match with source user', () => {
  const UW = require(repo('words.js'));
  const { memory } = require(repo('storage.js'));
  UW.use(memory());                                       // node has no localStorage
  assert.ok(!BANK.includes('カッパ'), 'guard: the test word must be absent from the bank');
  try {
    UW.add([{ k: 'カッパ', m: '河童' }]);
    const r = WR.recognizeWord(inkFor('カッパ'));          // no options: built-ins, user list included
    assert.equal(r.recognized, 'カッパ');
    assert.deepEqual(r.dictionaryMatch, { word: 'カッパ', via: 'exact', source: 'user' });
    // a word added by hand also wins the attribution when the bank has it too
    UW.add([{ k: 'かさ', m: '伞' }]);
    const r2 = WR.recognizeWord(inkFor('かさ'));
    assert.equal(r2.dictionaryMatch.source, 'user');
  } finally {
    UW.clear();                                            // never leak into other tests
  }
});

/* ---------- 6. missing / empty boxes ---------- */

test('missing and empty boxes are skipped, positions reported, dictionary skipped', () => {
  const r = WR.recognizeWord([ink('か'), null, ink('さ'), []], { dictionary: ['かさ'] });
  assert.equal(r.recognized, 'かさ');
  assert.equal(r.reason, 'partial');
  assert.deepEqual(r.missing, [1, 3]);
  assert.equal(r.dictionaryMatch, null, 'a half-written word must not match whole words');
  assert.ok(r.score < 0.001);
  assert.equal(r.boxes[1].empty, true);
  assert.equal(r.boxes[3].empty, true);
});

test('a verifyKana-style empty result is treated as an unwritten box', () => {
  const r = WR.recognizeWord([{ ok: false, reason: 'empty', candidates: [] }, ink('か')], { dictionary: [] });
  assert.equal(r.recognized, 'か');
  assert.equal(r.reason, 'partial');
  assert.deepEqual(r.missing, [0]);
});

test('no ink at all: reason empty, null score, no candidates', () => {
  const r = WR.recognizeWord([null, [], undefined]);
  assert.equal(r.recognized, null);
  assert.equal(r.reason, 'empty');
  assert.equal(r.score, null);
  assert.deepEqual(r.candidates, []);
  assert.deepEqual(r.missing, [0, 1, 2]);
});

/* ---------- 7. word length variations ---------- */

test('words of 1, 2, 4 and 7 kana all come back whole', () => {
  for (const w of ['め', 'かさ', 'がっこう', 'りゅうがくせい']) {
    const r = WR.recognizeWord(inkFor(w), { dictionary: BANK });
    assert.equal(r.recognized, w, w);
    assert.equal(r.boxes.length, [...w].length, w);
    assert.ok(r.score < 0.01, w);
  }
});

/* ---------- 8. beam width and reporting limits ---------- */

test('reported word candidates never exceed the cap, even with many paths', () => {
  const r = WR.recognizeWord(AMBIGUOUS_S, { dictionary: ['かさ'], beamWidth: 50 });
  assert.ok(r.candidates.length <= WR.internals.MAX_REPORTED);
  assert.equal(r.candidates[0].word, 'かさ');
});

test('whole-word recognition of a 7-kana word stays well under half a second', () => {
  const t0 = Date.now();
  const r = WR.recognizeWord(inkFor('ワールドカップ'));
  const ms = Date.now() - t0;
  assert.equal(r.recognized, 'ワールドカップ');
  assert.ok(r.candidates.length <= WR.internals.MAX_REPORTED);
  assert.ok(ms < 500, `7 kana took ${ms}ms`);
});

/* ---------- 9. input contract and determinism ---------- */

test('dictionary entries may be {k} objects as well as plain strings', () => {
  const a = WR.recognizeWord(AMBIGUOUS_S, { dictionary: [{ k: 'かさ' }] });
  assert.equal(a.recognized, 'かさ');
  assert.equal(a.dictionaryMatch.word, 'かさ');
});

test('invalid options and inputs are rejected loudly', () => {
  const boxes = AMBIGUOUS_S;
  assert.throws(() => WR.recognizeWord(boxes, { topK: 0 }), RangeError);
  assert.throws(() => WR.recognizeWord(boxes, { topK: 1.5 }), RangeError);
  assert.throws(() => WR.recognizeWord(boxes, { beamWidth: 0 }), RangeError);
  assert.throws(() => WR.recognizeWord(boxes, { script: 'bogus' }), RangeError);
  assert.throws(() => WR.recognizeWord('かさ'), TypeError);
  assert.throws(() => WR.recognizeWord(null), TypeError);
  assert.throws(() => WR.recognizeWord([42]), TypeError);
  assert.throws(() => WR.recognizeWord([[{ char: 1, distance: 'x' }]]), TypeError);
  assert.throws(() => WR.recognizeWord(boxes, { dictionary: 'かさ' }), TypeError);
});

test('same input, same output: recognition is fully deterministic', () => {
  const a = WR.recognizeWord(inkFor('がっこう'));
  const b = WR.recognizeWord(inkFor('がっこう'));
  assert.deepEqual(a, b);
});

/* ---------- jointVerdict: the dictation pad's combined verdict ---------- */

// box verdicts shaped exactly like verifyKana / verifyKanaMulti return them -
// { ok, candidates: [{char, distance}] } is all jointVerdict reads.
const verdict = (ok, cands) => ({ ok, candidates: cands.map(([char, distance]) => ({ char, distance })) });

test('jointVerdict: all boxes ok -> ok, nothing rescued, word carries the combination', () => {
  const j = WR.jointVerdict(
    [verdict(true, [['か', 0.05]]), verdict(true, [['さ', 0.05]])],
    'かさ', { dictionary: ['かさ'] });
  assert.equal(j.ok, true);
  assert.deepEqual(j.rescued, []);
  assert.equal(j.word.recognized, 'かさ');
});

test('jointVerdict: a failed box is rescued when the word matched and the ink there is plausible', () => {
  // box 0 judged failed, but か IS among its candidates with plausible ink and
  // the dictionary word かさ wins the whole-word path
  const j = WR.jointVerdict(
    [verdict(false, [['か', 0.20], ['が', 0.24]]), verdict(true, [['さ', 0.05]])],
    'かさ', { dictionary: ['かさ'] });
  assert.equal(j.word.reason, 'dictionary');
  assert.equal(j.word.recognized, 'かさ');
  assert.deepEqual(j.rescued, [0]);
  assert.equal(j.ok, true);
});

test('jointVerdict: no rescue when the ink clearly spells a different word', () => {
  // が wins per-box; かさ exists in the dictionary but the か path is too far
  // behind (0.35 > 0.13 + DIC_TOL) - the ink's own reading stands
  const j = WR.jointVerdict(
    [verdict(false, [['が', 0.08], ['か', 0.30]]), verdict(true, [['さ', 0.05]])],
    'かさ', { dictionary: ['かさ'] });
  assert.equal(j.word.reason, 'top1');
  assert.equal(j.ok, false);
  assert.deepEqual(j.rescued, []);
});

test('jointVerdict: a wrong shape standing for the expected char is never rescued', () => {
  // no か in box 0 at all -> the dictionary word is unreachable -> top1 stands
  const j = WR.jointVerdict(
    [verdict(false, [['め', 0.30], ['ぬ', 0.50]]), verdict(true, [['さ', 0.05]])],
    'かさ', { dictionary: ['かさ'] });
  assert.equal(j.ok, false);
  assert.deepEqual(j.rescued, []);
});

test('jointVerdict: an implausible dictionary path is refused before rescue', () => {
  // か is the only candidate but at 0.50 it is past the plausibility gate, so
  // the かさ path never becomes a dictionary hit in the first place
  const j = WR.jointVerdict(
    [verdict(false, [['か', 0.50]]), verdict(true, [['さ', 0.05]])],
    'かさ', { dictionary: ['かさ'] });
  assert.equal(j.word.reason, 'top1');
  assert.equal(j.ok, false);
});

test('jointVerdict: a missing box skips the dictionary - partial words are never rescued', () => {
  const j = WR.jointVerdict(
    [null, verdict(true, [['さ', 0.05]])],
    'かさ', { dictionary: ['かさ'] });
  assert.equal(j.word.reason, 'partial');
  assert.equal(j.ok, false);
});

test('jointVerdict: every box empty -> ok false, word reason empty', () => {
  const j = WR.jointVerdict([{}, {}], 'かさ', { dictionary: ['かさ'] });
  assert.equal(j.word.reason, 'empty');
  assert.equal(j.ok, false);
});

test('jointVerdict: real template ink end to end (classic per-box verdicts)', () => {
  const w = 'りょこう';
  const vs = [...w].map(c => R.verifyKana(ink(c), c));
  const j = WR.jointVerdict(vs, w);
  assert.equal(j.ok, true);
  assert.deepEqual(j.rescued, []);
});

test('jointVerdict: real ink with one wrong char stands rejected end to end', () => {
  const w = 'りょこう';
  const vs = [...w].map(c => R.verifyKana(ink(c), c));
  vs[3] = R.verifyKana(ink('ろ'), 'う');           // ろ written where う belongs
  const j = WR.jointVerdict(vs, w);
  assert.equal(j.ok, false);
  assert.deepEqual(j.rescued, []);
});

test('jointVerdict rejects malformed input', () => {
  assert.throws(() => WR.jointVerdict('かさ', 'かさ'), TypeError);
  assert.throws(() => WR.jointVerdict([], ''), TypeError);
  assert.throws(() => WR.jointVerdict([], null), TypeError);
});
