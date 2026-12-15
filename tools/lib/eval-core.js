// Evaluation core for the round-2 tooling: writer-disjoint splitting, per-record
// scoring against recog.js (unmodified), metric aggregation and confusion matrix
// construction. The CLI lives in tools/evaluate-recognition.js; tests call these
// functions directly.
//
// Contract honoured here:
//   - train and eval pools are disjoint BY WRITER, checked twice (split level and
//     record level), so no writer ever appears in both
//   - real and synthetic data are scored separately and never merged into one
//     headline number
//   - everything except wall-clock latency and report meta is deterministic for
//     a given seed, so reports can be regenerated and diffed

const { verifyKana } = require('../../recog.js');
const { verifyKanaMulti } = require('../../multifeat.js');
const STROKES = require('../../strokes.js');
const { sameShape, scriptOf, sha256, HIRA, KATA, COMMON, BIG } = require('./schema.js');

// A/B algorithm registry. Both scorers share prepareInk, templates and judge;
// only the ranking score differs, which is what makes the comparison meaningful.
const SCORERS = { legacy: verifyKana, multi: verifyKanaMulti };

// small seedable PRNG - deterministic splits and imposter picks
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// the candidate pool for one script, mirroring recog.js's getCandidatePool
// ('common' characters - the long-vowel mark - ride in both pools)
function scriptPool(script) {
  const keys = Object.keys(STROKES);
  if (script === 'all') return keys;
  if (script !== 'hiragana' && script !== 'katakana') throw new RangeError(`unknown script "${script}"`);
  return keys.filter(c => { const s = scriptOf(c); return s === script || s === 'common'; });
}

/**
 * Split writer ids into train/eval pools. Deterministic for a given seed and
 * independent of input order (ids are sorted before shuffling). The eval pool
 * receives round(evalFraction * n) writers.
 */
function splitWriters(writerIds, { seed = 42, evalFraction = 0.5 } = {}) {
  if (!(evalFraction >= 0 && evalFraction <= 1)) throw new RangeError(`evalFraction must be within [0, 1], got ${evalFraction}`);
  const a = [...writerIds].sort();
  const r = mulberry32(seed);
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  const nEval = Math.round(a.length * evalFraction);
  return { train: a.slice(nEval), eval: a.slice(0, nEval) };
}

/** hard assertion: no writer may sit in both pools */
function assertWriterDisjoint(train, evalPool, label = 'split') {
  const t = new Set(train);
  const leak = [...new Set(evalPool)].filter(w => t.has(w));
  if (leak.length) throw new Error(`[${label}] writer leakage: ${leak.join(', ')} present in BOTH train and eval pools`);
}

/** second line of defence: the records actually scored must not be train writers */
function checkNoLeakage(split, records) {
  const t = new Set(split.train);
  const offenders = [...new Set(records.map(r => r.writerId).filter(w => t.has(w)))];
  if (offenders.length)
    throw new Error(`writer leakage into the scored set: ${offenders.join(', ')} are train writers`);
}

// K imposters for one record: same-script pool characters that are not
// shape-equivalent to the expected kana, picked with a record-seeded rng so
// the selection is reproducible
function pickImposters(expected, script, k, rng) {
  const pool = scriptPool(script).filter(c => !sameShape(c, expected));
  const picks = new Set();
  let guard = 0;
  while (picks.size < Math.min(k, pool.length) && guard++ < pool.length * 4)
    picks.add(pool[Math.floor(rng() * pool.length)]);
  return [...picks];
}

/**
 * Score one record against the untouched recog.js pipeline. One verifyKana()
 * call yields the verdict (FRR input), the ranking (Top-1/Top-3 input) and the
 * latency sample; K imposter verifyKana calls yield the false-accept count.
 */
function evaluateOne(rec, { imposterK = 3, rng = mulberry32(1), scorer = verifyKana } = {}) {
  const t0 = performance.now();
  const v = scorer(rec.strokes, rec.expected, { topK: 3, script: rec.script });
  const latencyMs = performance.now() - t0;

  const imposters = pickImposters(rec.expected, rec.script, imposterK, rng)
    .map(ch => ({ expected: ch, accepted: scorer(rec.strokes, ch, { topK: 1, script: rec.script }).ok }));

  return {
    writerId: rec.writerId,
    expected: rec.expected,
    recognized: v.recognized,                 // null when the ink is empty
    ok: v.ok,                                 // the classic verdict: FRR input
    reason: v.reason,                         // 'empty' | 'shape' | 'voice' | null
    top1: v.recognized != null && sameShape(v.recognized, rec.expected),   // shape-equivalence counts
    top3: v.candidates.slice(0, 3).some(c => sameShape(c.char, rec.expected)),
    strictTop1: v.recognized === rec.expected,                             // exact character, matrix / F1 view
    latencyMs,
    imposters,
    falseAccepts: imposters.filter(i => i.accepted).length,
  };
}

