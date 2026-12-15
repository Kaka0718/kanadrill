const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const STROKES = require('../strokes.js');
const { scriptOf } = require('../tools/lib/schema.js');
const { makeWriter, makeRecord } = require('../tools/lib/synthetic-writer.js');
const { loadStore } = require('../tools/lib/store.js');
const core = require('../tools/lib/eval-core.js');

// ---- fixtures -----------------------------------------------------------

// build a temporary datasets/ tree with real + synthetic writers
function seedDataset({ real = 2, synthetic = 2, chars = 8, seed = 100 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kd-eval-'));
  const writers = { real: [], synthetic: [] };
  let s = seed;
  for (const set of ['real', 'synthetic']) {
    const n = set === 'real' ? real : synthetic;
    for (let i = 0; i < n; i++) {
      const w = makeWriter({ STROKES, scriptOf, count: chars, seed: s++, source: set });
      const f = path.join(dir, set);
      fs.mkdirSync(f, { recursive: true });
      fs.writeFileSync(path.join(f, `${w.writerId}.json`), JSON.stringify(w));
      writers[set].push(w.writerId);
    }
  }
  return { dir, writers };
}

// everything that legitimately varies between two runs of the SAME data:
// wall-clock meta and machine-dependent latency samples
const stripVolatile = report => {
  const r = JSON.parse(JSON.stringify(report));
  delete r.meta;
  delete r.reproducibility.command;
  for (const set of ['real', 'synthetic']) {
    if (r.sections[set]?.metrics) delete r.sections[set].metrics.p95LatencyMs;
    if (r.headline?.[set]) delete r.headline[set].p95LatencyMs;
    if (r.confusion[set]?.markdown) delete r.confusion[set].markdown;
  }
  for (const p of r._predictions) delete p.latencyMs;
  return r;
};

// a deterministic random walk - a scribble, the same construction the recog
// tests use, so the ink is guaranteed to be refused as 'shape'
function scribble(seed, n = 60, step = 22) {
  const r = core.mulberry32(seed);
  const p = [[50, 50]];
  for (let i = 1; i < n; i++) p.push([p[i - 1][0] + (r() - 0.5) * step, p[i - 1][1] + (r() - 0.5) * step]);
  return [p];
}

// ---- split ---------------------------------------------------------------

test('the writer split is deterministic, disjoint and covers everyone', () => {
  const ids = ['w-01', 'w-02', 'w-03', 'w-04', 'w-05', 'w-06', 'w-07', 'w-08', 'w-09', 'w-0a'];
  const a = core.splitWriters(ids, { seed: 42, evalFraction: 0.5 });
  const b = core.splitWriters([...ids].reverse(), { seed: 42, evalFraction: 0.5 });   // order must not matter
  assert.deepEqual(a, b);
  assert.deepEqual([...a.train, ...a.eval].sort(), [...ids].sort());
  assert.equal(new Set([...a.train, ...a.eval]).size, ids.length);
  assert.equal(a.eval.length, 5);

  // the ratio tracks evalFraction
  assert.equal(core.splitWriters(ids, { seed: 7, evalFraction: 0.2 }).eval.length, 2);
  assert.equal(core.splitWriters(ids, { seed: 7, evalFraction: 0.8 }).eval.length, 8);

  // a different seed reshuffles the pools
  const c = core.splitWriters(ids, { seed: 43, evalFraction: 0.5 });
  assert.ok(JSON.stringify(a.eval) !== JSON.stringify(c.eval) || JSON.stringify(a.train) !== JSON.stringify(c.train));

  // fraction out of range throws
  assert.throws(() => core.splitWriters(ids, { evalFraction: 1.5 }), RangeError);
});

test('leakage checks fire the moment a writer straddles both pools', () => {
  const split = { train: ['w-1', 'w-2', 'w-3'], eval: ['w-3', 'w-4'] };
  assert.throws(() => core.assertWriterDisjoint(split.train, split.eval), /w-3/);

  const cleanSplit = { train: ['w-1', 'w-2'], eval: ['w-3', 'w-4'] };
  core.assertWriterDisjoint(cleanSplit.train, cleanSplit.eval);   // must not throw

  // a scored record belonging to a train writer is leakage, even when the
  // split itself is disjoint - this catches a broken eval-record selection
  const records = [
    { writerId: 'w-1', expected: 'あ', script: 'hiragana', strokes: STROKES['あ'] },
  ];
  assert.throws(() => core.checkNoLeakage(cleanSplit, records), /w-1/);
});

// ---- per-record scoring --------------------------------------------------

test('clean ink scores Top-1 with zero false rejects and zero false accepts', () => {
  const rng = core.mulberry32(1);
  const rec = { writerId: 'w-aaaabbbb', expected: 'あ', script: 'hiragana', strokes: STROKES['あ'] };
  const out = core.evaluateOne(rec, { imposterK: 5, rng });
  assert.equal(out.ok, true);
  assert.equal(out.top1, true);
  assert.equal(out.top3, true);
  assert.equal(out.strictTop1, true);
  assert.equal(out.falseAccepts, 0);
  assert.ok(out.imposters.length === 5);
  assert.ok(out.latencyMs >= 0);

  const m = core.summarize([out]);
  assert.equal(m.top1Accuracy, 1);
  assert.equal(m.top3Accuracy, 1);
  assert.equal(m.macroF1, 1);
  assert.equal(m.frr, 0);
  assert.equal(m.far, 0);
  assert.equal(m.emptyInk, 0);
});

test('refused ink drives FRR to 1 and Top-1 to 0', () => {
  const rng = core.mulberry32(2);
  const rec = { writerId: 'w-ccccdddd', expected: 'あ', script: 'hiragana', strokes: scribble(5) };
  const out = core.evaluateOne(rec, { imposterK: 3, rng });
  assert.equal(out.ok, false);
  assert.equal(out.top1, false, 'a scribble must not read as あ');

  const m = core.summarize([out]);
  assert.equal(m.frr, 1);
  assert.equal(m.top1Accuracy, 0);
});

test('imposter picks are reproducible and never shape-equivalent rivals', () => {
  const rngA = core.mulberry32(9), rngB = core.mulberry32(9);
  const a = core.pickImposters('か', 'hiragana', 4, rngA);
  const b = core.pickImposters('か', 'hiragana', 4, rngB);
  assert.deepEqual(a, b);
  assert.ok(a.length > 0);
  // the expected kana itself and its shape-equivalent small twin may never be
  // picked as imposters - that would count honest answers as false accepts
  const picks = core.pickImposters('つ', 'hiragana', 30, core.mulberry32(9));
  assert.ok(!picks.includes('つ'));
  assert.ok(!picks.includes('っ'), 'the small kana twin must not be an imposter');
});

// ---- confusion matrix ----------------------------------------------------

test('the confusion matrix counts what actually happened', () => {
  const results = [
    { expected: 'あ', recognized: 'あ', reason: null },
    { expected: 'あ', recognized: 'お', reason: 'shape' },
    { expected: 'あ', recognized: null, reason: 'empty' },
    { expected: 'お', recognized: 'あ', reason: 'shape' },
    { expected: 'き', recognized: 'き', reason: null },
  ].map(r => ({ ...r }));
  const cm = core.buildConfusionMatrix(results);
  assert.deepEqual(cm.chars, ['あ', 'お', 'き']);   // code-point order (お U+304A < き U+304D)
  const i = Object.fromEntries(cm.chars.map((c, j) => [c, j]));
  assert.equal(cm.matrix[i['あ']][i['あ']], 1);
  assert.equal(cm.matrix[i['あ']][i['お']], 1);
  assert.equal(cm.matrix[i['お']][i['あ']], 1);
  assert.equal(cm.matrix[i['き']][i['き']], 1);
  assert.equal(cm.emptyInk, 1);   // null predictions stay out of the matrix
  assert.deepEqual(cm.topConfusions.map(t => t.pair), ['あ→お', 'お→あ']);

  const md = core.renderMarkdown(cm);
  assert.ok(md.includes('expected \\ predicted'));
  assert.ok(md.includes('**お**'));
  const csv = core.renderCsv(cm);
  assert.equal(csv.split('\n').length, cm.chars.length + 2);   // header + rows + trailing
  const long = core.renderLongCsv(cm);
  assert.ok(long.startsWith('expected,predicted,count'));
  assert.ok(long.includes('あ,お,1'));
});

// ---- end-to-end evaluation ----------------------------------------------

test('a full evaluation splits by writer, reports per set, and never mixes them', () => {
  const { dir } = seedDataset({ real: 2, synthetic: 2, chars: 6 });
  const store = loadStore(dir);
  assert.equal(store.errors.length, 0, store.errors.join('; '));

  const report = core.runEvaluation(store, { seed: 42, evalFraction: 0.5, imposterK: 2, command: 'test', now: '2026-12-14T22:00:00Z' });

  // both sets present, reported separately
  assert.equal(report.sections.real.available, true);
  assert.equal(report.sections.synthetic.available, true);
  for (const set of ['real', 'synthetic']) {
    const m = report.sections[set].metrics;
    assert.equal(m.records, 6);   // 2 writers x 6 chars, one writer per side in eval
    for (const k of ['top1Accuracy', 'top3Accuracy', 'macroF1', 'far', 'frr', 'p95LatencyMs'])
      assert.ok(m[k] !== undefined && m[k] !== null, `${set}.${k} missing`);
    assert.ok(m.top1Accuracy >= 0 && m.top1Accuracy <= 1);
    assert.ok(m.far >= 0 && m.far <= 1);
  }

  // the split is writer-disjoint and fully listed in the report
  const { trainWriters, evalWriters } = report.split;
  assert.equal(trainWriters.length, 2);
  assert.equal(evalWriters.length, 2);
  assert.equal(new Set([...trainWriters, ...evalWriters]).size, 4);
  core.assertWriterDisjoint(trainWriters, evalWriters, 'report split');
  // every scored record belongs to an eval writer only
  for (const p of report._predictions)
    assert.ok(evalWriters.includes(p.writerId), `prediction from train writer ${p.writerId}`);

  // the anti-masquerade notes are on the report itself
  assert.ok(report.notes.some(n => n.includes('NOT real-world human accuracy')));
  assert.ok(report.notes.some(n => n.includes('never merged')));
  assert.ok(report.sections.synthetic.note.includes('NOT real-world human accuracy'));
  assert.ok(report.sections.real.note.includes('REAL human handwriting'));

  // reproducibility block carries the fingerprint of the exact scored data
  assert.ok(report.reproducibility.datasetFingerprint.length === 64);
  assert.equal(report.reproducibility.scoredRecords, 12);
});

test('the same seed over the same data reproduces the report exactly (bar wall clock and latency)', () => {
  const { dir } = seedDataset({ seed: 500, chars: 6 });
  const store = loadStore(dir);
  const a = core.runEvaluation(store, { seed: 7, evalFraction: 0.5, imposterK: 2, command: 'test', now: '2026-12-14T10:00:00Z' });
  const b = core.runEvaluation(store, { seed: 7, evalFraction: 0.5, imposterK: 2, command: 'test', now: '2026-12-14T11:00:00Z' });

  // a different generatedAt must be the ONLY free variable
  assert.notEqual(a.meta.generatedAt, b.meta.generatedAt);
  assert.deepEqual(stripVolatile(a), stripVolatile(b));
});

test('a different seed changes the split but still keeps it disjoint', () => {
  const { dir } = seedDataset({ seed: 900, real: 6, synthetic: 6, chars: 4 });
  const store = loadStore(dir);
  const r1 = core.runEvaluation(store, { seed: 1, evalFraction: 0.5, imposterK: 1, command: 't', now: '2026-12-14T10:00:00Z' });
  const r2 = core.runEvaluation(store, { seed: 2, evalFraction: 0.5, imposterK: 1, command: 't', now: '2026-12-14T10:00:00Z' });
  core.assertWriterDisjoint(r2.split.trainWriters, r2.split.evalWriters, 'seed 2');
  assert.ok(JSON.stringify(r1.split) !== JSON.stringify(r2.split));
});

test('a store with problems refuses to be evaluated', () => {
  const { dir } = seedDataset({ seed: 300 });
  // a broken record sneaks in
  const f = path.join(dir, 'real', 'w-deadbeef.json');
  fs.writeFileSync(f, JSON.stringify({ formatVersion: 1, writerId: 'w-deadbeef', source: 'real', records: [{ expected: 'あ', script: 'hiragana', strokes: [[[1, 2], [3, 4]]] }] }));
  const store = loadStore(dir);
  assert.ok(store.errors.length > 0);
  assert.throws(() => core.runEvaluation(store, { command: 't' }), /fix them before evaluating/);
});

test('sets without data are reported as unavailable, not faked', () => {
  // synthetic-only store
  const { dir: dirSyn } = seedDataset({ real: 0, synthetic: 2 });
  const rSyn = core.runEvaluation(loadStore(dirSyn), { seed: 5, command: 't', now: '2026-12-14T10:00:00Z' });
  assert.equal(rSyn.sections.real.available, false);
  assert.equal(rSyn.sections.real.metrics, null);
  assert.equal(rSyn.sections.synthetic.available, true);
  assert.equal(rSyn.headline.real, null);

  // real-only store
  const { dir: dirReal } = seedDataset({ real: 2, synthetic: 0 });
  const rReal = core.runEvaluation(loadStore(dirReal), { seed: 5, command: 't', now: '2026-12-14T10:00:00Z' });
  assert.equal(rReal.sections.synthetic.available, false);
  assert.equal(rReal.sections.real.available, true);
});

test('empty ink is counted, never silently dropped', () => {
  // a record whose ink is two coincident points: structurally valid, but
  // prepareInk yields nothing - it must show up in emptyInk and count as a miss
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kd-empty-'));
  fs.mkdirSync(path.join(dir, 'real'), { recursive: true });
  const rec = { writerId: 'w-1111aaaa', expected: 'あ', script: 'hiragana', strokes: [[[50, 50], [50, 50]]], device: 'finger', createdAt: '2026-12-13T00:00:00Z' };
  fs.writeFileSync(path.join(dir, 'real', 'w-1111aaaa.json'),
    JSON.stringify({ formatVersion: 1, writerId: 'w-1111aaaa', source: 'real', records: [rec] }));
  const r = core.runEvaluation(loadStore(dir), { seed: 3, command: 't', now: '2026-12-14T10:00:00Z' });
  const m = r.sections.real.metrics;
  assert.equal(m.records, 1);
  assert.equal(m.emptyInk, 1);
  assert.equal(m.top1Accuracy, 0);
  assert.equal(m.frr, 1);   // an empty verdict is a reject of the claimed character
});

test('the synthetic generator itself is deterministic per seed', () => {
  const a = makeWriter({ STROKES, scriptOf, count: 5, seed: 123, writerId: 'w-1234abcd' });
  const b = makeWriter({ STROKES, scriptOf, count: 5, seed: 123, writerId: 'w-1234abcd' });
  assert.deepEqual(a, b);
  // and every record carries all six mandatory fields
  for (const r of a.records)
    for (const k of ['writerId', 'expected', 'script', 'strokes', 'device', 'createdAt'])
      assert.ok(r[k] !== undefined, `synthetic record missing ${k}`);
});
