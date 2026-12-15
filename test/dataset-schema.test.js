const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../tools/lib/schema.js');

// a fully valid record - every other test pokes a hole in a copy of this
const okRec = over => ({
  writerId: 'w-a1b2c3d4',
  expected: 'あ',
  script: 'hiragana',
  strokes: [[[10, 20], [30, 40], [55, 61]]],
  device: 'finger',
  createdAt: '2026-12-14T21:00:00Z',
  ...over,
});
const NOW = Date.parse('2026-12-14T22:00:00Z');
const v = (over, opts = {}) => S.validateRecord(okRec(over), { now: NOW, ...opts });

test('a complete valid record passes', () => {
  const r = v({});
  assert.equal(r.ok, true, r.errors?.join('; '));
});

test('each of the six mandatory fields is required', () => {
  for (const field of ['writerId', 'expected', 'script', 'strokes', 'device', 'createdAt']) {
    const rec = okRec({});
    delete rec[field];
    const r = S.validateRecord(rec, { now: NOW });
    assert.equal(r.ok, false, `missing ${field} was accepted`);
    assert.ok(r.errors.some(e => e.includes(field)), `${field} not named in the error: ${r.errors}`);
  }
});

test('writerId enforces the anonymity contract', () => {
  // names, accounts, e-mails, padded ids - none of these may pass
  for (const bad of ['w-Xiaowu01', 'xiaowu', 'w-123', 'w-', 'w-ABCDEFGH', 'w-a1b2c3d4 ', 'w-a1b2c3d4;xiaowu@x.com', 'w-小吴'])
    assert.equal(v({ writerId: bad }).ok, false, `writerId "${bad}" was accepted`);
  // hex ids of any length within the format pass, including at import-time
  assert.equal(v({ writerId: 'w-0123456789abcdef0123456789abcdef' }).ok, true);
});

test('expected must be exactly one template character', () => {
  for (const bad of ['漢', 'ああ', '', 'A', 'aa', 'あ '])
    assert.equal(v({ expected: bad }).ok, false, `expected "${bad}" was accepted`);
  assert.equal(v({ expected: 'ヲ', script: 'katakana' }).ok, true);   // in the template pool
});

test('script must be hiragana or katakana and match the expected kana', () => {
  assert.equal(v({ script: 'all' }).ok, false);
  assert.equal(v({ script: 'kanji' }).ok, false);
  assert.equal(v({ script: undefined }).ok, false);
  // あ is hiragana - labelling it katakana is a lie the schema refuses
  assert.equal(v({ script: 'katakana' }).ok, false);
  // katakana character with katakana script passes
  assert.equal(v({ expected: 'ア', script: 'katakana' }).ok, true);
  // the long-vowel mark is common to both scripts
  assert.equal(v({ expected: 'ー', script: 'hiragana' }).ok, true);
  assert.equal(v({ expected: 'ー', script: 'katakana' }).ok, true);
});

test('illegal coordinates are refused outright', () => {
  for (const strokes of [
    [[[NaN, 20], [30, 40]]],
    [[[10, Infinity], [30, 40]]],
    [[[10, 20], ['30', '40']]],          // string coordinates
    [[[10, 20], [true, false]]],
    [[[10, 20], [30, 40, 1e12 + 1e12, 3]]],  // 4-tuple not allowed
    [[[10, 1e6], [30, 40]]],              // out-of-range magnitude
    [],                                    // no strokes
    [[[10, 20]]],                          // single point overall
  ])
    assert.equal(v({ strokes }).ok === false, true, `strokes ${JSON.stringify(strokes)} was accepted`);
});

test('legal coordinate variants pass', () => {
  // negative coordinates are fine - any local frame is allowed
  assert.equal(v({ strokes: [[[-5, -5], [0, 0], [10, 10]]] }).ok, true);
  // optional millisecond timestamp as the third element
  assert.equal(v({ strokes: [[[10, 20, 0], [30, 40, 120], [55, 61, 340]]] }).ok, true);
  // a single-point stroke next to a real one is fine (>=2 points overall)
  assert.equal(v({ strokes: [[[50, 50]], [[10, 20], [30, 40]]] }).ok, true);
});

