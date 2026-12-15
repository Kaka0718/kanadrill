#!/usr/bin/env node
/**
 * Word-level evaluation: Word Exact Match + dictionary FAR comparison.
 *
 * Everything here runs on SYNTHETIC ink (tools/lib/synthetic-writer.js) - the
 * numbers must never be quoted as real-handwriting accuracy. Real-person word
 * samples need the datasets/real/ collection first.
 *
 * Three scoring modes over the SAME sample set, so the comparison is controlled:
 *   classic - per-box verifyKana (recog.js), a word passes when every box passed
 *   multi   - per-box verifyKanaMulti (multifeat.js), same acceptance rule
 *   hybrid  - multi verdicts + WordRecog.jointVerdict: the dictionary prior may
 *             rescue a failed box only when the whole word matched the target
 *             and the ink there is plausible (see word-recog.js)
 *
 * Metrics:
 *   Word Exact Match  - share of words the mode accepts (correct samples)
 *   charAcc           - share of individual boxes accepted
 *   FAR               - share of WRONG samples the mode accepts (lower is
 *                       better). Two wrong families: one box swapped to a
 *                       different kana (sub), one box scribbled (scribble).
 *                       The acceptance-rate delta between hybrid and classic
 *                       answers "does the dictionary notably raise FAR?"
 *
 * Usage:
 *   node tools/evaluate-word.js [--words 60] [--seed 42] [--per-bucket 12]
 *        [--out reports/word-eval.json]
 */
const fs = require('fs');
const path = require('path');
const DATA = require('../data.js');
const STROKES = require('../strokes.js');
const { verifyKana } = require('../recog.js');
const { verifyKanaMulti } = require('../multifeat.js');
const WR = require('../word-recog.js');
const { makeRecord } = require('./lib/synthetic-writer.js');
const { scriptOf } = require('./lib/schema.js');

/* ---------------- args ---------------- */
function parseArgs(argv) {
  const out = { words: 60, seed: 42, perBucket: 12, out: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') { usage(); process.exit(0); }
    if (a.startsWith('--')) out[a.slice(2)] = argv[++i];
  }
  out.words = Math.max(1, +out.words || 60);
  out.seed = +out.seed || 42;
  out.perBucket = Math.max(1, +out.perBucket || 12);
  return out;
}
function usage() {
  console.log('node tools/evaluate-word.js [--words 60] [--seed 42] [--per-bucket 12] [--out file.json]');
}

/* ---------------- sample selection ---------------- */
// feature buckets make sure the tricky families (sokuon, yoon, choon, dakuten,
// handakuten) are represented, not just plain unvoiced words
const BUCKETS = [
  ['sokuon', /っ|ッ/],
  ['yoon', /ゃ|ゅ|ょ|ャ|ュ|ョ/],
  ['choon', /ー/],
  ['dakuten', /[がぎぐげござじずぜぞだぢづでどばびぶべぼガギグゲゴザジズゼゾダヂヅデドバビブベボ]/],
  ['handakuten', /[ぱぴぷぺぽパピプペポ]/],
];
const WRITABLE = new Set(Object.keys(STROKES));
const writableWord = w => [...w.k].every(c => WRITABLE.has(c));

function pickWords(n, perBucket) {
  const pool = DATA.words.filter(writableWord);
  const chosen = [];
  const seen = new Set();
  for (const [, re] of BUCKETS) {
    for (const w of pool) {
      if (chosen.length >= n) break;
      if (re.test(w.k) && !seen.has(w.k)) { chosen.push(w); seen.add(w.k); }
      if (chosen.filter(x => re.test(x.k)).length >= perBucket) break;
    }
  }
  for (const w of pool) {
    if (chosen.length >= n) break;
    if (!seen.has(w.k)) { chosen.push(w); seen.add(w.k); }
  }
  return chosen.slice(0, n);
}

// seedable hash so every word gets a stable private seed
const hash = s => [...s].reduce((a, c) => ((a ^ c.charCodeAt(0)) * 16777619) >>> 0, 2166136261);

/* ---------------- ink generation ---------------- */
// one word -> one box entry per kana, profiles rotated light/medium/heavy
function wordInk(word, seed) {
  const chars = [...word.k];
  const profiles = ['light', 'medium', 'heavy'];
  return chars.map((c, i) => makeRecord({
    STROKES, char: c, script: scriptOf(c), writerId: 'word-eval',
    seed: (seed ^ hash(word.k)) + i * 7919,
    profile: profiles[i % profiles.length], quirk: null, device: 'finger',
  })).map(r => r.strokes);
}

// a scribbled box: zigzag polyline, the classic "not a glyph" trace
function scribble(seed) {
  let s = seed;
  const r = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  const pts = [];
  for (let i = 0; i < 6; i++) pts.push([12 + r() * 85, 12 + r() * 85]);
  return [pts];
}

