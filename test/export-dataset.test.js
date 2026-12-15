const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const STROKES = require('../strokes.js');
const { scriptOf } = require('../tools/lib/schema.js');
const { makeWriter } = require('../tools/lib/synthetic-writer.js');
const { loadStore, writeWriterFile } = require('../tools/lib/store.js');
const { buildExport } = require('../tools/export-dataset.js');
const { normaliseInput, planImport } = require('../tools/import-dataset.js');

// a temporary datasets/ tree with two writers per set, only used as fixture
// data for the export machinery (no real handwriting involved)
function seedDataset() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kd-export-'));
  const writers = { real: [], synthetic: [] };
  let s = 700;
  for (const set of ['real', 'synthetic']) {
    for (let i = 0; i < 2; i++) {
      const w = makeWriter({ STROKES, scriptOf, count: 4, seed: s++, source: set });
      const f = path.join(dir, set);
      fs.mkdirSync(f, { recursive: true });
      fs.writeFileSync(path.join(f, `${w.writerId}.json`), JSON.stringify(w));
      writers[set].push(w.writerId);
    }
  }
  return { dir, writers };
}

test('export bundles every writer by default, with correct summary and source tags', () => {
  const { dir } = seedDataset();
  const { bundle, errors } = buildExport(loadStore(dir), { now: '2026-12-14T22:00:00Z' });
  assert.deepEqual(errors, []);
  assert.equal(bundle.formatVersion, 1);
  assert.equal(bundle.tool, 'export-dataset');
  assert.equal(bundle.exportedAt, '2026-12-14T22:00:00Z');
  assert.equal(bundle.set, 'all');
  assert.equal(bundle.writers.length, 4);
  assert.equal(bundle.summary.writers, 4);
  assert.equal(bundle.summary.records, 16);
  for (const w of bundle.writers) {
    assert.ok(['real', 'synthetic'].includes(w.source));
    assert.ok(w.records.length === 4);
    // all six mandatory fields survive the export
    for (const r of w.records)
      for (const k of ['writerId', 'expected', 'script', 'strokes', 'device', 'createdAt'])
        assert.ok(r[k] !== undefined, `${k} lost in export`);
  }
});

test('export can be filtered by set and by writerId', () => {
  const { dir, writers } = seedDataset();
  const store = loadStore(dir);

  const real = buildExport(store, { set: 'real' }).bundle;
  assert.equal(real.set, 'real');
  assert.equal(real.writers.length, 2);
  assert.ok(real.writers.every(w => w.source === 'real'));

  const one = buildExport(store, { writerId: writers.synthetic[0] }).bundle;
  assert.equal(one.writers.length, 1);
  assert.equal(one.writers[0].writerId, writers.synthetic[0]);
  assert.equal(one.writers[0].source, 'synthetic');
  assert.equal(one.summary.records, 4);
});

test('a dirty store refuses to export; so do unknown set / writer filters', () => {
  const { dir, writers } = seedDataset();
  // inject an invalid record into one file
  const f = path.join(dir, 'real', `${writers.real[0]}.json`);
  const obj = JSON.parse(fs.readFileSync(f, 'utf8'));
  obj.records.push({ ...obj.records[0], expected: '漢' });
  fs.writeFileSync(f, JSON.stringify(obj));

  const dirty = buildExport(loadStore(dir));
  assert.equal(dirty.bundle, null);
  assert.ok(dirty.errors.some(e => /fix them before exporting/.test(e)));

  // use a clean copy for the filter checks
  obj.records.pop();
  fs.writeFileSync(f, JSON.stringify(obj));
  const store = loadStore(dir);
  assert.equal(buildExport(store, { set: 'urandom' }).bundle, null);
  assert.equal(buildExport(store, { writerId: 'w-doesnotexist' }).bundle, null);
});

test('an export bundle normalises into one import group per writer', () => {
  const { dir } = seedDataset();
  const bundle = buildExport(loadStore(dir)).bundle;
  const groups = normaliseInput(bundle);
  assert.equal(groups.length, 4);
  assert.equal(new Set(groups.map(g => g.writerId)).size, 4);
  for (const g of groups) assert.equal(g.records.length, 4);

  assert.throws(() => normaliseInput({ formatVersion: 2, writers: [] }), /formatVersion/);
  assert.throws(() => normaliseInput({ formatVersion: 1, writers: [{ records: 'nope' }] }), /records array/);
});

test('backup -> restore round-trip preserves every record byte-for-byte', () => {
  const { dir: source } = seedDataset();
  const store = loadStore(source);
  const bundle = buildExport(store).bundle;

  const target = fs.mkdtempSync(path.join(os.tmpdir(), 'kd-import-back-'));
  for (const set of ['real', 'synthetic']) fs.mkdirSync(path.join(target, set), { recursive: true });

  // import the bundle into the empty target store, grouping by writerId
  const plan = planImport(bundle, { set: 'real', store: loadStore(target) });
  // 'set' only checks the schema-level source marker; a mixed bundle contains
  // synthetic entries too, so import it per set instead
  assert.ok(plan.errors.length > 0);
  assert.ok(plan.errors.some(e => /source marker/.test(e)), plan.errors.join('; '));

  for (const set of ['real', 'synthetic']) {
    const p = planImport(buildExport(store, { set }).bundle, { set, store: loadStore(target) });
    assert.equal(p.errors.length, 0, p.errors.join('; '));
    for (const g of p.groups) writeWriterFile(target, set, g.writerId, g.records, set);
  }

  const restored = loadStore(target);
  assert.equal(restored.errors.length, 0, restored.errors.join('; '));
  assert.equal(restored.writers.size, store.writers.size);
  for (const [id, v] of store.writers) {
    assert.deepEqual(restored.writers.get(id).records, v.records, `records of ${id} changed in round-trip`);
  }
});

test('export is deterministic apart from its exportedAt meta', () => {
  const { dir } = seedDataset();
  const store = loadStore(dir);
  const a = buildExport(store, { now: '2026-12-14T22:00:00Z' }).bundle;
  const b = buildExport(store, { now: '2026-12-14T23:00:00Z' }).bundle;
  delete a.exportedAt;
  delete b.exportedAt;
  assert.deepEqual(a, b);
});
