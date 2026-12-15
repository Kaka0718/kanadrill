// Evaluate the (untouched) recognition pipeline over the datasets/ store and
// emit a reproducible report + per-record predictions.
//
// Usage:
//   node tools/evaluate-recognition.js [--datasets-dir datasets] [--seed 42]
//        [--eval-fraction 0.5] [--imposter-k 3] [--out reports/<name>.json]
//
// Guarantees:
//   - the train/eval split is writer-disjoint and asserted twice; one writer
//     can never contribute to both pools
//   - real and synthetic data are scored and reported separately; the report
//     contains no combined accuracy, so synthetic numbers can never pose as
//     real-world human accuracy
//   - for a fixed seed and unchanged datasets, every report field except
//     meta (timestamp/node/duration) and latency numbers regenerates identically

const fs = require('fs');
const path = require('path');
const { loadStore } = require('./lib/store.js');
const { runEvaluation, renderMarkdown, renderCsv, renderLongCsv } = require('./lib/eval-core.js');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) out[a.slice(2)] = argv[++i];
  }
  return out;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const datasetsDir = args['datasets-dir'] || 'datasets';
  const seed = Number(args.seed ?? 42);
  const evalFraction = Number(args['eval-fraction'] ?? 0.5);
  const imposterK = Number(args['imposter-k'] ?? 3);
  const algorithm = args.algorithm || 'legacy';

  const command = `node tools/evaluate-recognition.js --datasets-dir ${datasetsDir} --seed ${seed} --eval-fraction ${evalFraction} --imposter-k ${imposterK} --algorithm ${algorithm}`;

  const store = loadStore(datasetsDir);
  let report;
  try {
    report = runEvaluation(store, { seed, evalFraction, imposterK, algorithm, command });
  } catch (e) {
    console.error('EVALUATION REFUSED: ' + e.message);
    process.exit(1);
  }

  const totalRecords = report.dataset.real.records + report.dataset.synthetic.records;
  if (!totalRecords) {
    console.error('no records found under ' + datasetsDir + '/ - import data first (tools/import-dataset.js)');
    process.exit(1);
  }

  const out = args.out || `reports/eval-${new Date().toISOString().slice(0, 10)}-s${seed}.json`;
  fs.mkdirSync(path.dirname(out), { recursive: true });

  const { _predictions, ...clean } = report;
  fs.writeFileSync(out, JSON.stringify(clean, null, 2) + '\n');
  const predPath = out.replace(/\.json$/, '') + '.predictions.json';
  fs.writeFileSync(predPath, JSON.stringify({ report: out, seed, predictions: _predictions }, null, 2) + '\n');

  // confusion matrices ship as standalone files too, next to the report
  for (const set of ['real', 'synthetic']) {
    const cm = report.confusion[set];
    if (!cm) continue;
    const fake = { chars: cm.chars, matrix: cm.matrix };
    fs.writeFileSync(out.replace(/\.json$/, '') + `.confusion-${set}.md`, renderMarkdown(fake));
    fs.writeFileSync(out.replace(/\.json$/, '') + `.confusion-${set}.csv`, renderCsv(fake));
    fs.writeFileSync(out.replace(/\.json$/, '') + `.confusion-${set}-long.csv`, renderLongCsv(fake));
  }

  console.log(`report: ${out}`);
  console.log(`predictions: ${predPath}`);
  for (const set of ['real', 'synthetic']) {
    const h = report.headline[set];
    if (!h) { console.log(`[${set}] no records - not reported`); continue; }
    console.log(`[${set}] records=${h.records}  Top-1=${(h.top1Accuracy * 100).toFixed(2)}%  Top-3=${(h.top3Accuracy * 100).toFixed(2)}%  ` +
      `Macro-F1=${h.macroF1}  FAR=${h.far}  FRR=${h.frr}  P95=${h.p95LatencyMs}ms`);
  }
  console.log(`split: ${report.split.trainWriters.length} train writer(s) held out, ${report.split.evalWriters.length} scored (seed ${seed}, writer-disjoint)`);
  if (algorithm === 'both') {
    for (const set of ['real', 'synthetic']) {
      const ab = report.sections[set] && report.sections[set].ab;
      if (!ab) continue;
      const pct = x => x == null ? '-' : (x >= 0 ? '+' : '') + (x * 100).toFixed(2) + 'pp';
      console.log(`[ab:${set}] multi vs legacy: Top-1 ${pct(ab.delta.top1Accuracy)}  Top-3 ${pct(ab.delta.top3Accuracy)}  ` +
        `Macro-F1 ${pct(ab.delta.macroF1)}  nonRegression(top1, top3) = ${ab.nonRegression.top1}, ${ab.nonRegression.top3}`);
    }
  }
}

if (require.main === module) main();