// confusable substitution table for the "sub" wrong family - a nearby shape
// when there is one, otherwise a random kana from the pool
const CONFUSE = { ぬ:'め', め:'ぬ', れ:'ね', ね:'れ', わ:'れ', は:'ば', ば:'は', か:'が', が:'か', さ:'ち',
  シ:'ツ', ツ:'シ', ソ:'ン', ン:'ソ', ハ:'バ', バ:'ハ', カ:'ガ', ガ:'カ', ア:'オ', う:'つ', つ:'う' };
function substituteChar(expected, seed) {
  if (CONFUSE[expected]) return CONFUSE[expected];
  const pool = Object.keys(STROKES);
  let s = seed;
  const r = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  return pool[Math.floor(r() * pool.length)];
}

/* ---------------- scoring modes ---------------- */
function scoreClassic(inks, expected) {
  return inks.map((strokes, i) => verifyKana(strokes, expected[i]));
}
function scoreMulti(inks, expected) {
  return inks.map((strokes, i) => verifyKanaMulti(strokes, expected[i]));
}
function scoreHybrid(inks, expected, target) {
  const verdicts = scoreMulti(inks, expected);
  return { verdicts, joint: WR.jointVerdict(verdicts, target) };
}
const modesAccepted = {
  classic: verdicts => verdicts.every(v => v.ok),
  multi: verdicts => verdicts.every(v => v.ok),
  hybrid: (verdicts, joint) => joint.ok,
};

/* ---------------- run ---------------- */
function run(args) {
  const words = pickWords(args.words, args.perBucket);
  if (!words.length) throw new Error('no writable words selected');

  // ---- correct samples ----
  const correct = words.map((w, idx) => ({
    word: w.k,
    feature: BUCKETS.find(([, re]) => re.test(w.k))?.[0] || 'plain',
    inks: wordInk(w, args.seed + idx * 7919),
  }));
  const scoredCorrect = correct.map(s => {
    const expected = [...s.word];
    const classic = scoreClassic(s.inks, expected);
    const multi = scoreMulti(s.inks, expected);
    const hybrid = scoreHybrid(s.inks, expected, s.word);
    return { ...s, expected,
      verdicts: { classic, multi, hybrid: hybrid.verdicts },
      joint: hybrid.joint,
      profileMix: s.inks.map((_, i) => ['light', 'medium', 'heavy'][i % 3]) };
  });

  // ---- wrong samples: one box broken per word, two families ----
  const wrong = [];
  scoredCorrect.forEach((s, idx) => {
    const pos = (args.seed + idx * 31) % s.expected.length;
    const subInks = s.inks.map(x => x.slice());
    subInks[pos] = wordInk({ k: substituteChar(s.expected[pos], args.seed + idx) }, args.seed + idx * 13)[0];
    wrong.push({ word: s.word, family: 'sub', at: pos, expected: s.expected, inks: subInks });
    const scrInks = s.inks.map(x => x.slice());
    scrInks[pos] = scribble((args.seed + idx * 101) >>> 0);
    wrong.push({ word: s.word, family: 'scribble', at: pos, expected: s.expected, inks: scrInks });
  });
  const scoredWrong = wrong.map(s => {
    const classic = scoreClassic(s.inks, s.expected);
    const multi = scoreMulti(s.inks, s.expected);
    const hybrid = scoreHybrid(s.inks, s.expected, s.word);
    return { ...s, verdicts: { classic, multi, hybrid: hybrid.verdicts }, joint: hybrid.joint };
  });

  // ---- metrics ----
  const summarise = (rows, jointOf) => {
    const total = rows.length;
    const boxes = rows.reduce((a, r) => a + r.expected.length, 0);
    const out = { words: total, boxes };
    for (const m of ['classic', 'multi', 'hybrid']) {
      const acc = rows.filter(r => m === 'hybrid' ? jointOf(r).ok : modesAccepted[m](r.verdicts[m])).length;
      out[m] = {
        accepted: acc,
        wem: acc / total,                                            // word exact match
        charAcc: rows.reduce((a, r) => {
          const vs = m === 'hybrid' ? r.verdicts.hybrid : r.verdicts[m];
          const jok = m === 'hybrid' ? jointOf(r).rescued : [];
          return a + r.expected.reduce((b, _, i) => b + ((vs[i].ok || jok.includes(i)) ? 1 : 0), 0);
        }, 0) / boxes,
      };
    }
    return out;
  };

  const correctSummary = summarise(scoredCorrect, r => r.joint);
  const wrongSummary = summarise(scoredWrong, r => r.joint);

  // per-family FAR + the acceptance delta the acceptance criterion asks about
  const byFamily = {};
  for (const fam of ['sub', 'scribble']) {
    const rows = scoredWrong.filter(r => r.family === fam);
    const famOut = { words: rows.length };
    for (const m of ['classic', 'multi', 'hybrid'])
      famOut[m] = rows.filter(r => m === 'hybrid' ? r.joint.ok : modesAccepted[m](r.verdicts[m])).length / rows.length;
    byFamily[fam] = famOut;
  }
  // acceptance delta between hybrid and classic - the acceptance criterion asks
  // whether the dictionary notably raises FAR; this is that number, in words
  const farDeltaHybridMinusClassic =
    (wrongSummary.hybrid.accepted - wrongSummary.classic.accepted) / wrongSummary.words;

  // per-feature breakdown on correct samples (which families are hard)
  const byFeature = {};
  for (const [, re] of BUCKETS) {
    const rows = scoredCorrect.filter(r => re.test(r.word));
    if (!rows.length) continue;
    byFeature[BUCKETS.find(([, r2]) => r2 === re)[0]] = {
      words: rows.length,
      classic: rows.filter(r => modesAccepted.classic(r.verdicts.classic)).length / rows.length,
      multi: rows.filter(r => modesAccepted.multi(r.verdicts.multi)).length / rows.length,
      hybrid: rows.filter(r => r.joint.ok).length / rows.length,
    };
  }

  return {
    meta: {
      date: 'fixed-base (seed ' + args.seed + ')', seed: args.seed,
      words: words.length, wrongSamples: scoredWrong.length,
      generator: 'synthetic-writer.js (light/medium/heavy mix, no quirks)',
      allSynthetic: true,
    },
    dictionary: { builtIn: true, note: 'hybrid rescues use the drill bank + user list (word-recog.js defaults)' },
    correct: correctSummary,
    wrong: { ...wrongSummary, byFamily, farDeltaHybridMinusClassic },
    byFeature,
    samples: {
      correct: scoredCorrect.map(r => ({ word: r.word, feature: r.feature,
        classic: modesAccepted.classic(r.verdicts.classic), multi: modesAccepted.multi(r.verdicts.multi), hybrid: r.joint.ok })),
      wrong: scoredWrong.map(r => ({ word: r.word, family: r.family, at: r.at,
        classic: modesAccepted.classic(r.verdicts.classic), multi: modesAccepted.multi(r.verdicts.multi), hybrid: r.joint.ok })),
    },
    notes: [
      'ALL SAMPLES ARE SYNTHETIC - never quote these numbers as real-handwriting accuracy.',
      'WEM = share of words accepted; charAcc = share of boxes accepted (rescued boxes count as accepted for hybrid).',
      'FAR = share of wrong samples accepted (one box swapped to a confusable kana, or scribbled).',
      'hybrid rescue rule: word matched target exactly via the dictionary AND every failed box is plausible ink spelled as its expected char.',
    ],
  };
}

