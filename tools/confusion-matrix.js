// Render a confusion matrix from an evaluation's predictions file.
//
// Usage:
//   node tools/confusion-matrix.js --in reports/x.predictions.json
//        [--set real|synthetic] [--format md|csv|long] [--out <file>]
//
// The matrix uses the strict top-1 character (expected vs recognized); empty-ink
// records are excluded and reported in the footer. Without --out the result is
// printed to stdout.

const fs = require('fs');
const { buildConfusionMatrix, renderMarkdown, renderCsv, renderLongCsv } = require('./lib/eval-core.js');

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
  if (!args.in) {
    console.error('usage: node tools/confusion-matrix.js --in <predictions.json> [--set real|synthetic] [--format md|csv|long] [--out <file>]');
    process.exit(2);
  }
  const data = JSON.parse(fs.readFileSync(args.in, 'utf8'));
  const set = args.set || 'real';
  const preds = (data.predictions || []).filter(p => p.set === set);
  if (!preds.length && (data.predictions || []).length) {
    console.error(`no predictions for set "${set}" in ${args.in} (available: ${[...new Set(data.predictions.map(p => p.set))].join(', ')})`);
    process.exit(1);
  }
  if (!(data.predictions || []).length) {
    console.error(`no predictions in ${args.in}`);
    process.exit(1);
  }

  const cm = buildConfusionMatrix(preds);
  const format = args.format || 'md';
  const render = { md: renderMarkdown, csv: renderCsv, long: renderLongCsv }[format];
  if (!render) {
    console.error(`--format must be md, csv or long (got "${format}")`);
    process.exit(2);
  }
  const text = render(cm);

  if (args.out) {
    fs.writeFileSync(args.out, text);
    console.log(`wrote ${args.out} (${cm.scored} scored records, ${cm.chars.length} classes, ${cm.emptyInk} empty-ink excluded)`);
    if (cm.topConfusions.length)
      console.log('top confusions: ' + cm.topConfusions.slice(0, 8).map(t => `${t.pair}×${t.count}`).join('  '));
  } else {
    console.log(`# confusion matrix (${set}) - ${cm.scored} scored records, ${cm.chars.length} classes, ${cm.emptyInk} empty-ink excluded`);
    if (cm.topConfusions.length)
      console.log('# top confusions: ' + cm.topConfusions.slice(0, 8).map(t => `${t.pair}×${t.count}`).join('  '));
    process.stdout.write(text);
  }
}

if (require.main === module) main();