/**
 * Aggregate per-record results into the metric block. Top-1/Top-3 use the
 * shape-equivalence rule (a small kana written as its big counterpart is the
 * same kana, matching recog.js's decision semantics); Macro-F1 and the
 * confusion matrix use the strict per-character view.
 */
function summarize(results) {
  const n = results.length;
  if (!n) return null;
  const sortedLat = results.map(r => r.latencyMs).sort((a, b) => a - b);
  const p95 = sortedLat[Math.max(0, Math.ceil(n * 0.95) - 1)];

  const imposterChecks = results.reduce((a, r) => a + r.imposters.length, 0);
  const falseAccepts = results.reduce((a, r) => a + r.falseAccepts, 0);
  const falseRejects = results.filter(r => !r.ok).length;

  // strict per-class precision/recall/F1 over the classes that appear as expected
  const perClass = {};
  let f1sum = 0;
  for (const c of [...new Set(results.map(r => r.expected))].sort()) {
    let tp = 0, fp = 0, fn = 0;
    for (const r of results) {
      if (r.expected === c) r.strictTop1 ? tp++ : fn++;
      else if (r.recognized === c) fp++;
    }
    const precision = tp + fp > 0 ? tp / (tp + fp) : 0;
    const recall = tp + fn > 0 ? tp / (tp + fn) : 0;
    const f1 = precision + recall > 0 ? 2 * precision * recall / (precision + recall) : 0;
    perClass[c] = { tp, fp, fn, precision: round(precision), recall: round(recall), f1: round(f1) };
    f1sum += f1;
  }

  return {
    records: n,
    top1Accuracy: round(results.filter(r => r.top1).length / n),
    top3Accuracy: round(results.filter(r => r.top3).length / n),
    macroF1: round(f1sum / Object.keys(perClass).length),
    far: imposterChecks > 0 ? round(falseAccepts / imposterChecks) : null,
    frr: round(falseRejects / n),
    p95LatencyMs: round(p95),
    falseRejects,
    falseAccepts,
    imposterChecks,
    emptyInk: results.filter(r => r.reason === 'empty').length,
    perClass,
  };
}

const round = x => Number(x.toFixed(4));

// ---- stage-3: per-size and per-confusable-group reporting ------------------

// Groups are explicit membership lists, not Unicode ranges, so a character
// belongs to a group only when the task actually calls it out. OVERLAP is
// intentional: は is both a voiced-pair source and a handakuten source.
const CONFUSABLE_GROUPS = [
  { name: 'dakuten', label: '清音/浊音对', chars: 'かきくけこさしすせそたちつてとはひふへほがぎぐげござじずぜぞだぢづでどばびぶべぼカキクケコサシスセソタチツテトハヒフヘホガギグゲゴザジズゼゾダヂヅデドバビブベボ' },
  { name: 'handakuten', label: '半浊音对', chars: 'はひふへほぱぴぷぺぽハヒフヘホパピプペポ' },
  { name: 'small-large', label: '大小假名', chars: 'あぁいぃうぅえぇおぉつっやゃゆゅよょアァイィウゥエェオォツッヤャュョ' },
  { name: 'shi-tsu-so-n', label: 'シ/ツ/ソ/ン', chars: 'シシツツソソンンシシツツソソンン' },
  { name: 'nu-me', label: 'ぬ/め', chars: 'ぬめ' },
  { name: 're-ne-wa', label: 'れ/ね/わ', chars: 'れねわ' },
];
// dedupe each group's chars (the shi-tsu list repeats for emphasis above)
for (const g of CONFUSABLE_GROUPS) g.chars = [...new Set(g.chars)].join('');

// A group needs this many baseline records before a 10% error-reduction claim
// is statistically meaningful. Below it we report the numbers but refuse to
// certify the target.
const MIN_GROUP_SAMPLES = 20;

const sizeClassOf = ch => BIG[ch] ? 'small' : 'normal';

/**
 * Strict-character statistics for one size class or confusable group.
 * "strict" means an exact character match: っ answered as つ is a miss here,
 * even though the shape-equivalence rule counts it as a hit in the headline.
 * That strictness is exactly what makes small-vs-large measurable at all.
 */
