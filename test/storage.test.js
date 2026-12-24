// storage.js: the one place that talks to localStorage. A read says what it found, a write
// says whether it landed, and a value that does not hold its shape is kept until confirmed.
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../storage.js');

const quota = () => Object.assign(new Error('The quota has been exceeded.'), { name: 'QuotaExceededError', code: 22 });
const denied = () => Object.assign(new Error('The operation is insecure.'), { name: 'SecurityError' });
const isList = v => Array.isArray(v);
const isObj = v => !!v && typeof v === 'object';

// a storage whose setItem throws for a key, N times
function flaky(init = {}) {
  const m = S.memory(init), fails = [];
  return {
    getItem: m.getItem,
    setItem: (k, v) => { const f = fails.find(x => x.key === k && x.times > 0); if (f) { f.times--; throw f.error; } m.setItem(k, v); },
    removeItem: m.removeItem, dump: m.dump,
    fail: (key, error = quota(), times = 1) => fails.push({ key, error, times }),
  };
}

test('memory(): a storage with the localStorage interface', () => {
  const m = S.memory({ a: '1' });
  assert.equal(m.getItem('a'), '1');
  assert.equal(m.getItem('b'), null);
  m.setItem('b', 2);
  assert.equal(m.getItem('b'), '2');            // kept as text, the way localStorage keeps it
  m.removeItem('a');
  assert.deepStrictEqual(m.dump(), { b: '2' });
});

test('read: nothing stored is missing, and what is stored comes back parsed', () => {
  const s = S.open(S.memory({ list: '[1,2]' }));
  assert.deepStrictEqual(s.read('list', isList, []), { state: 'ok', value: [1, 2], raw: null });
  assert.deepStrictEqual(s.read('none', isList, []), { state: 'missing', value: [], raw: null });
  assert.equal(s.isDamaged('none'), false);
});

test('read: text that is not JSON is damaged - the fallback is given and the raw text kept', () => {
  const s = S.open(S.memory({ list: '{"k":' }));
  assert.deepStrictEqual(s.read('list', isList, []), { state: 'damaged', value: [], raw: '{"k":' });
  assert.equal(s.raw('list'), '{"k":');
  assert.equal(s.isDamaged('list'), true);
});

test('read: valid JSON of the wrong shape is damaged too; what parsed is handed back to salvage', () => {
  const s = S.open(S.memory({ list: '[1,"x"]' }));
  const ok = v => isList(v) && v.every(Number.isFinite);
  assert.deepStrictEqual(s.read('list', ok, []), { state: 'damaged', value: [1, 'x'], raw: '[1,"x"]' });
  assert.equal(s.raw('list'), '[1,"x"]');
});

test('read: a storage that may not be used says blocked', () => {
  const s = S.open({ getItem: () => { throw denied(); }, setItem: () => { throw denied(); } }, 'ok');
  assert.deepStrictEqual(s.read('x', isList, []), { state: 'blocked', value: [], raw: null });
  assert.equal(s.write('x', []).code, 'blocked');
});

test('write: landed, out of room, forbidden, any other error, no storage at all', () => {
  const f = flaky(), s = S.open(f);
  assert.deepStrictEqual(s.write('a', { b: 1 }), { ok: true });
  assert.equal(f.dump().a, '{"b":1}');
  f.fail('a'); assert.deepStrictEqual(s.write('a', 2), { ok: false, code: 'quota' });
  f.fail('a', denied()); assert.equal(s.write('a', 2).code, 'blocked');
  f.fail('a', new Error('disk on fire')); assert.equal(s.write('a', 2).code, 'io');
  assert.equal(f.dump().a, '{"b":1}');           // none of them changed what was stored
  assert.deepStrictEqual(S.open(null).write('a', 1), { ok: false, code: 'gone' });
  assert.equal(S.open(null, 'blocked').write('a', 1).code, 'blocked');
  assert.equal(S.open(null).state, 'gone');
  assert.equal(S.open(S.memory()).state, 'ok');
});

test('a value with no text form is refused instead of being stored broken', () => {
  const f = S.memory(), s = S.open(f);
  assert.equal(s.write('a', undefined).code, 'io');
  assert.equal(f.getItem('a'), null);
});

test('a damaged key is never written over until a person confirms; then it is', () => {
  const f = flaky({ list: 'broken' }), s = S.open(f);
  s.read('list', isList, []);
  assert.deepStrictEqual(s.write('list', [1]), { ok: false, code: 'damaged' });
  assert.equal(f.dump().list, 'broken');
  assert.equal(s.confirm('list'), true);
  assert.deepStrictEqual(s.write('list', [1]), { ok: true });
  assert.equal(f.dump().list, '[1]');
  assert.equal(s.raw('list'), null);
  assert.equal(s.confirm('never'), false);
});

test('writeAll: each key lands or fails on its own, and the ones that failed come back', () => {
  const f = flaky();
  f.fail('b'); f.fail('d', denied());
  const s = S.open(f);
  assert.deepStrictEqual(s.writeAll({ a: 1, b: 2, c: 3, d: 4 }), { b: 'quota', d: 'blocked' });
  assert.deepStrictEqual(f.dump(), { a: '1', c: '3' });   // not atomic: a and c are in, b and d are not
});

test('why(): told apart by error name and by the legacy numeric codes', () => {
  assert.equal(S.why(quota()), 'quota');
  assert.equal(S.why(Object.assign(new Error('x'), { code: 1014 })), 'quota');
  assert.equal(S.why(denied()), 'blocked');
  assert.equal(S.why(new Error('x')), 'io');
  assert.equal(S.why(undefined), 'gone');
});

test('detect(): no localStorage is gone, one that throws is blocked, one that answers is ok', () => {
  const had = global.localStorage;
  try {
    delete global.localStorage;
    assert.deepStrictEqual(S.detect(), { backend: null, state: 'gone' });
    global.localStorage = { getItem: () => { throw denied(); }, setItem: () => { throw denied(); } };
    assert.deepStrictEqual(S.detect(), { backend: null, state: 'blocked' });
    const m = S.memory();
    global.localStorage = m;
    assert.deepStrictEqual(S.detect(), { backend: m, state: 'ok' });
  } finally {
    if (had === undefined) delete global.localStorage; else global.localStorage = had;
  }
});
