// word-level recognition on top of recog.js: combine per-box kana candidates into
// whole-word paths with a beam search, then use the drill bank / the user's word
// list / a caller-supplied dictionary as a WEAK prior to disambiguate.
//
// What this module does NOT do:
//   - no recognition logic of its own: every per-box candidate list comes from
//     recog.js (rankKana over raw ink, or a pre-ranked result passed straight in)
//   - no probabilities: distances stay in recog.js's raw feature-space units from
//     start to finish. The dictionary prior is a tolerance BAND on raw distance,
//     never a confidence score.
//   - no forced corrections: a dictionary word may only win when every one of its
//     boxes is plausible ink (distance within recog's own acceptance threshold)
//     AND its total raw distance is within DIC_TOL of the best path. A word the
//     ink clearly spells differently always wins.
//
// Canvas input is unchanged: the caller keeps one box per kana and hands over one
// entry per box, in box order.
(function () {

const R = typeof KanaRecog !== 'undefined' ? KanaRecog : require('./recog.js');
const { CFG, BIG } = R.internals;

// plausibility gate, mirroring recog.js: past CFG.ABS the ink is not that kana,
// so a dictionary word containing such a box is not a legal correction.
const PLAUSIBLE_MAX = CFG.ABS;

// how far behind the best raw path a dictionary match may finish and still win.
// recog.js sits between TWIN (0.10, the voiced/unvoiced pair margin) and RIVAL
// (0.25, the general rival margin): the band must be wide enough to flip a
// sub-TWIN dakuten confusion spread over one or two boxes, yet far below the cost
// of a genuinely wrong shape (typically >= 0.2 per box). 0.15 sits between them.
const DIC_TOL = 0.15;

// whole-word alternatives reported back, winner included
const MAX_REPORTED = 5;

/* ---------------- options ---------------- */

const SCRIPTS = ['all', 'hiragana', 'katakana'];

function checkOptions(options) {
  const topK = options.topK == null ? 5 : options.topK;
  const beamWidth = options.beamWidth == null ? 20 : options.beamWidth;
  const script = options.script == null ? 'all' : options.script;
  if (!Number.isInteger(topK) || topK < 1)
    throw new RangeError(`topK must be a positive integer, got ${topK}`);
  if (!Number.isInteger(beamWidth) || beamWidth < 1)
    throw new RangeError(`beamWidth must be a positive integer, got ${beamWidth}`);
  if (!SCRIPTS.includes(script))
    throw new RangeError(`unknown script "${script}" (expected ${SCRIPTS.join(', ')})`);
  return { topK, beamWidth, script };
}

/* ---------------- per-box input ---------------- */

// one box may arrive as:
//   null / undefined / []                 -> empty slot (nothing written)
//   raw ink, an array of strokes          -> ranked here via rankKana (topK, script)
//   a ranked result {candidates: [...] }  -> e.g. rankKana's output, reused as-is
//   a candidate array [{char, distance}]  -> pre-ranked, reused as-is
// candidate entries must carry a string char and a finite number distance;
// anything else is a caller bug and throws.
function normalizeBox(box, opts) {
  const empty = { empty: true, candidates: [] };
  if (box == null) return empty;
  if (Array.isArray(box)) {
    if (!box.length) return empty;
    if (Array.isArray(box[0])) {                       // raw ink: array of strokes
      const r = R.rankKana(box, { topK: opts.topK, script: opts.script });
      return r.candidates.length ? { empty: false, candidates: r.candidates } : empty;
    }
    if (box[0] && typeof box[0] === 'object' && typeof box[0].char === 'string')
      return { empty: false, candidates: box.slice(0, opts.topK).map(checkCandidate) };
    throw new TypeError('box entry is neither raw ink nor a candidate list');
  }
  if (typeof box === 'object' && Array.isArray(box.candidates))
    return box.candidates.length
      ? { empty: false, candidates: box.candidates.slice(0, opts.topK).map(checkCandidate) }
      : empty;
  throw new TypeError('box entry is neither raw ink nor a ranked result');
}

function checkCandidate(c) {
  if (!c || typeof c.char !== 'string' || !Number.isFinite(c.distance))
    throw new TypeError(`malformed candidate: expected {char: string, distance: number}, got ${JSON.stringify(c)}`);
  return c;
}

/* ---------------- dictionary ---------------- */

// small kana share their shape with the big one (recog.js BIG) - a word written
// with big kana where small ones belong can still match, but only via the
// 'shape' path, and the raw sequence is what gets reported.
const normChar = c => BIG[c] || c;
const normWord = w => [...w].map(normChar).join('');

function asEntry(e, source) {
  if (typeof e === 'string' && e) return { word: e, source };
  if (e && typeof e.k === 'string' && e.k) return { word: e.k, source };
  return null;
}

function buildDictionary(entries) {
  const exact = new Map();   // written form -> entry
  const shape = new Map();   // shape-normalised form -> entry
  for (const e of entries) {
    if (!exact.has(e.word)) exact.set(e.word, e);
    const nw = normWord(e.word);
    if (!shape.has(nw)) shape.set(nw, e);
  }
  return { exact, shape };
}

function lookupWord(dic, chars) {
  const w = chars.join('');
  const hit = dic.exact.get(w);
  if (hit) return { word: hit.word, via: 'exact', source: hit.source };
  const sh = dic.shape.get(normWord(w));
  if (sh) return { word: sh.word, via: 'shape', source: sh.source };
  return null;
}

// built-ins: the user's own list (words.js) and the drill bank (data.js), loaded
// defensively so the module also runs where either is absent (node tests, or a
// user list that is simply empty). The user list goes FIRST: when a word exists
// in both, the match is attributed to 'user' - a word the learner added by hand
// says more than a generic bank entry. An explicit options.dictionary replaces
// the built-ins entirely - callers get exactly what they pass, which also keeps
// tests deterministic.
function builtinEntries() {
  const out = [];
  const add = (list, source) => {
    if (!Array.isArray(list)) return;
    for (const e of list) {
      const w = asEntry(e, source);
      if (w) out.push(w);
    }
  };
  try {
    const U = require('./words.js');           // node: user list (empty unless filled)
    add(U && U.words, 'user');
  } catch (e) { /* no words.js */ }
  if (typeof UserWords !== 'undefined' && UserWords) add(UserWords.words, 'user');  // browser global
  try {
    const D = require('./data.js');            // node: data.js exports the bank
    add(D && D.words, 'bank');
  } catch (e) { /* no module system or no data.js */ }
  if (typeof DATA !== 'undefined' && DATA) add(DATA.words, 'bank');           // browser global
  return out;
}

function resolveDictionary(explicit) {
  if (explicit != null) {
    if (!Array.isArray(explicit))
      throw new TypeError('dictionary must be an array of words (strings) or entries ({k})');
    return buildDictionary(explicit.map(e => asEntry(e, 'custom')).filter(Boolean));
  }
  return buildDictionary(builtinEntries());
}

/* ---------------- beam search ---------------- */

// states are sorted by cumulative raw distance after every box; an empty box
// contributes a null slot to each path and takes no branch. ties keep pool
// order (stable sort), so behaviour matches the per-box ranking exactly.
function beamSearch(boxes, beamWidth) {
  let states = [{ chars: [], score: 0, path: [] }];
  for (let i = 0; i < boxes.length; i++) {
    const box = boxes[i];
    if (box.empty) {
      for (const s of states) s.path.push(null);
      continue;
    }
    const next = [];
    for (const s of states) {
      for (const c of box.candidates)
        next.push({ chars: s.chars.concat(c.char), score: s.score + c.distance, path: s.path.concat(c) });
    }
    next.sort((a, b) => a.score - b.score);
    states = next.slice(0, beamWidth);
  }
  return states;
}

/* ---------------- main entry ---------------- */

/**
 * recognizeWord(boxResults, options = {}) - recognise a whole word from one
 * candidate list per kana box.
 *
 * boxResults: array in box order; each entry is raw ink (array of strokes, the
 * same 0..109 normalised coordinates padCheck feeds verifyKana), a ranked result
 * ({candidates: [...]}, e.g. rankKana's output), a plain candidate array, or
 * null / [] for a box that was never written.
 *
 * options:
 *   topK        candidates kept per box, default 5 (positive integer)
 *   beamWidth   beam search width, default 20 (positive integer)
 *   script      'all' | 'hiragana' | 'katakana', default 'all' (only used when a
 *               box carries raw ink - pre-ranked inputs are already scoped)
 *   dictionary  optional array of words (strings or {k} entries). When given it
 *               REPLACES the built-ins; when omitted, the drill bank (data.js)
 *               and the user's word list (words.js) are used as the prior.
 *
 * Returns:
 *   {
 *     recognized,      // winning character sequence as a string; boxes that were
 *                      // never written are dropped (see missing). null when no
 *                      // box holds usable ink.
 *     candidates,      // word-level alternatives, winner first, then by raw
 *                      // score: [{word, score, dictionaryMatch}], at most
 *                      // MAX_REPORTED (5) entries.
 *     score,           // summed template distance of the winning path, in
 *                      // recog.js distance units - lower is better; NOT a
 *                      // probability and never converted into one. null when
 *                      // nothing is usable.
 *     dictionaryMatch, // {word, via: 'exact'|'shape', source} when the winner
 *                      // matched a dictionary entry, else null. via 'shape'
 *                      // means the match went through the small/big kana
 *                      // equivalence and recognized keeps the raw sequence.
 *     margin,          // |score gap| between the winner and the nearest distinct
 *                      // alternative path; null when there is only one path.
 *                      // 0 means the alternatives were exactly tied.
 *     reason,          // 'top1'      every box's top-ranked candidate spells the winner
 *                      // 'dictionary' the dictionary prior selected the winner
 *                      // 'partial'   some boxes were empty; recognition ran on
 *                      //             the rest and the dictionary was skipped
 *                      // 'empty'     no box held usable ink
 *                      // ('top1' is the only possible non-dictionary outcome: with
 *                      // independent per-box candidate lists, the beam minimum is
 *                      // exactly the per-box top-1 sequence)
 *     missing,         // indices of empty/absent boxes
 *     boxes,           // per-box detail: {index, empty, top1, chosen, distance,
 *                      // plausible} - plausible mirrors recog's acceptance
 *                      // threshold and gates dictionary corrections
 *   }
 */
function recognizeWord(boxResults, options = {}) {
  if (!Array.isArray(boxResults))
    throw new TypeError('boxResults must be an array of per-box inputs');
  const opts = checkOptions(options);

  const boxes = boxResults.map(b => normalizeBox(b, opts));
  const missing = [];
  boxes.forEach((b, i) => { if (b.empty) missing.push(i); });

  const boxDetail = winner => boxes.map((b, i) => {
    if (b.empty) return { index: i, empty: true, top1: null, chosen: null, distance: null, plausible: null };
    const p = winner.path[i];
    return { index: i, empty: false, top1: b.candidates[0].char, chosen: p.char,
      distance: p.distance, plausible: p.distance <= PLAUSIBLE_MAX };
  });

  if (missing.length === boxes.length) {
    return { recognized: null, candidates: [], score: null, dictionaryMatch: null,
      margin: null, reason: 'empty', missing, boxes: boxDetail(null) };
  }

  const states = beamSearch(boxes, opts.beamWidth);
  const bestRaw = states[0];                 // kept sorted by the beam

  const partial = missing.length > 0;
  // a half-written word cannot be matched against whole words - skip the prior
  const dic = partial ? null : resolveDictionary(options.dictionary);
  const dicHits = [];
  if (dic) {
    for (const s of states) {
      const hit = lookupWord(dic, s.chars);
      // the correction gate: every box of the dictionary path must be plausible
      // ink, else the word is not a legal reading of what was written
      if (hit && s.path.every(p => p !== null && p.distance <= PLAUSIBLE_MAX)) {
        s.hit = hit;
        dicHits.push(s);
      }
    }
  }

  let winner, reason;
  if (partial) {
    winner = bestRaw;
    reason = 'partial';
  } else if (dicHits.length) {
    // prefer the exact match over a shape-normalised one when the raw distances
    // tie (e.g. つ/っ branches both scored 0 and both match きって)
    const bestDic = dicHits.reduce((a, b) => {
      if (a.score !== b.score) return a.score <= b.score ? a : b;
      const av = a.hit.via === 'exact' ? 0 : 1, bv = b.hit.via === 'exact' ? 0 : 1;
      return av <= bv ? a : b;
    });
    if (bestDic.score <= bestRaw.score + DIC_TOL) {
      winner = bestDic;
      reason = 'dictionary';
    } else {
      // the word is too far behind - keep the ink's own reading. without the
      // dictionary the beam minimum is exactly the per-box top1 sequence, so
      // this is the top1 path by construction
      winner = bestRaw;
      reason = 'top1';
    }
  } else {
    winner = bestRaw;
    reason = 'top1';
  }

  // nearest DISTINCT alternative, by raw distance; magnitude only - the sign says
  // nothing useful once the dictionary broke a tie
  const wkey = winner.chars.join('');
  let runner = null;
  for (const s of states) {
    if (s.chars.join('') === wkey) continue;
    if (!runner || s.score < runner.score) runner = s;
  }
  const margin = runner ? Math.abs(winner.score - runner.score) : null;

  const candidates = [{ word: wkey, score: winner.score, dictionaryMatch: !!winner.hit }];
  const seen = new Set([wkey]);
  for (const s of states) {
    const k = s.chars.join('');
    if (seen.has(k)) continue;
    seen.add(k);
    candidates.push({ word: k, score: s.score, dictionaryMatch: !!s.hit });
    if (candidates.length >= MAX_REPORTED) break;
  }

  return {
    recognized: wkey,
    candidates,
    score: winner.score,
    dictionaryMatch: winner.hit || null,
    margin,
    reason,
    missing,
    boxes: boxDetail(winner),
  };
}

/* ---------------- joint verdict for the dictation pad ---------------- */

/**
 * jointVerdict(boxVerdicts, targetWord, options = {}) - combine the per-box
 * verdicts (verifyKana / verifyKanaMulti results) with a whole-word
 * recognizeWord pass into one dictation verdict. The per-box candidates are
 * reused as-is, so no box is prepared or ranked twice.
 *
 * The dictionary prior may rescue a FAILED box only when every one holds:
 *   1. the winning word matched the target exactly (recognized === targetWord)
 *   2. it won via the dictionary path (reason === 'dictionary'), not as the raw
 *      per-box top-1 sequence
 *   3. on the winning path each failed box is spelled as its expected character
 *      with plausible ink (distance within recog's acceptance threshold)
 * Anything else stands as failed: a scribbled box, a half-written word, a word
 * the ink clearly spells differently. recognizeWord's own gates (per-box
 * plausibility + the DIC_TOL band) already stop outright-wrong ink from winning;
 * this adds the per-box rescue rule on top.
 *
 * boxVerdicts: array in box order; each entry needs { ok, candidates } - the
 * shape verifyKana/verifyKanaMulti return (a null/missing entry counts as an
 * empty box).
 *
 * Returns:
 *   {
 *     word,      // the full recognizeWord result
 *     ok,        // final verdict: every box ok, or every failed box rescued
 *     rescued,   // indices of failed boxes the dictionary prior flipped
 *   }
 */
function jointVerdict(boxVerdicts, targetWord, options = {}) {
  if (!Array.isArray(boxVerdicts))
    throw new TypeError('boxVerdicts must be an array of per-box verdicts');
  if (typeof targetWord !== 'string' || !targetWord.length)
    throw new TypeError('targetWord must be a non-empty string');

  const word = recognizeWord(
    boxVerdicts.map(v => ({ candidates: (v && v.candidates) || [] })), options);

  const failed = [];
  boxVerdicts.forEach((v, i) => { if (!(v && v.ok)) failed.push(i); });

  const chars = [...targetWord];
  let rescued = [];
  if (failed.length && word.reason === 'dictionary' && word.recognized === targetWord) {
    rescued = failed.filter(i => {
      const b = word.boxes[i];
      return !b.empty && b.chosen === chars[i] && b.plausible;
    });
  }
  return { word, ok: failed.every(i => rescued.includes(i)), rescued };
}

// additive exports for tests and tooling - the public surface is recognizeWord
const internals = { normWord, buildDictionary, lookupWord, builtinEntries, PLAUSIBLE_MAX, DIC_TOL, MAX_REPORTED };

const api = { recognizeWord, jointVerdict, internals };
if (typeof module !== 'undefined') module.exports = api;
else window.WordRecog = api;

})();