function subgroupStats(results, chars, { shapeOnly = false } = {}) {
  const set = new Set(chars);
  const rs = results.filter(r => set.has(r.expected));
  const n = rs.length;
  const hit = r => shapeOnly ? r.top1 : r.strictTop1;
  const confusions = {};
  for (const r of rs) if (!hit(r) && r.recognized != null) {
    const k = r.expected + '→' + r.recognized;
    confusions[k] = (confusions[k] || 0) + 1;
  }
  return {
    records: n,
    correct: rs.filter(hit).length,
    top1ErrorRate: n ? round(1 - rs.filter(hit).length / n) : null,
    top3ErrorRate: n ? round(1 - rs.filter(r => r.top3).length / n) : null,
    topConfusions: Object.entries(confusions).sort((a, b) => b[1] - a[1]).slice(0, 8)
      .map(([pair, count]) => ({ pair, count })),
  };
}

/** Small / normal kana reported independently, both strict and shape-equivalent. */
function sizeClassStats(results) {
  const out = {};
  for (const cls of ['small', 'normal']) {
    const rs = results.filter(r => sizeClassOf(r.expected) === cls);
    out[cls] = {
      records: rs.length,
      strictTop1ErrorRate: rs.length ? round(1 - rs.filter(r => r.strictTop1).length / rs.length) : null,
      shapeTop1ErrorRate: rs.length ? round(1 - rs.filter(r => r.top1).length / rs.length) : null,
      top3ErrorRate: rs.length ? round(1 - rs.filter(r => r.top3).length / rs.length) : null,
    };
  }
  return out;
}

/**
 * Compare one subgroup across the two algorithms. A 10% relative reduction is
 * only certified when the baseline has enough records AND a non-zero error
 * rate; with zero baseline errors the target is vacuous, and with a tiny
 * baseline a single record swings the percentage.
 */
function compareSubgroup(base, next) {
  const errA = base.top1ErrorRate, errB = next.top1ErrorRate;
  let reduction = null, verdict = 'not-measurable';
  if (errA != null && errB != null) {
    if (errA === 0) verdict = errB === 0 ? 'baseline-perfect' : 'regressed';
    else {
      reduction = round((errA - errB) / errA);
      verdict = next.records < MIN_GROUP_SAMPLES ? 'insufficient-baseline'
        : reduction >= 0.10 ? 'target-met' : 'target-not-met';
    }
  }
  return { baseline: base, candidate: next, relativeReduction: reduction, verdict,
    minSamples: MIN_GROUP_SAMPLES };
}

function buildAbReport(baseResults, nextResults) {
  const a = summarize(baseResults), b = summarize(nextResults);
  const delta = {};
  for (const k of ['top1Accuracy', 'top3Accuracy', 'macroF1'])
    delta[k] = a[k] != null && b[k] != null ? round(b[k] - a[k]) : null;
  return {
    baseline: 'legacy', candidate: 'multi',
    delta,
    nonRegression: {
      top1: delta.top1Accuracy == null || delta.top1Accuracy >= 0,
      top3: delta.top3Accuracy == null || delta.top3Accuracy >= 0,
    },
    sizeClasses: (() => {
      const sa = sizeClassStats(baseResults), sb = sizeClassStats(nextResults);
      const out = {};
      for (const cls of ['small', 'normal'])
        out[cls] = {
          baseline: sa[cls], candidate: sb[cls],
          strictTop1Delta: sa[cls].strictTop1ErrorRate != null && sb[cls].strictTop1ErrorRate != null
            ? round(sb[cls].strictTop1ErrorRate - sa[cls].strictTop1ErrorRate) : null,
        };
      return out;
    })(),
    confusableGroups: CONFUSABLE_GROUPS.map(g => ({
      name: g.name, label: g.label, chars: g.chars,
      ...compareSubgroup(
        subgroupStats(baseResults, g.chars),
        subgroupStats(nextResults, g.chars)),
    })),
  };
}

/**
 * Confusion matrix over per-record results (strict top-1 character). Rows are
 * expected, columns are predicted; only characters that actually appear are
 * included, in code-point order. Empty-ink records (recognized = null) are
 * counted separately and left out of the matrix.
 */
function buildConfusionMatrix(results) {
  const scored = results.filter(r => r.recognized != null);
  const chars = [...new Set(scored.flatMap(r => [r.expected, r.recognized]))].sort();
  const idx = new Map(chars.map((c, i) => [c, i]));
  const matrix = chars.map(() => chars.map(() => 0));
  for (const r of scored) matrix[idx.get(r.expected)][idx.get(r.recognized)]++;

  // the pairs that matter: expected and predicted are genuinely different shapes
  const confusions = new Map();
  for (const r of scored)
    if (!sameShape(r.expected, r.recognized))
      confusions.set(r.expected + '→' + r.recognized, (confusions.get(r.expected + '→' + r.recognized) || 0) + 1);
  const topConfusions = [...confusions.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20)
    .map(([pair, count]) => ({ pair, count }));

  const emptyInk = results.length - scored.length;
  return { chars, matrix, topConfusions, emptyInk, scored: scored.length };
}