test('device accepts the whitelist string or an object with a valid type', () => {
  for (const bad of ['scanner', 'kiwi', '', null, 42, { os: 'Android' }, { type: 'scanner' }])
    assert.equal(v({ device: bad }).ok === false, true, `device ${JSON.stringify(bad)} was accepted`);
  for (const good of ['finger', 'stylus', 'mouse', 'touchpad', 'trackpad', 'other',
    { type: 'stylus', os: 'Android 14', browser: 'Chrome', screenSize: 160 }])
    assert.equal(v({ device: good }).ok, true, `device ${JSON.stringify(good)} was refused`);
});

test('createdAt must be ISO 8601, not ancient, not from the future', () => {
  for (const bad of ['昨天', '2026/12/14', '14-12-2026', '2026-12-14 21:00', ''])
    assert.equal(v({ createdAt: bad }).ok === false, true, `createdAt "${bad}" was accepted`);
  assert.equal(v({ createdAt: '2019-12-31T23:59:59Z' }).ok, false);   // before 2020
  assert.equal(v({ createdAt: '2026-12-15T01:00:00Z' }).ok, true);    // inside the 24h skew slack
  assert.equal(v({ createdAt: '2026-12-20T00:00:00Z' }).ok, false);   // future
  assert.equal(v({ createdAt: '2026-12-14' }).ok, true);              // date-only ISO is fine
});

test('recordId is optional but must be a non-empty string when present', () => {
  assert.equal(v({ recordId: 'r-001' }).ok, true);
  assert.equal(v({ recordId: '' }).ok, false);
  assert.equal(v({ recordId: 7 }).ok, false);
});

test('a writer file keeps its records together and honest', () => {
  const rec = okRec({});
  const good = S.validateWriterFile({ formatVersion: 1, writerId: 'w-a1b2c3d4', records: [rec] }, { now: NOW });
  assert.equal(good.ok, true, good.errors.join('; '));
  assert.deepEqual(good.records, [rec]);

  // a record claiming a different writer than the file's is refused
  const mixed = S.validateWriterFile({ formatVersion: 1, writerId: 'w-a1b2c3d4', records: [okRec({ writerId: 'w-9999ffff' })] }, { now: NOW });
  assert.equal(mixed.ok, false);
  assert.ok(mixed.errors.some(e => e.includes('does not match')));

  // bad formatVersion
  assert.equal(S.validateWriterFile({ formatVersion: 2, writerId: 'w-a1b2c3d4', records: [rec] }, { now: NOW }).ok, false);
  // records not an array
  assert.equal(S.validateWriterFile({ formatVersion: 1, writerId: 'w-a1b2c3d4', records: 'nope' }, { now: NOW }).ok, false);
});

test('the source marker can never contradict the directory it sits in', () => {
  const file = { formatVersion: 1, writerId: 'w-a1b2c3d4', source: 'synthetic', records: [okRec({})] };
  // synthetic data sitting in the real/ directory: refused - this is the guard
  // that keeps synthetic results from posing as real handwriting
  assert.equal(S.validateWriterFile(file, { set: 'real', now: NOW }).ok, false);
  assert.equal(S.validateWriterFile(file, { set: 'synthetic', now: NOW }).ok, true);
});

test('sameShape mirrors the small/big kana equivalence used by recog.js', () => {
  assert.equal(S.sameShape('っ', 'つ'), true);
  assert.equal(S.sameShape('つ', 'っ'), true);
  assert.equal(S.sameShape('あ', 'あ'), true);
  assert.equal(S.sameShape('あ', 'ア'), false);
  assert.equal(S.sameShape('ぬ', 'め'), false);
});

test('scriptOf classifies the pool exactly', () => {
  assert.equal(S.scriptOf('あ'), 'hiragana');
  assert.equal(S.scriptOf('ヴ'), 'katakana');
  assert.equal(S.scriptOf('ー'), 'common');
  assert.equal(S.scriptOf('漢'), 'unknown');
});

test('newWriterId is always anonymous-format and unique enough', () => {
  for (let i = 0; i < 20; i++) assert.match(S.newWriterId(), /^w-[0-9a-f]{8}$/);
  assert.notEqual(S.newWriterId(), S.newWriterId());
});
