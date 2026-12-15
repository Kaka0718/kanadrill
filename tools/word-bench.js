// performance baseline for word-recog.js. run: node tools/word-bench.js
//
// two cost centres:
//   1. per-box ranking - rankKana over the full template pool (raw-ink path only)
//   2. beam search + dictionary lookup - what recognizeWord adds on top
// The bench separates them by feeding recognizeWord pre-ranked candidates
// (skips the ranking) vs raw ink (includes it), and varies word length,
// beam width and dictionary size. Timing on a dev box is indicative, not a
// hard contract; the enforced contract lives in the tests (< 500 ms for 7 kana).
const STROKES = require('../strokes.js');
const DATA = require('../data.js');
const R = require('../recog.js');
const WR = require('../word-recog.js');

const ink = c => JSON.parse(JSON.stringify(STROKES[c]));
const inkFor = w => [...w].map(ink);
const BANK = DATA.words.map(w => w.k);

// pre-ranked boxes: the shape app.js would hand over if it ranked per box itself
const rankedFor = (w, topK) => [...w].map(c => R.rankKana(ink(c), { topK }));

function bench(label, fn, n = 30) {
  for (let i = 0; i < 3; i++) fn();                      // warmup
  const t = [];
  for (let i = 0; i < n; i++) {
    const t0 = process.hrtime.bigint();
    fn();
    t.push(Number(process.hrtime.bigint() - t0) / 1e6);
  }
  t.sort((a, b) => a - b);
  const pct = p => t[Math.min(t.length - 1, Math.floor(p * t.length))].toFixed(2);
  console.log(`${label.padEnd(62)} min ${t[0].toFixed(2).padStart(7)}ms  p50 ${pct(0.5).padStart(7)}ms  p95 ${pct(0.95).padStart(7)}ms`);
}

const WORDS = [['め', 1], ['かさ', 2], ['がっこう', 4], ['ワールドカップ', 7]];

console.log('== correctness sanity (raw ink, built-in bank) ==');
for (const [w] of WORDS) {
  const r = WR.recognizeWord(inkFor(w));
  const ok = r.recognized === w ? 'ok' : `MISMATCH -> ${r.recognized}`;
  console.log(`  ${w.padEnd(10)} ${ok}  reason=${r.reason}  dic=${r.dictionaryMatch ? r.dictionaryMatch.word : '-'}  score=${r.score.toFixed(4)}  margin=${r.margin.toFixed(4)}`);
}

console.log('\n== raw-ink path (per-box ranking + beam + dictionary), by word length ==');
for (const [w, n] of WORDS) bench(`${n} kana  "${w}"  topK=5 beam=20 bank`, () => WR.recognizeWord(inkFor(w)));

console.log('\n== beam-only path (pre-ranked candidates, ranking cost excluded) ==');
for (const [w, n] of WORDS) {
  const pre = rankedFor(w, 5);                           // ranked once, outside the timed call
  bench(`${n} kana  "${w}"  pre-ranked topK=5 beam=20 bank`, () => WR.recognizeWord(pre));
}

console.log('\n== dictionary size (7 kana, raw ink) ==');
bench('no dictionary', () => WR.recognizeWord(inkFor('ワールドカップ'), { dictionary: [] }));
bench('100-word dictionary', () => WR.recognizeWord(inkFor('ワールドカップ'), { dictionary: BANK.slice(0, 100) }));
bench(`full bank (${BANK.length} words)`, () => WR.recognizeWord(inkFor('ワールドカップ')));

console.log('\n== beam width (7 kana, raw ink, full bank) ==');
for (const bw of [1, 5, 20, 50]) {
  const r = WR.recognizeWord(inkFor('ワールドカップ'), { beamWidth: bw });
  bench(`beamWidth=${String(bw).padEnd(3)} -> ${r.recognized}`, () => WR.recognizeWord(inkFor('ワールドカップ'), { beamWidth: bw }));
}

console.log('\n== per-box ranking baseline (rankKana alone, for reference) ==');
bench('rankKana, 1 box, topK=5', () => R.rankKana(ink('き'), { topK: 5 }));

console.log('\n== hybrid dictation path (app.js padCheck: per-box verifyKanaMulti + jointVerdict) ==');
const MF = require('../multifeat.js');
bench('verifyKanaMulti, 1 box (single-kana drill)', () => MF.verifyKanaMulti(ink('き'), 'き'));
bench('verifyKanaMulti, 7 boxes (per-box stage only)', () => [...'ワールドカップ'].map(c => MF.verifyKanaMulti(ink(c), c)));
bench('padCheck full path, 7 kana (multi boxes + jointVerdict, bank)', () => {
  const vs = [...'ワールドカップ'].map(c => MF.verifyKanaMulti(ink(c), c));
  WR.jointVerdict(vs, 'ワールドカップ');
});
bench('padCheck full path, 4 kana', () => {
  const vs = [...'がっこう'].map(c => MF.verifyKanaMulti(ink(c), c));
  WR.jointVerdict(vs, 'がっこう');
});