/** markdown rendering of a confusion matrix */
function renderMarkdown(cm) {
  if (!cm.chars.length) return '_(no scored records)_\n';
  const head = `| expected \\ predicted | ${cm.chars.join(' | ')} |`;
  const rule = `|${Array(cm.chars.length + 2).fill('---').join('|')}|`;
  const rows = cm.chars.map((e, i) => `| **${e}** | ${cm.matrix[i].join(' | ')} |`);
  return [head, rule, ...rows].join('\n') + '\n';
}

/** CSV rendering: square matrix, first cell "expected\\predicted" */
function renderCsv(cm) {
  const esc = v => `"${String(v).replace(/"/g, '""')}"`;
  const lines = [cm.chars.map(c => esc(c)).join(',')];
  cm.matrix.forEach((row, i) => lines.push(esc(cm.chars[i]) + ',' + row.join(',')));
  return lines.join('\n') + '\n';
}

/** long-form CSV: one row per non-zero cell - handy for pivoting */
function renderLongCsv(cm) {
  const lines = ['expected,predicted,count'];
  cm.chars.forEach((e, i) => cm.chars.forEach((p, j) => {
    if (cm.matrix[i][j] > 0) lines.push(`${e},${p},${cm.matrix[i][j]}`);
  }));
  return lines.join('\n') + '\n';
}

// fingerprint over the exact records scored, so a regenerated report can prove
// it was produced from the same data
function datasetFingerprint(records) {
  const canon = records.map(r => JSON.stringify([r.writerId, r.expected, r.script, r.strokes])).sort();
  return sha256(canon.join('\n'));
}

const NOTE_REAL = 'Metrics over REAL human handwriting collected under datasets/README.md rules.';
const NOTE_SYNTH = 'SYNTHETIC data only: generated distortions of the KanjiVG templates. ' +
  'These numbers describe the test harness, NOT real-world human accuracy - never quote them as such.';
const NOTE_SPLIT = 'trainWriters are held out of this report on purpose (writer-disjoint split); ' +
  'they stay available for future algorithm work. Only evalWriters are scored here.';
const NOTE_COMBINE = 'Real and synthetic sections are never merged into a combined accuracy - a mixed ' +
  'number would overstate real-world performance.';
const NOTE_TWO_VIEWS = 'Top-1/Top-3 use the shape-equivalence view (a small kana written as its big ' +
  'counterpart is the same kana, matching recog.js); Macro-F1 and the confusion matrix use the exact ' +
  'character view, so っ written as つ counts there - the two numbers answer different questions.';

/**
 * Full evaluation over a loaded store: split by writer, score the eval pool
 * per set, aggregate, build confusion matrices. Throws on any writer leakage.
 * Returns the report object; meta.generatedAt is the only non-deterministic
 * field (plus machine-dependent latency numbers).
 */
