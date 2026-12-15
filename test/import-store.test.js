const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { planImport, normaliseInput } = require('../tools/import-dataset.js');
const { loadStore, writeWriterFile, exactFingerprint, structuralFingerprint } = require('../tools/lib/store.js');
const { validateRecord } = require('../tools/lib/schema.js');

// a valid record builder
const rec = over => ({
  writerId: 'w-a1b2c3d4',
  expected: 'あ',
  script: 'hiragana',
  strokes: [[[10, 20], [30, 40], [55, 61]]],
  device: 'finger',
  createdAt: '2026-12-14T21:00:00Z',
  ...over,
});

// a fresh temporary store for each test
function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'kd-store-'));
}

test('the three accepted input shapes normalise to record lists', () => {
  const single = rec({});
  const [g1] = normaliseInput(single);
  assert.deepEqual(g1.records, [single]);

  const [g2] = normaliseInput([single, rec({ expected: 'き' })]);
  assert.equal(g2.records.length, 2);

  const [g3] = normaliseInput({ formatVersion: 1, writerId: 'w-a1b2c3d4', records: [single] });
  assert.equal(g3.writerId, 'w-a1b2c3d4');
  assert.equal(g3.records.length, 1);

  // anything else is refused with a readable message
  assert.throws(() => normaliseInput({ hello: 'world' }), /input must be/);
  assert.throws(() => normaliseInput({ formatVersion: 2, records: [] }), /formatVersion/);
});

test('normal data imports and lands in the right writer file', () => {
  const dir = tmpDir();
  const store = () => loadStore(dir);

  const plan = planImport([rec({}), rec({ expected: 'き', script: 'hiragana', strokes: [[[20, 30], [40, 50], [60, 70]]] })],
    { set: 'real', store: store() });
  assert.equal(plan.errors.length, 0, plan.errors.join('; '));
  assert.equal(plan.groups.length, 1);
  assert.equal(plan.groups[0].records.length, 2);

  const p = writeWriterFile(dir, 'real', plan.groups[0].writerId, plan.groups[0].records, 'real');
  assert.ok(fs.existsSync(p));

  const loaded = store();
  assert.equal(loaded.errors.length, 0, loaded.errors.join('; '));
  assert.equal(loaded.writers.size, 1);
  assert.equal(loaded.writers.get('w-a1b2c3d4').records.length, 2);
});

test('missing fields and bad data are refused with per-record messages', () => {
  const dir = tmpDir();
  const store = loadStore(dir);

  const bad = [
    rec({ writerId: undefined }),          // missing writerId
    rec({ expected: '漢' }),               // not a kana
    rec({ script: 'all' }),                // script 'all' is not a record script
    rec({ strokes: [[[NaN, 2], [3, 4]]] }),// illegal coordinate
    rec({ device: 'telepathy' }),          // off the whitelist
    rec({ createdAt: 'not a date' }),      // bad timestamp
    rec({ writerId: 'w-xiaowu' }),         // anonymity violated
  ];
  const plan = planImport(bad, { set: 'real', store });
  assert.equal(plan.groups.length, 0, 'bad data must not import');
  // one bad point can yield two problems (illegal AND too few usable points),
  // so every record must produce at least one error; a summary hint about
  // --writer-id / --new-writer may ride along at the end
  const perRecord = plan.errors.filter(e => /records\[\d+\]/.test(e));
  assert.ok(perRecord.length >= bad.length, `expected >= ${bad.length} per-record errors, got ${perRecord.length}`);
  for (const e of perRecord) assert.match(e, /records\[\d+\]/);
  assert.ok(plan.errors.some(e => e.includes('--writer-id') || e.includes('--new-writer')),
    'missing-id refusals tell the collector how to fix it');
});

test('importing with --writer-id assigns the anonymous id before validation', () => {
  const dir = tmpDir();
  const noId = { expected: 'せ', script: 'hiragana', strokes: [[[10, 10], [40, 40], [80, 80]]], device: 'mouse', createdAt: '2026-12-14T10:00:00Z' };
  const plan = planImport(noId, { set: 'real', writerIdArg: 'w-1234abcd', store: loadStore(dir) });
  assert.equal(plan.errors.length, 0, plan.errors.join('; '));
  assert.equal(plan.groups[0].writerId, 'w-1234abcd');
  assert.equal(plan.groups[0].records[0].writerId, 'w-1234abcd');

  // without either --writer-id or --new-writer the import is refused
  const refused = planImport(noId, { set: 'real', store: loadStore(dir) });
  assert.equal(refused.groups.length, 0);
  assert.ok(refused.errors.some(e => e.includes('writerId')));

  // --new-writer generates a fresh anonymous id
  const gen = planImport(noId, { set: 'real', newWriter: true, store: loadStore(dir) });
  assert.match(gen.writerId, /^w-[0-9a-f]{8}$/);
});