const args = parseArgs(process.argv.slice(2));
const report = run(args);
if (args.out) {
  const p = path.resolve(args.out);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(report, null, 2) + '\n');
  console.log('report:', p);
}
const c = report.correct, w = report.wrong;
console.log(`words=${c.words} (synthetic)`);
console.log(`correct  WEM    classic=${(c.classic.wem * 100).toFixed(1)}%  multi=${(c.multi.wem * 100).toFixed(1)}%  hybrid=${(c.hybrid.wem * 100).toFixed(1)}%`);
console.log(`         char   classic=${(c.classic.charAcc * 100).toFixed(1)}%  multi=${(c.multi.charAcc * 100).toFixed(1)}%  hybrid=${(c.hybrid.charAcc * 100).toFixed(1)}%`);
console.log(`wrong    FAR    classic=${(w.classic.wem * 100).toFixed(1)}%  multi=${(w.multi.wem * 100).toFixed(1)}%  hybrid=${(w.hybrid.wem * 100).toFixed(1)}%  (delta hybrid-classic: ${(w.farDeltaHybridMinusClassic * 100).toFixed(1)}pp)`);
for (const [f, v] of Object.entries(w.byFamily))
  console.log(`  ${f.padEnd(9)} classic=${(v.classic * 100).toFixed(1)}%  multi=${(v.multi * 100).toFixed(1)}%  hybrid=${(v.hybrid * 100).toFixed(1)}%`);
console.log('by feature:');
for (const [f, v] of Object.entries(report.byFeature))
  console.log(`  ${f.padEnd(11)} n=${v.words}  classic=${(v.classic * 100).toFixed(1)}%  multi=${(v.multi * 100).toFixed(1)}%  hybrid=${(v.hybrid * 100).toFixed(1)}%`);
