// Import handwritten-kana records into the datasets/ store.
//
// Accepts three input shapes:
//   1. a single record object   { writerId, expected, script, strokes, device, createdAt }
//   2. an array of records
//   3. a writer file            { formatVersion, writerId, records: [...] }
//
// Every record is validated against tools/lib/schema.js, duplicates are
// rejected over the whole store (exact and structural fingerprints), and
// --writer-id / --new-writer lets the collector assign an anonymous id at
// import time instead of on the device.
//
// Usage:
//   node tools/import-dataset.js --in <file> --set real|synthetic
//        [--writer-id w-xxxx] [--new-writer] [--skip-duplicates]
//        [--datasets-dir datasets]
//
// Privacy: nothing here talks to the network; records stay on disk. The
// writerId format is enforced so no name, account or e-mail can slip in.

const fs = require('fs');
const path = require('path');
const { SETS, validateRecord, newWriterId } = require('./lib/schema.js');
const { loadStore, writeWriterFile, exactFingerprint, structuralFingerprint } = require('./lib/store.js');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--new-writer') out.newWriter = true;
    else if (a === '--skip-duplicates') out.skipDuplicates = true;
    else if (a.startsWith('--')) out[a.slice(2)] = argv[++i];
  }
  return out;
}

/** normalise any accepted input shape into [{ writerId, records }] groups */
function normaliseInput(obj) {
  if (Array.isArray(obj)) {
    // an array of records - each carries its own writerId (or gets one later)
    return [{ writerId: null, records: obj }];
  }
  if (obj && typeof obj === 'object' && Array.isArray(obj.writers)) {
    // an export bundle from tools/export-dataset.js - one group per writer
    if (obj.formatVersion !== 1)
      throw new Error(`export bundle formatVersion must be 1, got ${JSON.stringify(obj.formatVersion)}`);
    return obj.writers.map(w => {
      if (!w || typeof w !== 'object' || !Array.isArray(w.records))
        throw new Error('export bundle: each entry in writers must have a records array');
      return { writerId: w.writerId ?? null, records: w.records, source: w.source ?? null };
    });
  }
  if (obj && typeof obj === 'object' && Array.isArray(obj.records)) {
    // writer-file shape: envelope may carry the writerId, records keep theirs
    if (obj.formatVersion !== 1)
      throw new Error(`writer file formatVersion must be 1, got ${JSON.stringify(obj.formatVersion)}`);
    return [{ writerId: obj.writerId ?? null, records: obj.records, source: obj.source ?? null }];
  }
  if (obj && typeof obj === 'object' && 'expected' in obj) return [{ writerId: obj.writerId ?? null, records: [obj] }];
  throw new Error('input must be a record, an array of records, a writer file, or an export bundle with a writers array');
}

/**
 * Validate + dedupe + plan an import, without touching disk (so tests can call
 * this). Returns { groups: [{writerId, records}], errors, duplicates, writerId }
 * On any hard error, errors is non-empty and groups is empty.
 */
