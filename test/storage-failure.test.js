// Storage write failures must be visible and recoverable: a word-list change or a round of
// learning records that did not land is never reported as saved, never half-applied, and can
// be retried. Runs the real words.js and the real app.js (tools/lib/app-harness.js) against a
// localStorage stand-in whose setItem can be told to fail.
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('../tools/lib/app-harness.js');

const WORDS = 'kanadrill:v1:userWords';
const K = k => 'kanadrill:v1:' + k;
const OLD = [{ k: 'かばん', m: '书包', s: 'h' }];
const NEKO = { k: 'ねこ', m: '猫', s: 'h' };
const quota = () => Object.assign(new Error('The quota has been exceeded.'), { name: 'QuotaExceededError', code: 22 });
const denied = () => Object.assign(new Error('The operation is insecure.'), { name: 'SecurityError' });
const today = () => { const d = new Date(); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };

// a localStorage stand-in: a Map, and a list of failures to throw for one key, N times
function fakeStorage(init = {}, opts = {}) {
  const m = new Map(Object.entries(init));
  const fails = [];
  return {
    getItem: k => { if (opts.denied) throw denied(); return m.has(k) ? m.get(k) : null; },
    setItem: (k, v) => {
      if (opts.denied) throw denied();
      const f = fails.find(x => x.key === k && x.times > 0);
      if (f) { f.times--; throw f.error; }
      m.set(k, String(v));
    },
    removeItem: k => m.delete(k),
    fail: (key, error = quota(), times = 1) => fails.push({ key, error, times }),
    raw: k => (m.has(k) ? m.get(k) : null),
    dump: () => Object.fromEntries(m),
  };
}

