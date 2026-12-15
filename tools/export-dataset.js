// Export handwritten-kana records from the datasets/ store into a single
// portable JSON bundle. Export is local-only - nothing is uploaded anywhere.
//
// Usage:
//   node tools/export-dataset.js --out <file.json> [--set real|synthetic]
//        [--writer-id w-xxxx] [--datasets-dir datasets]
//
// The bundle is accepted as-is by tools/import-dataset.js, so backup ->
// restore (or migrate to another machine) round-trips without data loss.
// Dirty stores (invalid records, duplicate traces, writerId in two sets) are
// refused: a corrupt dataset must never be silently packaged as a backup.

const fs = require('fs');
const path = require('path');
const { SETS } = require('./lib/schema.js');
const { loadStore } = require('./lib/store.js');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) out[a.slice(2)] = argv[++i];
  }
  return out;
}

/**
 * Build the export bundle from a loaded store. Pure function - no disk I/O,
 * so tests can inspect it directly. `now` is injectable for reproducible meta.
 * Returns { bundle, errors } - on any error the bundle is null.
 */
function buildExport(store, { set = null, writerId = null, now = new Date().toISOString() } = {}) {
  if (set && !SETS.includes(set)) return { bundle: null, errors: [`--set must be one of: ${SETS.join(', ')} (got "${set}")`] };
  if (store.errors.length)
    return { bundle: null, errors: ['dataset store has problems - fix them before exporting:\n  ' + store.errors.join('\n  ')] };

  const files = store.files.filter(f => (!set || f.set === set) && (!writerId || f.writerId === writerId));
  if (!files.length)
    return { bundle: null, errors: [`no records match set=${set || 'any'} writerId=${writerId || 'any'}`] };

  const writers = files.map(f => ({
    writerId: f.writerId,
    source: f.source || f.set,
    records: f.records,
  }));
  const bundle = {
    formatVersion: 1,
    tool: 'export-dataset',
    exportedAt: now,
    set: set || 'all',
    writers,
    summary: {
      writers: writers.length,
      records: writers.reduce((a, w) => a + w.records.length, 0),
    },
  };
  return { bundle, errors: [] };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.out) {
    console.error('usage: node tools/export-dataset.js --out <file.json> [--set real|synthetic] [--writer-id w-xxxx] [--datasets-dir datasets]');
    process.exit(2);
  }
  const datasetsDir = args['datasets-dir'] || 'datasets';
  const { bundle, errors } = buildExport(loadStore(datasetsDir), {
    set: args.set || null,
    writerId: args['writer-id'] || null,
  });
  if (errors.length) {
    console.error('EXPORT REFUSED:\n  ' + errors.join('\n  '));
    process.exit(1);
  }

  fs.mkdirSync(path.dirname(args.out), { recursive: true });
  fs.writeFileSync(args.out, JSON.stringify(bundle, null, 2) + '\n');
  console.log(`exported ${bundle.summary.records} record(s) from ${bundle.summary.writers} writer(s) -> ${args.out}`);
  console.log('  bundle can be imported back with: node tools/import-dataset.js --in ' + args.out + ' --set <real|synthetic>');
}

if (require.main === module) main();
module.exports = { buildExport, parseArgs };