function planImport(obj, { set, writerIdArg = null, newWriter = false, skipDuplicates = false, store }) {
  const errors = [], duplicates = [];
  if (!SETS.includes(set)) return { groups: [], errors: [`--set must be one of: ${SETS.join(', ')} (got "${set}")`], duplicates, writerId: null };

  let groupsIn;
  try { groupsIn = normaliseInput(obj); }
  catch (e) { return { groups: [], errors: [e.message], duplicates, writerId: null }; }
  const assigned = writerIdArg || (newWriter ? newWriterId() : null);

  // validate every record; --writer-id / --new-writer fills in the anonymous id
  // BEFORE validation, so the collector does not have to know it
  const valid = [];
  let idx = 0;
  for (const g of groupsIn) {
    // an export bundle / writer file may carry a source marker: never let an
    // import relabel synthetic handwriting as real (or the reverse)
    if (g.source && g.source !== set) {
      errors.push(`writer ${g.writerId}: source marker "${g.source}" conflicts with --set ${set} - refusing to relabel synthetic data as real (or vice versa)`);
      continue;
    }
    for (const rec of g.records) {
      const candidate = assigned && rec.writerId !== assigned ? { ...rec, writerId: assigned } : rec;
      const v = validateRecord(candidate, { index: idx++ });
      if (!v.ok) { errors.push(...v.errors); continue; }
      valid.push(candidate);
    }
  }

  // existing store fingerprints - duplicates are checked across the whole store
  const seenExact = new Map(), seenStruct = new Map();
  for (const file of store.files)
    for (const rec of file.records) {
      seenExact.set(exactFingerprint(rec), `${file.rel}`);
      seenStruct.set(structuralFingerprint(rec), `${file.rel}`);
    }

  // one anonymous writer per import (or per input group when ids come from data)
  const byWriter = new Map();
  for (const rec of valid) {
    if (!byWriter.has(rec.writerId)) byWriter.set(rec.writerId, []);
    byWriter.get(rec.writerId).push(rec);
  }

  const groups = [];
  for (const [w, recs] of byWriter) {
    const kept = [];
    for (const rec of recs) {
      const ex = exactFingerprint(rec), st = structuralFingerprint(rec);
      const dupEx = seenExact.has(ex), dupSt = seenStruct.has(st);
      if (dupEx || dupSt) {
        const kind = dupEx ? `exact duplicate of ${seenExact.get(ex)}` : `structural duplicate of ${seenStruct.get(st)} (${seenStruct.get(st)})`;
        duplicates.push({ writerId: w, expected: rec.expected, kind });
        continue;
      }
      seenExact.set(ex, `this import (${w} ${rec.expected})`);
      seenStruct.set(st, `this import (${w} ${rec.expected})`);
      kept.push(rec);
    }
    if (kept.length) groups.push({ writerId: w, records: kept });
  }

  if (duplicates.length && !skipDuplicates)
    errors.push(...duplicates.map(d => `duplicate sample rejected (${d.kind}): writer ${d.writerId} ${d.expected} - use --skip-duplicates to drop it and import the rest`));

  // collapse repeated errors ("records[0]: writerId is required" x37 reads badly)
  const collapsed = [];
  for (const e of errors) {
    const last = collapsed[collapsed.length - 1];
    if (last && last.msg === e) last.n++;
    else collapsed.push({ msg: e, n: 1 });
  }
  const collapsedErrors = collapsed.map(c => c.n > 1 ? `${c.msg} (x${c.n} records)` : c.msg);

  // every record missing a writerId and nobody asked for one to be assigned
  if (!assigned && errors.some(e => e.includes('writerId is required')))
    collapsedErrors.push('no writerId available - pass --writer-id w-xxxx or --new-writer to assign an anonymous id at import time (see datasets/README.md)');

  return { groups: collapsedErrors.length ? [] : groups, errors: collapsedErrors, duplicates, writerId: assigned };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.in || !args.set) {
    console.error('usage: node tools/import-dataset.js --in <file> --set real|synthetic [--writer-id w-xxxx] [--new-writer] [--skip-duplicates] [--datasets-dir datasets]');
    process.exit(2);
  }
  const datasetsDir = args['datasets-dir'] || 'datasets';

  let obj;
  try { obj = JSON.parse(fs.readFileSync(args.in, 'utf8')); }
  catch (e) { console.error(`cannot read ${args.in}: ${e.message}`); process.exit(2); }

  const store = loadStore(datasetsDir);
  const plan = planImport(obj, {
    set: args.set,
    writerIdArg: args['writer-id'] || null,
    newWriter: !!args.newWriter,
    skipDuplicates: !!args.skipDuplicates,
    store,
  });

  if (plan.errors.length) {
    console.error(`IMPORT REFUSED (${plan.errors.length} problem(s)):`);
    for (const e of plan.errors) console.error('  - ' + e);
    process.exit(1);
  }

  const written = [];
  for (const g of plan.groups) {
    const p = writeWriterFile(datasetsDir, args.set, g.writerId, g.records, args.set);
    written.push({ writerId: g.writerId, count: g.records.length, path: path.relative('.', p) });
  }

  console.log(`IMPORTED ${written.reduce((a, w) => a + w.count, 0)} record(s) into datasets/${args.set}/`);
  for (const w of written) console.log(`  ${w.writerId}: +${w.count} -> ${w.path}`);
  if (plan.writerId) console.log(`  writer id assigned at import: ${plan.writerId}`);
  if (plan.duplicates.length) console.log(`  skipped ${plan.duplicates.length} duplicate sample(s)`);
}

if (require.main === module) main();
module.exports = { planImport, normaliseInput, parseArgs };