test('exact duplicates are rejected across the whole store, not just per writer', () => {
  const dir = tmpDir();
  const first = planImport(rec({}), { set: 'real', store: loadStore(dir) });
  writeWriterFile(dir, 'real', first.groups[0].writerId, first.groups[0].records, 'real');

  // same ink under a DIFFERENT writer id - still a copy, still refused
  const sneak = planImport(rec({ writerId: 'w-eeee1111' }), { set: 'real', store: loadStore(dir) });
  assert.equal(sneak.groups.length, 0);
  assert.ok(sneak.errors.some(e => /exact duplicate/.test(e)), sneak.errors);

  // re-importing the identical record is refused too
  const again = planImport(rec({}), { set: 'real', store: loadStore(dir) });
  assert.equal(again.groups.length, 0);
  assert.ok(again.errors.some(e => /exact duplicate/.test(e)));

  // --skip-duplicates drops the duplicate instead of refusing everything
  const mixed = planImport([rec({}), rec({ expected: 'む', script: 'hiragana', strokes: [[[12, 22], [32, 42], [52, 62]]] })],
    { set: 'real', skipDuplicates: true, store: loadStore(dir) });
  assert.equal(mixed.errors.length, 0);
  assert.equal(mixed.duplicates.length, 1);
  assert.equal(mixed.groups[0].records.length, 1);
  assert.equal(mixed.groups[0].records[0].expected, 'む');
});

test('structural duplicates - a copy with nudged coordinates - are caught', () => {
  const dir = tmpDir();
  const base = rec({});
  const first = planImport(base, { set: 'real', store: loadStore(dir) });
  writeWriterFile(dir, 'real', first.groups[0].writerId, first.groups[0].records, 'real');

  // same stroke count, same point counts, same arc lengths: a copy with a
  // couple of coordinates moved by 0.05
  const tweaked = rec({
    writerId: 'w-dddd2222',
    strokes: [[[10.05, 20], [30, 40.05], [55, 61]]],
  });
  assert.notEqual(exactFingerprint(tweaked), exactFingerprint(base));
  const plan = planImport(tweaked, { set: 'real', store: loadStore(dir) });
  assert.equal(plan.groups.length, 0);
  assert.ok(plan.errors.some(e => /structural duplicate/.test(e)), plan.errors);
});

test('a writerId may only live in one dataset set', () => {
  const dir = tmpDir();
  const first = planImport(rec({}), { set: 'real', store: loadStore(dir) });
  writeWriterFile(dir, 'real', first.groups[0].writerId, first.groups[0].records, 'real');
  // the same writer pretending to be synthetic as well
  const other = rec({ expected: 'ア', script: 'katakana', strokes: [[[15, 25], [35, 45], [65, 75]]] });
  writeWriterFile(dir, 'synthetic', 'w-a1b2c3d4', [other], 'synthetic');

  const loaded = loadStore(dir);
  assert.ok(loaded.errors.some(e => e.includes('only appear in one dataset')), loaded.errors);
});

test('the source marker must agree with the directory', () => {
  const dir = tmpDir();
  // write a synthetic-marked file into real/
  fs.mkdirSync(path.join(dir, 'real'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'real', 'w-bbbb3333.json'),
    JSON.stringify({ formatVersion: 1, writerId: 'w-bbbb3333', source: 'synthetic', records: [rec({ writerId: 'w-bbbb3333' })] }));
  const loaded = loadStore(dir);
  assert.ok(loaded.errors.some(e => /does not match the dataset directory/.test(e)), loaded.errors);
});

test('imported records are merged per writer and sorted by createdAt', () => {
  const dir = tmpDir();
  const early = rec({ writerId: 'w-cccc4444', createdAt: '2026-12-10T08:00:00Z', expected: 'か', script: 'hiragana', strokes: [[[11, 21], [31, 41], [51, 61]]] });
  const late = rec({ writerId: 'w-cccc4444', createdAt: '2026-12-12T08:00:00Z', expected: 'き', script: 'hiragana', strokes: [[[12, 22], [32, 42], [52, 62]]] });
  writeWriterFile(dir, 'real', 'w-cccc4444', [late], 'real');
  writeWriterFile(dir, 'real', 'w-cccc4444', [early], 'real');

  const loaded = loadStore(dir);
  assert.equal(loaded.errors.length, 0, loaded.errors.join('; '));
  const recs = loaded.writers.get('w-cccc4444').records;
  assert.deepEqual(recs.map(r => r.expected), ['か', 'き']);   // merged + sorted
});

test('fingerprints are stable and distinct for distinct ink', () => {
  const a = rec({});
  const b = rec({ strokes: [[[10, 20], [30, 40], [55, 61.5]]] });
  const c = rec({ expected: 'き', strokes: [[[10, 20], [30, 40], [55, 61]]] });
  assert.equal(exactFingerprint(a), exactFingerprint(rec({})));
  assert.notEqual(exactFingerprint(a), exactFingerprint(b));
  assert.notEqual(exactFingerprint(a), exactFingerprint(c));
  assert.equal(structuralFingerprint(a), structuralFingerprint(a));
});

test('validateRecord is reachable through the same pipeline the CLI uses', () => {
  // sanity: every record the import planner accepts also passes schema directly
  const plan = planImport([rec({}), rec({ expected: 'ツ', script: 'katakana', strokes: [[[9, 9], [39, 39], [79, 79]]] })],
    { set: 'real', store: loadStore(tmpDir()) });
  assert.equal(plan.errors.length, 0);
  for (const g of plan.groups)
    for (const r of g.records)
      assert.equal(validateRecord(r, {}).ok, true);
});
