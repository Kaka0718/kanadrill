// Stage-3 independent multi-feature recognition scorer.
//
// This module adds two NEW functions without touching the existing public API
// of recog.js:
//   extractStructureFeatures(strokes)  - geometry of one ink, order-independent
//   scoreMultiFeature(prepared, char)  - fuse old coarse-map distance with
//                                        structure mismatch and dakuten signals
//
// It also exports thin rank/verify counterparts (rankKanaMulti, verifyKanaMulti)
// that return EXACTLY the same shapes as rankKana / verifyKana, so the A/B
// harness can compare them field by field. The verdict gates (judge) are reused
// verbatim from recog.js - only the ranking score changes. That is the point:
// any A/B difference is attributable to the scorer and nothing else.
//
// Design notes on the structural channels:
//   - direction histogram, centroid and endpoint layout are global statistics,
//     so stroke ORDER does not affect them (shuffle / disconnected strokes)
//   - stroke lengths are SORTED before comparison, so a split stroke barely
//     changes the vector
//   - strokeCount / pointCount are reported but deliberately EXCLUDED from the
//     distance, because merge/split change them by construction
//   - aspect ratio is kept (min/max), so a flat kana stays distinguishable
//   - the fine-map dakuten channel is the same one verify() already trusts,
//     promoted from a post-hoc veto into the ranking score (the old rankKana
//     ignored it entirely, which is why か/が and は/ば/ぱ collide there)
(function () {

// dual-environment: the browser loads recog.js/strokes.js as globals before this
// file; node tests and tools take the require path. (Different local names so the
// typeof guards never sit in the same binding's TDZ.)
const RECOG = typeof KanaRecog !== 'undefined' ? KanaRecog : require('./recog.js');
const STROKE_TPL = typeof STROKES !== 'undefined' ? STROKES : require('./strokes.js');
const I = RECOG.internals;

// fusion weights - small enough that a correct coarse match still wins, large
// enough to separate lookalikes that the coarse map renders nearly identical
const STRUCT_WEIGHT = 0.22;   // relative inflation of base distance by structure mismatch
const FINE_WEIGHT = 0.12;     // absolute penalty when the fine map leans to a twin

// structure-distance channel weights (sum = 1)
const CH = { direction: 0.30, endpoints: 0.20, lengths: 0.15, centroid: 0.10, aspect: 0.10, turning: 0.15 };

const DIRS = 8;        // unsigned direction bins (0..PI)
const GRID = 3;        // endpoint layout grid, GRID x GRID
const MAX_LEN = 4;     // stroke-length vector, padded/sorted for order independence

const finite2 = p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]);

/**
 * extractStructureFeatures(strokes) -> plain, JSON-safe feature object.
 * Returns null for ink with fewer than two usable points. All spatial channels
 * are normalised by the LONG side of the bounding box, so translation and
 * uniform scale never affect the result, while the aspect ratio survives.
 */