function runEvaluation(store, { seed = 42, evalFraction = 0.5, imposterK = 3, command = '', now = new Date().toISOString(), warmup = true, algorithm = 'legacy' } = {}) {
  if (!['legacy', 'multi', 'both'].includes(algorithm))
    throw new RangeError(`algorithm must be one of legacy, multi, both, got "${algorithm}"`);
  const t0 = performance.now();

  // the store must be clean before anything is scored
  if (store.errors.length)
    throw new Error(`dataset store has ${store.errors.length} problem(s) - fix them before evaluating:\n  ` + store.errors.join('\n  '));

  // one writer -> one set, already enforced by loadStore; collect all records
  const all = [];
  for (const file of store.files) for (const rec of file.records) all.push({ set: file.set, ...rec });

  // STRATIFIED writer split: each set is split independently (seeded per set),
  // so the eval pool always carries a proportional slice of BOTH real and
  // synthetic writers - a plain global shuffle could hand every eval slot to
  // one set and leave the other section empty for some seeds
  const bySet = { real: [], synthetic: [] };
  for (const [w, v] of store.writers) bySet[v.set].push(w);
  const split = { train: [], eval: [] };
  ['real', 'synthetic'].forEach((set, i) => {
    if (!bySet[set].length) return;
    const s = splitWriters(bySet[set], { seed: (seed + i * 7919) >>> 0, evalFraction });
    split.train.push(...s.train);
    split.eval.push(...s.eval);
  });
  assertWriterDisjoint(split.train, split.eval, 'writer split');

  const evalRecords = all.filter(r => split.eval.includes(r.writerId));
  checkNoLeakage(split, evalRecords);

  // JIT warm-up on a clean template so the first timed call is not cold
  if (warmup && evalRecords.length) verifyKana(STROKES['あ'], 'あ', { topK: 3 });

  const sections = {}, confusion = {};
  const predictions = [];
  for (const set of ['real', 'synthetic']) {
    const recs = evalRecords.filter(r => r.set === set);
    if (!recs.length) {
      sections[set] = { available: false, metrics: null, note: set === 'real' ? NOTE_REAL : NOTE_SYNTH };
      confusion[set] = null;
      continue;
    }
    const results = [], multiResults = [];
    recs.forEach((rec, i) => {
      const rng = mulberry32(((seed ^ 0x5bf03635) + i * 7919 + [...rec.writerId].reduce((a, c) => a + c.charCodeAt(0), 0)) >>> 0);
      const legacy = evaluateOne(rec, { imposterK, rng, scorer: SCORERS.legacy });
      let chosen, alt = null;
      if (algorithm === 'multi') chosen = evaluateOne(rec, { imposterK, rng, scorer: SCORERS.multi });
      else if (algorithm === 'both') {
        alt = evaluateOne(rec, { imposterK, rng, scorer: SCORERS.multi });
        chosen = legacy;   // headline stays legacy; the candidate lives under ab
      } else chosen = legacy;
      const out = { set, algorithm, ...chosen };
      if (alt) { out.multi = alt; multiResults.push(alt); }
      predictions.push(out);
      results.push(out);
      if (algorithm === 'multi') multiResults.push(out);
    });
    sections[set] = { available: true, metrics: summarize(results), note: set === 'real' ? NOTE_REAL : NOTE_SYNTH };
    const cm = buildConfusionMatrix(results);
    confusion[set] = { available: true, chars: cm.chars, matrix: cm.matrix, topConfusions: cm.topConfusions, emptyInk: cm.emptyInk, scored: cm.scored, markdown: renderMarkdown(cm) };
    if (algorithm === 'both') {
      sections[set].ab = buildAbReport(results, multiResults);
      const cm2 = buildConfusionMatrix(multiResults);
      confusion[set].multi = { chars: cm2.chars, matrix: cm2.matrix, topConfusions: cm2.topConfusions, markdown: renderMarkdown(cm2) };
    }
  }

  const metricsTable = set => {
    const m = sections[set].metrics;
    return m ? { records: m.records, top1Accuracy: m.top1Accuracy, top3Accuracy: m.top3Accuracy, macroF1: m.macroF1, far: m.far, frr: m.frr, p95LatencyMs: m.p95LatencyMs } : null;
  };

  return {
    formatVersion: 1,
    report: 'evaluate-recognition',
    reproducibility: {
      seed, evalFraction, imposterK, command,
      datasetFingerprint: datasetFingerprint(evalRecords),
      scoredRecords: evalRecords.length,
      // determinism: everything above plus the sections reproduce byte-for-byte
      // except meta (and latency numbers, which are machine-dependent by nature)
    },
    dataset: {
      real: { writers: [...store.writers].filter(([, v]) => v.set === 'real').length, records: all.filter(r => r.set === 'real').length },
      synthetic: { writers: [...store.writers].filter(([, v]) => v.set === 'synthetic').length, records: all.filter(r => r.set === 'synthetic').length },
    },
    split: { mode: 'writer-disjoint', trainWriters: split.train, evalWriters: split.eval },
    sections,
    headline: { real: metricsTable('real'), synthetic: metricsTable('synthetic') },
    confusion,
    notes: [NOTE_SPLIT, NOTE_COMBINE, NOTE_TWO_VIEWS, NOTE_SYNTH],
    meta: { generatedAt: now, node: process.version, durationMs: round(performance.now() - t0) },
    _predictions: predictions,
  };
}

module.exports = {
  mulberry32, scriptPool, splitWriters, assertWriterDisjoint, checkNoLeakage,
  pickImposters, evaluateOne, summarize, buildConfusionMatrix,
  renderMarkdown, renderCsv, renderLongCsv, datasetFingerprint, runEvaluation,
  NOTE_REAL, NOTE_SYNTH, NOTE_SPLIT, NOTE_COMBINE, NOTE_TWO_VIEWS,
};