// a fresh copy of words.js reading the given storage (it looks at localStorage once, at load)
function words(storage) {
  if (storage) global.localStorage = storage; else delete global.localStorage;
  delete require.cache[require.resolve('../words.js')];
  return require('../words.js');
}
const keys = uw => uw.words.map(w => w.k);
const text = html => String(html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

/* ---------- the word list itself (words.js) ---------- */

test('word list: QuotaExceededError on add - the list is unchanged and the result says so', () => {
  const s = fakeStorage({ [WORDS]: JSON.stringify(OLD) }), uw = words(s);
  s.fail(WORDS);
  const r = uw.add([NEKO]);
  assert.equal(r.ok, false);
  assert.equal(r.code, 'quota');
  assert.deepStrictEqual(keys(uw), ['かばん']);
  assert.equal(s.raw(WORDS), JSON.stringify(OLD));
});

test('word list: QuotaExceededError on remove - the list is unchanged and the result says so', () => {
  const s = fakeStorage({ [WORDS]: JSON.stringify([...OLD, NEKO]) }), uw = words(s);
  s.fail(WORDS);
  const r = uw.remove('かばん');
  assert.equal(r.ok, false);
  assert.equal(r.code, 'quota');
  assert.deepStrictEqual(keys(uw), ['かばん', 'ねこ']);
  assert.equal(s.raw(WORDS), JSON.stringify([...OLD, NEKO]));
});

test('word list: QuotaExceededError on clear - the list is unchanged and the result says so', () => {
  const s = fakeStorage({ [WORDS]: JSON.stringify(OLD) }), uw = words(s);
  s.fail(WORDS);
  const r = uw.clear();
  assert.equal(r.ok, false);
  assert.equal(r.code, 'quota');
  assert.deepStrictEqual(keys(uw), ['かばん']);
  assert.equal(s.raw(WORDS), JSON.stringify(OLD));
});

test('word list: SecurityError on a change is reported as blocked, the list is unchanged', () => {
  const s = fakeStorage({ [WORDS]: JSON.stringify(OLD) }), uw = words(s);
  s.fail(WORDS, denied());
  const r = uw.add([NEKO]);
  assert.equal(r.ok, false);
  assert.equal(r.code, 'blocked');
  assert.deepStrictEqual(keys(uw), ['かばん']);
});

test('word list: after the failure is over, retrying twice leaves the word in exactly once, also after a reload', () => {
  const s = fakeStorage({ [WORDS]: JSON.stringify(OLD) }), uw = words(s);
  s.fail(WORDS);
  assert.equal(uw.add([NEKO]).ok, false);
  assert.equal(uw.add([NEKO]).ok, true);            // retry
  assert.equal(uw.add([NEKO]).ok, true);            // a second retry adds nothing
  assert.deepStrictEqual(keys(uw), ['かばん', 'ねこ']);
  assert.deepStrictEqual(keys(words(s)), ['かばん', 'ねこ']);   // reload from the storage
});

test('word list: export and import again keeps the textbook fields', () => {
  const uw = words(fakeStorage());
  uw.add(uw.parse('1 中国（ちゅうごく）①［名］', null).added);
  const backup = uw.exportText();
  assert.equal(uw.clear().ok, true);
  uw.add(uw.parse(backup, null).added);
  assert.deepStrictEqual(uw.words, [{ k: 'ちゅうごく', m: '', s: 'h', km: '中国', pt: '①', cat: '名' }]);
});

test('word list: without any storage (a node script that attached none) a change is refused, not pretended', () => {
  const uw = words(null);
  const r = uw.add([NEKO]);
  assert.equal(r.ok, false);
  assert.equal(r.code, 'gone');
  assert.deepStrictEqual(keys(uw), []);
});

for (const [name, raw] of [['corrupt JSON', '{"k":"'], ['a JSON object', '{"a":1}'], ['a JSON array of the wrong things', '[1,"x"]'], ['a JSON string', '"text"'], ['JSON null', 'null']]) {
  test(`word list: ${name} where the list should be - kept as it is, reported, never written over`, () => {
    const s = fakeStorage({ [WORDS]: raw }), uw = words(s);
    assert.deepStrictEqual(keys(uw), []);
    const r = uw.add([NEKO]);
    assert.equal(r.ok, false);
    assert.equal(r.code, 'damaged');
    assert.equal(s.raw(WORDS), raw);
    assert.equal(uw.stored.damaged, raw);          // the original can still be handed to the user
  });
}

test('word list: entries that do not hold are left out, the rest is usable; writing waits for a confirmation', () => {
  const raw = JSON.stringify([...OLD, { k: 5 }, null]);
  const s = fakeStorage({ [WORDS]: raw }), uw = words(s);
  assert.deepStrictEqual(keys(uw), ['かばん']);
  assert.equal(uw.add([NEKO]).code, 'damaged');
  assert.equal(s.raw(WORDS), raw);
  assert.equal(uw.confirmDamaged().ok, true);      // the person has looked at it and agreed
  assert.deepStrictEqual(JSON.parse(s.raw(WORDS)), [OLD[0]]);
  assert.equal(uw.add([NEKO]).ok, true);
  assert.deepStrictEqual(keys(words(s)), ['かばん', 'ねこ']);
});

/* ---------- the page: pasting a word list ---------- */

test('paste import under QuotaExceededError: nothing added, no success message, the text stays and can be retried', () => {
  const s = fakeStorage({ [WORDS]: JSON.stringify(OLD) }), a = boot(s);
  s.fail(WORDS);
  a.run(`$('uwText').value = 'ねこ,猫'; $('btnUwAdd').onclick()`);
  assert.deepStrictEqual(a.json('UserWords.words.map(w => w.k)'), ['かばん']);
  assert.equal(s.raw(WORDS), JSON.stringify(OLD));
  const msg = text(a.el('uwMsg').innerHTML);
  assert.ok(!msg.includes('✓'), msg);
  assert.ok(msg.includes('没有保存'), msg);
  assert.equal(a.json(`$('uwText').value`), 'ねこ,猫');
  // the browser takes writes again: retry twice, then refresh
  const retry = a.el('btnUwRetry').onclick;
  assert.equal(typeof retry, 'function');
  retry();
  retry();
  assert.deepStrictEqual(a.json('UserWords.words.map(w => w.k)'), ['かばん', 'ねこ']);
  assert.deepStrictEqual(boot(s).json('UserWords.words.map(w => w.k)'), ['かばん', 'ねこ']);
});

test('file import under QuotaExceededError: the file is not lost, nothing is added, retry brings it in once', () => {
  const s = fakeStorage({ [WORDS]: JSON.stringify(OLD) }), a = boot(s);
  s.fail(WORDS);
  // the file picker cannot be driven from here: hand the handler what it would be given
  const file = `{ name: 'words.txt', text: async () => 'ねこ,猫' }`;
  return a.run(`$('uwFile').onchange({ target: { files: [${file}], value: 'x' } })`).then(() => {
    assert.deepStrictEqual(a.json('UserWords.words.map(w => w.k)'), ['かばん']);
    assert.equal(s.raw(WORDS), JSON.stringify(OLD));
    const msg = text(a.el('uwMsg').innerHTML);
    assert.ok(!msg.includes('✓') && msg.includes('没有保存'), msg);
    const retry = a.el('btnUwRetry').onclick;
    assert.equal(typeof retry, 'function');
    retry();
    retry();
    assert.deepStrictEqual(a.json('UserWords.words.map(w => w.k)'), ['かばん', 'ねこ']);
    assert.deepStrictEqual(boot(s).json('UserWords.words.map(w => w.k)'), ['かばん', 'ねこ']);
  });
});

test('removing a word under QuotaExceededError: the word stays, no silence', () => {
  const s = fakeStorage({ [WORDS]: JSON.stringify([...OLD, NEKO]) }), a = boot(s);
  s.fail(WORDS);
  a.fire('uwList', 'click', { target: { closest: () => ({ dataset: { del: 'かばん' } }) } });
  assert.deepStrictEqual(a.json('UserWords.words.map(w => w.k)'), ['かばん', 'ねこ']);
  assert.equal(s.raw(WORDS), JSON.stringify([...OLD, NEKO]));
  assert.ok(text(a.el('uwMsg').innerHTML).includes('没有删除'), a.el('uwMsg').innerHTML);
});

test('clearing the word list under QuotaExceededError: the list stays, it does not say 已清空', () => {
  const s = fakeStorage({ [WORDS]: JSON.stringify(OLD) }), a = boot(s);
  s.fail(WORDS);
  a.run('uwClearArmed = Date.now() - 1000');        // the second click of the double-click confirm
  a.el('btnUwClear').onclick();
  assert.deepStrictEqual(a.json('UserWords.words.map(w => w.k)'), ['かばん']);
  assert.equal(s.raw(WORDS), JSON.stringify(OLD));
  const msg = a.el('uwMsg').textContent;
  assert.ok(!msg.includes('已清空') && msg.includes('没有清空'), msg);
});

/* ---------- the page: a round of learning records ---------- */

function seeded() {
  return fakeStorage({
    [K('bank')]: JSON.stringify({ r: {} }),
    [K('hist')]: JSON.stringify([{ t: 1, mode: 'r', label: '旧记录', ok: 1, total: 1, s: 5 }]),
    [K('day')]: JSON.stringify({ d: today(), n: 4, streak: 2 }),
  });
}
// one wrong typed answer, which ends the set
const play = a => { a.start([{ k: 'さかな', r: 'sakana', m: '', s: 'h', kind: 'word' }], 'r'); a.type('x'); a.next(); };

test('the third learning key fails once: the page says not fully saved; retried twice, everything is counted once', () => {
  const s = seeded(), a = boot(s);
  s.fail(K('kana'));                               // bank, stat, kana, hist, day: the third write
  play(a);
  const note = a.el('resSaveNote').innerHTML || '';
  assert.ok(note.includes('没有完全保存') && note.includes('假名统计'), note);
  assert.equal(s.raw(K('kana')), null);           // nothing stored for kana yet: the write did not land
  assert.equal(JSON.parse(s.raw(K('hist'))).length, 2);
  // retry twice: the snapshot is written, the settlement does not run again
  const before = a.json('JSON.stringify(stat)');
  a.el('btnResave').onclick();
  a.el('btnResave').onclick();
  assert.equal(a.json('JSON.stringify(stat)'), before);
  // the answer "x" is wrong at さ only: か and な are right
  assert.deepStrictEqual(JSON.parse(s.raw(K('kana'))), { さ: [0, 1], か: [1, 0], な: [1, 0] });
  assert.deepStrictEqual(JSON.parse(s.raw(K('bank'))), { r: { さかな: { w: 1, s: 0 } }, d: {} });
  assert.equal(JSON.parse(s.raw(K('hist'))).length, 2);
  assert.deepStrictEqual(JSON.parse(s.raw(K('day'))), { d: today(), n: 5, streak: 2 });
  // and that is what a refresh reads back
  const b = boot(s);
  assert.deepStrictEqual(b.json('hist.length'), 2);
  assert.deepStrictEqual(b.json('bank'), { r: { さかな: { w: 1, s: 0 } }, d: {} });
  assert.deepStrictEqual(b.json('day.n'), 5);
  assert.deepStrictEqual(b.json('kstat'), { さ: [0, 1], か: [1, 0], な: [1, 0] });
});

test('every key from the third on fails until the browser recovers: the retry writes all of them once', () => {
  const s = seeded(), a = boot(s);
  s.fail(K('kana')); s.fail(K('hist')); s.fail(K('day'));
  play(a);
  const note = a.el('resSaveNote').innerHTML || '';
  assert.ok(note.includes('没有完全保存') && note.includes('假名统计') && note.includes('最近成绩') && note.includes('当日'), note);
  assert.equal(s.raw(K('hist')), JSON.stringify([{ t: 1, mode: 'r', label: '旧记录', ok: 1, total: 1, s: 5 }]));
  a.el('btnResave').onclick();
  assert.equal(JSON.parse(s.raw(K('hist'))).length, 2);
  assert.equal(JSON.parse(s.raw(K('day'))).n, 5);
  assert.deepStrictEqual(JSON.parse(s.raw(K('kana'))), { さ: [0, 1], か: [1, 0], な: [1, 0] });
  assert.equal(a.el('resSaveNote').hidden, true);
});

test('a later round that saves clears what was waiting; it is never written over an older snapshot', () => {
  const s = seeded(), a = boot(s);
  s.fail(K('day'), quota(), 1);
  play(a);
  assert.equal(JSON.parse(s.raw(K('day'))).n, 4);   // this round's day did not land
  play(a);                                          // next round: everything lands
  assert.equal(JSON.parse(s.raw(K('day'))).n, 6);
  assert.equal(JSON.parse(s.raw(K('hist'))).length, 3);
});

/* ---------- the page: access denied, damaged values ---------- */

test('SecurityError on every access: the page starts, nothing is reported saved, nothing throws', () => {
  const s = fakeStorage({}, { denied: true }), a = boot(s);
  a.run(`$('uwText').value = 'ねこ,猫'; $('btnUwAdd').onclick()`);
  const msg = text(a.el('uwMsg').innerHTML);
  assert.ok(!msg.includes('✓') && msg.includes('没有保存'), msg);
  assert.deepStrictEqual(a.json('UserWords.words.map(w => w.k)'), []);
  play(a);
  assert.ok((a.el('resSaveNote').innerHTML || '').includes('没有完全保存'), a.el('resSaveNote').innerHTML);
  assert.ok(a.el('storeNotice').hidden === false);
});

test('corrupt JSON and a wrong structure in the learning keys: the page starts, the rest is readable, nothing is written over', () => {
  const s = seeded();
  s.setItem(K('bank'), '{"r":');
  s.setItem(K('hist'), '{"a":1}');
  s.setItem(K('kana'), JSON.stringify({ か: [1, 2] }));
  s.setItem(WORDS, JSON.stringify(OLD));
  const a = boot(s);
  assert.deepStrictEqual(a.json('bank'), { r: {}, d: {} });
  assert.deepStrictEqual(a.json('hist'), []);
  assert.deepStrictEqual(a.json('kstat'), { か: [1, 2] });          // the v1 data that is fine stays readable
  assert.deepStrictEqual(a.json('UserWords.words.map(w => w.k)'), ['かばん']);
  play(a);
  assert.equal(s.raw(K('bank')), '{"r":');                         // the damaged text is still there
  assert.equal(s.raw(K('hist')), '{"a":1}');
  assert.ok((a.el('resSaveNote').innerHTML || '').includes('没有完全保存'), a.el('resSaveNote').innerHTML);
  // the person confirms: the damaged text is replaced by what is readable now
  a.el('btn-confirm-bank').onclick();
  a.el('btn-confirm-hist').onclick();
  assert.deepStrictEqual(JSON.parse(s.raw(K('bank'))), { r: { さかな: { w: 1, s: 0 } }, d: {} });
  assert.equal(JSON.parse(s.raw(K('hist'))).length, 1);
  // か was already there (1 right, 2 wrong) and is right again this round
  assert.deepStrictEqual(JSON.parse(s.raw(K('kana'))), { か: [2, 2], さ: [0, 1], な: [1, 0] });
});

test('clearing the wrong-word book under QuotaExceededError keeps the book, in memory and on disk', () => {
  const s = fakeStorage({ [K('bank')]: JSON.stringify({ r: { さかな: { w: 2, s: 0 } }, d: {} }) }), a = boot(s);
  s.fail(K('bank'));
  a.run('clearArmed = Date.now() - 1000');
  a.el('btnClear').onclick();
  assert.deepStrictEqual(a.json('bank'), { r: { さかな: { w: 2, s: 0 } }, d: {} });
  assert.equal(s.raw(K('bank')), JSON.stringify({ r: { さかな: { w: 2, s: 0 } }, d: {} }));
  assert.ok(text(a.el('bankInfo').innerHTML || a.el('bankInfo').textContent).includes('没有清空'), 'the page says the book was not cleared');
});

test('a setting that does not save is not silently dropped', () => {
  const s = seeded(), a = boot(s);
  const before = s.raw(K('settings'));           // the page saves its settings once when it starts
  s.fail(K('settings'));
  a.run('afterSetting()');                        // and again on every setting the user changes
  assert.equal(s.raw(K('settings')), before);
  assert.ok(a.el('storeNotice').hidden === false);
  assert.ok(text(a.el('storeMsg').innerHTML).includes('设置'), a.el('storeMsg').innerHTML);
});

/* ---------- the notice: live buttons, untouched originals, old data that is only shorter ---------- */

test('a damaged word list: its raw text can be downloaded untouched, and confirmed away', async () => {
  const raw = '{"k":"';
  const s = fakeStorage({ [WORDS]: raw }), a = boot(s);
  assert.equal(a.el('storeNotice').hidden, false);
  for (const id of ['btn-raw-words', 'btn-confirm-words']) assert.equal(typeof a.el(id).onclick, 'function', id + ' must do something when pressed');
  a.el('btn-raw-words').onclick();
  const d = a.downloads();
  assert.equal(d.length, 1);
  assert.equal(d[0].name, '我的单词表.原值.txt');
  assert.equal(await d[0].blob.text(), raw);
  assert.equal(s.raw(WORDS), raw);                 // looking at it changes nothing
  a.el('btn-confirm-words').onclick();
  assert.equal(s.raw(WORDS), '[]');
  assert.equal(a.el('storeNotice').hidden, true);
});

test('a damaged learning key offers its raw text and a confirmation; the other keys are not touched', async () => {
  const s = seeded();
  s.setItem(K('hist'), '{"a":1}');
  const a = boot(s), before = s.dump();
  assert.equal(typeof a.el('btn-raw-hist').onclick, 'function');
  assert.equal(typeof a.el('btn-confirm-hist').onclick, 'function');
  a.el('btn-raw-hist').onclick();
  assert.equal(await a.downloads()[0].blob.text(), '{"a":1}');
  assert.deepStrictEqual(s.dump(), before);
  a.el('btn-confirm-hist').onclick();
  assert.equal(s.raw(K('hist')), '[]');
  for (const k of Object.keys(before)) if (k !== K('hist')) assert.equal(s.raw(k), before[k], k);
  assert.equal(a.el('storeNotice').hidden, true);
});

test('a book saved before the dictation mode existed (only r) still starts; it is old data, not damage', () => {
  const s = seeded();
  s.setItem(K('bank'), JSON.stringify({ r: { ねこ: { w: 1, s: 0 } } }));
  const a = boot(s);
  assert.deepStrictEqual(a.json('bank'), { r: { ねこ: { w: 1, s: 0 } }, d: {} });
  assert.equal(a.el('storeNotice').hidden, true);
  play(a);
  assert.deepStrictEqual(JSON.parse(s.raw(K('bank'))), { r: { ねこ: { w: 1, s: 0 }, さかな: { w: 1, s: 0 } }, d: {} });
});

test('settings of the wrong shape (kanaTypes is not a list): the page starts on defaults and the stored text waits', () => {
  const s = seeded();
  s.setItem(K('settings'), JSON.stringify({ kanaTypes: 5 }));
  const a = boot(s);
  assert.deepStrictEqual(a.json('[...settings.kanaTypes]'), ['sei', 'dak', 'han', 'yo']);
  assert.equal(s.raw(K('settings')), JSON.stringify({ kanaTypes: 5 }));
  assert.equal(typeof a.el('btn-confirm-settings').onclick, 'function');
  a.el('btn-confirm-settings').onclick();
  assert.deepStrictEqual(JSON.parse(s.raw(K('settings'))).kanaTypes, ['sei', 'dak', 'han', 'yo']);
});

test('finishing a set a second time saves nothing more', () => {
  const s = seeded(), a = boot(s);
  play(a);
  const before = s.dump();
  a.run('finish(); next(); finish();');
  assert.deepStrictEqual(s.dump(), before);
});

test('what was typed is cleared only after it is in the list - and never when the import came from a file', async () => {
  const s = fakeStorage({ [WORDS]: JSON.stringify(OLD) }), a = boot(s);
  a.run(`$('uwText').value = 'ねこ,猫'; $('btnUwAdd').onclick()`);
  assert.equal(a.json(`$('uwText').value`), '');
  a.run(`$('uwText').value = 'まだ書いていないメモ'`);
  await a.run(`$('uwFile').onchange({ target: { files: [{ name: 'words.txt', text: async () => 'いぬ,狗' }], value: 'x' } })`);
  assert.ok(text(a.el('uwMsg').innerHTML).includes('✓ 导入 1 条'), a.el('uwMsg').innerHTML);
  assert.equal(a.json(`$('uwText').value`), 'まだ書いていないメモ');
});