function extractStructureFeatures(strokes) {
  if (!Array.isArray(strokes)) return null;
  const ss = strokes.filter(s => Array.isArray(s) && s.length);
  let n = 0, mnx = Infinity, mxx = -Infinity, mny = Infinity, mxy = -Infinity;
  for (const s of ss) for (const p of s) {
    if (!finite2(p)) continue;
    if (p[0] < mnx) mnx = p[0];
    if (p[0] > mxx) mxx = p[0];
    if (p[1] < mny) mny = p[1];
    if (p[1] > mxy) mxy = p[1];
    n++;
  }
  if (n < 2) return null;

  const W = mxx - mnx, H = mxy - mny, L = Math.max(W, H) || 1;
  const nx = x => (x - mnx) / L, ny = y => (y - mny) / L;

  // direction histogram: arc-length weighted, unsigned, L1-normalised
  const direction = new Array(DIRS).fill(0);
  let arcTotal = 0;
  const lens = [];
  for (const s of ss) {
    let arc = 0;
    for (let i = 1; i < s.length; i++) {
      if (!finite2(s[i]) || !finite2(s[i - 1])) continue;
      const dx = s[i][0] - s[i - 1][0], dy = s[i][1] - s[i - 1][1];
      const len = Math.hypot(dx, dy);
      if (len < 1e-9) continue;
      let a = Math.atan2(dy, dx);
      if (a < 0) a += Math.PI;
      direction[Math.min(DIRS - 1, Math.floor(a / Math.PI * DIRS))] += len;
      arc += len;
    }
    lens.push(arc);
    arcTotal += arc;
  }
  if (arcTotal > 0) for (let i = 0; i < DIRS; i++) direction[i] /= arcTotal;

  // centroid of all samples, in [0,1] of the bounding box
  let cx = 0, cy = 0, counted = 0;
  for (const s of ss) for (const p of s) {
    if (!finite2(p)) continue;
    cx += nx(p[0]); cy += ny(p[1]); counted++;
  }
  cx /= counted; cy /= counted;

  // where strokes begin and end - a 3x3 occupancy map, independent of order.
  // each stroke contributes 0.5 at its start and 0.5 at its end; the map is
  // normalised by the stroke count, so merge/split change it only mildly.
  const endpoints = new Array(GRID * GRID).fill(0);
  let strokeSeen = 0;
  for (const s of ss) {
    const first = s.find(finite2), last = [...s].reverse().find(finite2);
    if (!first || !last) continue;
    strokeSeen++;
    for (const p of [first, last]) {
      const gx = Math.max(0, Math.min(GRID - 1, Math.floor(nx(p[0]) * GRID)));
      const gy = Math.max(0, Math.min(GRID - 1, Math.floor(ny(p[1]) * GRID)));
      endpoints[gy * GRID + gx] += 0.5;
    }
  }
  if (strokeSeen > 0) for (let i = 0; i < endpoints.length; i++) endpoints[i] /= strokeSeen;

  // sorted relative stroke lengths (order-independent, split-tolerant), padded
  const lengths = lens.map(l => arcTotal > 0 ? l / arcTotal : 0).sort((a, b) => a - b).slice(0, MAX_LEN);
  while (lengths.length < MAX_LEN) lengths.push(0);

  // total turning per sample - simplified implicitly by the fixed sample rate
  let turn = 0, turns = 0;
  for (const s of ss) {
    for (let i = 2; i < s.length; i++) {
      if (!finite2(s[i]) || !finite2(s[i - 1]) || !finite2(s[i - 2])) continue;
      let d = Math.atan2(s[i][1] - s[i - 1][1], s[i][0] - s[i - 1][0]) -
        Math.atan2(s[i - 1][1] - s[i - 2][1], s[i - 1][0] - s[i - 2][0]);
      while (d > Math.PI) d -= 2 * Math.PI;
      while (d < -Math.PI) d += 2 * Math.PI;
      turn += Math.abs(d); turns++;
    }
  }

  return {
    strokeCount: strokeSeen,   // reported only - excluded from distance
    pointCount: n,             // reported only - excluded from distance
    aspect: W > 0 && H > 0 ? Math.min(W, H) / L : 0,
    direction,
    centroid: [cx, cy],
    endpoints,
    lengths,
    turningNorm: turns > 0 ? turn / turns / Math.PI : 0,
  };
}

const l1 = (a, b) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
  return s / 2;   // L1 over normalised histograms lands in [0,1]
};

/** Distance between two structure vectors, in [0,1]. Higher = more different. */
function structureDistance(a, b) {
  if (!a || !b) return 1;
  let d = 0;
  d += CH.direction * l1(a.direction, b.direction);
  d += CH.endpoints * l1(a.endpoints, b.endpoints);
  d += CH.lengths * l1(a.lengths, b.lengths);
  d += CH.centroid * Math.min(1, Math.hypot(a.centroid[0] - b.centroid[0], a.centroid[1] - b.centroid[1]) / Math.SQRT2);
  d += CH.aspect * Math.abs(a.aspect - b.aspect);
  d += CH.turning * Math.min(1, Math.abs(a.turningNorm - b.turningNorm));
  return Math.max(0, Math.min(1, d));
}

// template structures are computed once and cached - templates never change
const tCache = {};
function templateStructure(char) {
  return tCache[char] || (tCache[char] = extractStructureFeatures(STROKE_TPL[char]));
}

/**
 * scoreMultiFeature(prepared, char, options, basePrecomputed) -> { char, distance, feature, template }
 * Same field names as recog.js's internal scoreCandidate, so judge() and the
 * public wrappers can consume either scorer interchangeably.
 *
 * options: { structWeight, fineWeight, useStructure, useFine }.
 * basePrecomputed: an already-computed scoreCandidate(prepared, char) result -
 * rankPreparedMulti passes one in to avoid scoring the coarse map twice.
 */
