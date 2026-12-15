// Generate a synthetic dataset for smoke-testing the evaluation pipeline and
// for the shipped example report. The output is fully deterministic for a
// given seed (same bytes every run) and is marked source: synthetic, so it can
// never be mistaken for real handwriting.
//
// Usage:
//   node tools/gen-synthetic-dataset.js [--out datasets/synthetic]
//        [--writers 6] [--chars-per-writer 24] [--seed 2026]

const path = require('path');
const fs = require('fs');
const STROKES = require('../strokes.js');
const { scriptOf, sha256 } = require('./lib/schema.js');
const { makeWriter } = require('./lib/synthetic-writer.js');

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
  const outDir = args.out || path.join('datasets', 'synthetic');
  const nWriters = Number(args.writers ?? 6);
  const nChars = Number(args['chars-per-writer'] ?? 24);
  const seed = Number(args.seed ?? 2026);

  fs.mkdirSync(outDir, { recursive: true });

  let count = 0;
  for (let i = 0; i < nWriters; i++) {
    const writerSeed = seed + i * 101;
    // writer ids derive from the seed, so the same command regenerates the
    // same files byte-for-byte - no random ids, no duplicate collisions when
    // the dataset is rebuilt
    const writerId = 'w-' + sha256(`kanadrill-synthetic-writer-${writerSeed}`).slice(0, 8);
    const w = makeWriter({ STROKES, scriptOf, count: nChars, seed: writerSeed, writerId });
    const p = path.join(outDir, `${w.writerId}.json`);
    fs.writeFileSync(p, JSON.stringify(w, null, 2) + '\n');
    count += w.records.length;
    console.log(`${w.writerId}: ${w.records.length} records -> ${p}`);
  }
  console.log(`generated ${count} synthetic records for ${nWriters} writers (seed ${seed})`);
}

if (require.main === module) main();