function scoreMultiFeature(prepared, char, options = {}, basePrecomputed = null) {
  const base = basePrecomputed || I.scoreCandidate(prepared, char);   // unchanged coarse-map distance
  const useStructure = options.useStructure !== false;
  const useFine = options.useFine !== false;

  let distance = base.distance;
  if (useStructure) {
    const q = prepared._structure || (prepared._structure = extractStructureFeatures(prepared.strokes));
    const sd = structureDistance(q, templateStructure(char));
    distance *= 1 + (options.structWeight == null ? STRUCT_WEIGHT : options.structWeight) * sd;
    base.structureDistance = sd;
  }

  // Promote the dakuten / handakuten discrimination into the ranking. The old
  // rankKana never consulted the fine map; verify() only used it as a veto.
  // A positive lean means the ink resembles the twin more than this candidate.
  if (useFine && RECOG.VOICE[char]) {
    const fine = prepared.features.fine;   // lazy + cached by prepareInk
    for (const twin of RECOG.VOICE[char]) {
      if (!STROKE_TPL[twin]) continue;
      const lean = I.voiceLean(fine, char, twin);
      if (Number.isFinite(lean) && lean > 0)
        distance += (options.fineWeight == null ? FINE_WEIGHT : options.fineWeight) * lean;
    }
  }

  return base;
}

// candidate ranking with the new scorer; tie order matches recog.js exactly.
//
// TWO-STAGE ranking ("compute the finer features only when they can matter"):
// stage 1 scores the whole pool on the cheap coarse map alone; stage 2 applies
// the structure/fine refinements to the STAGE2_TOP leaders only. Both
// refinements never DECREASE a distance (structure is a multiplicative factor
// >= 1, the fine term is additive >= 0), so an entry whose coarse distance
// trails the leaders can never win by being refined - refining the tail is
// pure waste, and it was the dominant cost (~130 voiceLean calls per box).
// The full ranking is still returned, so judge()'s gates always see every
// candidate; only the expensive channels are scoped down.
const STAGE2_TOP = 40;

function rankPreparedMulti(prepared, options = {}) {
  const pool = I.getCandidatePool(options.script == null ? 'all' : options.script);
  const stage2Top = options.stage2Top == null ? STAGE2_TOP : options.stage2Top;
  const coarse = pool
    .map((c, i) => { const s = I.scoreCandidate(prepared, c); s.order = i; return s; })
    .sort((a, b) => a.distance - b.distance || a.order - b.order);
  const head = coarse.slice(0, Math.min(stage2Top, coarse.length));
  for (let i = 0; i < head.length; i++)
    scoreMultiFeature(prepared, head[i].char, options, head[i]);
  const ranked = coarse
    .sort((a, b) => a.distance - b.distance || a.order - b.order);
  const topK = options.topK == null ? ranked.length : options.topK;
  return ranked.slice(0, topK);
}

const publicCandidate = s => {
  const m = I.metaOf(s.char);
  return { char: s.char, distance: s.distance, shapeGroup: m.shapeGroup, script: m.script };
};

/** Drop-in counterpart of rankKana - identical return shape. */
function rankKanaMulti(raw, { topK = 5, script = 'all', ...scorer } = {}) {
  if (!Number.isInteger(topK) || topK < 1)
    throw new RangeError(`topK must be a positive integer, got ${topK}`);
  const prepared = RECOG.prepareInk(raw);
  if (!prepared) return { ok: false, recognized: null, candidates: [], margin: null, reason: 'empty' };
  const ranked = rankPreparedMulti(prepared, { topK, script, ...scorer });
  return {
    ok: true,
    recognized: ranked[0].char,
    candidates: ranked.map(publicCandidate),
    margin: ranked.length >= 2 ? ranked[1].distance - ranked[0].distance : null,
    reason: null,
  };
}

/** Drop-in counterpart of verifyKana - identical return shape, identical gates. */
function verifyKanaMulti(raw, expected, { topK = 5, script = 'all', ...scorer } = {}) {
  if (!Number.isInteger(topK) || topK < 1)
    throw new RangeError(`topK must be a positive integer, got ${topK}`);
  const prepared = RECOG.prepareInk(raw);
  if (!prepared)
    return { ok: false, expected, recognized: null, d: null, margin: null, looksLike: null, reason: 'empty', candidates: [] };
  const ranked = rankPreparedMulti(prepared, { script, ...scorer });
  const base = I.judge(ranked, prepared, expected);
  const candidates = ranked.slice(0, topK).map(publicCandidate);
  return {
    ok: base.ok,
    expected,
    recognized: ranked[0].char,
    d: base.d != null ? base.d : null,
    margin: candidates.length >= 2 ? candidates[1].distance - candidates[0].distance : null,
    looksLike: base.looksLike != null ? base.looksLike : null,
    reason: base.reason != null ? base.reason : null,
    candidates,
  };
}

const api = {
  extractStructureFeatures, structureDistance, scoreMultiFeature,
  rankPreparedMulti, rankKanaMulti, verifyKanaMulti,
  STRUCT_WEIGHT, FINE_WEIGHT, CH,
  metaOf: I.metaOf,
};
if (typeof module !== 'undefined') module.exports = api;
if (typeof window !== 'undefined') window.KanaMultiFeat = api;

})();
