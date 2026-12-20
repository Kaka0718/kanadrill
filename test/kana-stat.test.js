// kana-level statistics: a wrong word must not mark every kana of that word wrong.
// Drives the real app.js (tools/lib/app-harness.js) with constructed per-box verdicts, the
// way padCheck receives them from the recogniser, then compares three views of the same
// quiz: the result page, the in-memory kana stats, and what lands in localStorage.
const test = require('node:test');
const assert = require('node:assert/strict');
const { toRomaji } = require('../check.js');
const { boot, makeStorage, kanaDelta } = require('../tools/lib/app-harness.js');

const item = k => ({ k, r: toRomaji(k), m: '', s: 'h', kind: 'word' });

// answer every item in turn and let the quiz finish; answers(app, i) may undo before answering.
// Returns the app and the per-kana change the quiz left in the in-memory stats.
function quiz(storage, ks, mode, answers) {
  const app = boot(storage);
  const before = app.json('kstat');
  const items = ks.map(item);
  app.start(items, mode);
  items.forEach((it, i) => { answers(app, i); app.next(); });
  return { app, delta: kanaDelta(before, app.json('kstat')) };
}

/* ---------- handwriting: position by position ---------- */

test('さかな with only the middle box wrong: か is the one kana counted wrong', () => {
  const { app, delta } = quiz(makeStorage(), ['さかな'], 'd', app => {
    app.recog.pad.push(true, false, true);
    app.write();
  });
  assert.deepStrictEqual(delta, { さ: [1, 0], か: [0, 1], な: [1, 0] });
  assert.equal(app.el('resWeak').hidden, false);
  assert.equal(app.el('resWeak').innerHTML, '本组出错的假名：<b lang="ja">か</b>×1');
});

test('ここ with only the second box wrong: one こ right, one こ wrong', () => {
  const second = quiz(makeStorage(), ['ここ'], 'd', app => { app.recog.pad.push(true, false); app.write(); });
  assert.deepStrictEqual(second.delta, { こ: [1, 1] });
  const first = quiz(makeStorage(), ['ここ'], 'd', app => { app.recog.pad.push(false, true); app.write(); });
  assert.deepStrictEqual(first.delta, { こ: [1, 1] });
  const both = quiz(makeStorage(), ['ここ'], 'd', app => { app.recog.pad.push(false, false); app.write(); });
  assert.deepStrictEqual(both.delta, { こ: [0, 2] });
});

test('きゃく with the small ゃ wrong: きゃ is wrong once, く is right', () => {
  const small = quiz(makeStorage(), ['きゃく'], 'd', app => { app.recog.pad.push(true, false, true); app.write(); });
  assert.deepStrictEqual(small.delta, { きゃ: [0, 1], く: [1, 0] });
  // both boxes of the syllable failing is still one wrong きゃ
  const both = quiz(makeStorage(), ['きゃく'], 'd', app => { app.recog.pad.push(false, false, true); app.write(); });
  assert.deepStrictEqual(both.delta, { きゃ: [0, 1], く: [1, 0] });
});

test('a box with no kana of its own (っ, ー) fails: the kana around it stay right', () => {
  const sokuon = quiz(makeStorage(), ['サッカー'], 'd', app => { app.recog.pad.push(true, false, true, true); app.write(); });
  assert.deepStrictEqual(sokuon.delta, { サ: [1, 0], カ: [1, 0] });
  const chouon = quiz(makeStorage(), ['サッカー'], 'd', app => { app.recog.pad.push(true, true, true, false); app.write(); });
  assert.deepStrictEqual(chouon.delta, { サ: [1, 0], カ: [1, 0] });
  const kana = quiz(makeStorage(), ['サッカー'], 'd', app => { app.recog.pad.push(true, true, false, true); app.write(); });
  assert.deepStrictEqual(kana.delta, { サ: [1, 0], カ: [0, 1] });
});

/* ---------- whole-word rescue ---------- */

test('a box the whole-word pass rescued is not a wrong kana', () => {
  const { app, delta } = quiz(makeStorage(), ['さかな'], 'd', app => {
    app.recog.pad.push(true, false, true); app.recog.rescued.push(1);
    app.write();
  });
  assert.deepStrictEqual(delta, { さ: [1, 0], か: [1, 0], な: [1, 0] });
  assert.equal(app.json('quiz.records[0].ok'), true);
  assert.equal(app.el('resWeak').hidden, true);
  assert.equal(app.el('resWeak').innerHTML, '');
});

test('a rescued box next to one nobody rescued: only the unrescued box is a wrong kana', () => {
  const { app, delta } = quiz(makeStorage(), ['さかな'], 'd', app => {
    app.recog.pad.push(false, false, true); app.recog.rescued.push(0);
    app.write();
  });
  assert.deepStrictEqual(delta, { さ: [1, 0], か: [0, 1], な: [1, 0] });
  assert.equal(app.json('quiz.records[0].ok'), false);
  assert.equal(app.el('resWeak').innerHTML, '本组出错的假名：<b lang="ja">か</b>×1');
});

/* ---------- no per-box evidence: question-level only ---------- */

test('graded on paper (right or wrong): kana stats untouched, the question still counted', () => {
  const { app, delta } = quiz(makeStorage(), ['さかな', 'ここ'], 'd', (app, i) => app.paper(i === 1));
  assert.deepStrictEqual(delta, {});
  assert.deepStrictEqual(app.json('kstat'), {});
  assert.deepStrictEqual(app.json('stat'), { さかな: [1, 1], ここ: [1, 0] });
  assert.deepStrictEqual(app.json('bank.d'), { さかな: { w: 1, s: 0 } });
  assert.deepStrictEqual(app.json('[quiz.ok, quiz.no]'), [1, 1]);
  assert.equal(app.el('resWeak').hidden, true);
});

test('multiple choice (right or wrong): kana stats untouched, the question still counted', () => {
  const { app, delta } = quiz(makeStorage(), ['さかな', 'ここ'], 'm', (app, i) => app.pick(i === 1));
  assert.deepStrictEqual(delta, {});
  assert.deepStrictEqual(app.json('stat'), { さかな: [1, 1], ここ: [1, 0] });
  assert.deepStrictEqual(app.json('bank.m'), { さかな: { w: 1, s: 0 } });
  assert.deepStrictEqual(app.json('[quiz.ok, quiz.no]'), [1, 1]);
});

test('giving up: kana stats untouched, the question still counted', () => {
  const { app, delta } = quiz(makeStorage(), ['さかな', 'ここ'], 'r', app => app.giveup());
  assert.deepStrictEqual(delta, {});
  assert.deepStrictEqual(app.json('stat'), { さかな: [1, 1], ここ: [1, 1] });
  assert.deepStrictEqual(app.json('[quiz.ok, quiz.no]'), [0, 2]);
});

/* ---------- typed answer: located at the kana it failed at ---------- */

test('a typed answer is located at the kana it failed at; the same kana elsewhere is not implicated', () => {
  const second = quiz(makeStorage(), ['ここ'], 'r', app => app.type('koka'));
  assert.deepStrictEqual(second.delta, { こ: [1, 1] });
  const middle = quiz(makeStorage(), ['さかな'], 'r', app => app.type('sagana'));
  assert.deepStrictEqual(middle.delta, { さ: [1, 0], か: [0, 1], な: [1, 0] });
  assert.equal(middle.app.el('resWeak').innerHTML, '本组出错的假名：<b lang="ja">か</b>×1');
  const right = quiz(makeStorage(), ['ここ'], 'r', app => app.type('koko'));
  assert.deepStrictEqual(right.delta, { こ: [2, 0] });
});

/* ---------- undo: settled once, by the final verdict ---------- */

test('改成写对了: the word is settled as correct, exactly once', () => {
  const { app, delta } = quiz(makeStorage(), ['さかな'], 'd', app => {
    app.recog.pad.push(true, false, true);
    app.write();
    app.undo();                    // 点错了？改成写对了
  });
  assert.deepStrictEqual(delta, { さ: [1, 0], か: [1, 0], な: [1, 0] });
  assert.deepStrictEqual(app.json('[quiz.ok, quiz.no]'), [1, 0]);
  assert.deepStrictEqual(app.json('stat'), { さかな: [1, 0] });
  assert.deepStrictEqual(app.json('bank.d'), {});
  app.run('finish()');             // the result page cannot settle the records a second time
  assert.deepStrictEqual(app.json('kstat'), { さ: [1, 0], か: [1, 0], な: [1, 0] });
});

test('上一题其实写错了？改回: no kana evidence is left, only the question-level result changes', () => {
  const { app, delta } = quiz(makeStorage(), ['さかな', 'ここ'], 'd', (app, i) => {
    if (i === 1) app.undo();       // the previous word was in fact wrong
    app.recog.pad.push(...(i === 0 ? [true, true, true] : [true, true]));
    app.write();
  });
  // さかな is gone from the kana stats; ここ was written right, so both of its こ count
  assert.deepStrictEqual(delta, { こ: [2, 0] });
  assert.deepStrictEqual(app.json('[quiz.ok, quiz.no]'), [1, 1]);
  assert.deepStrictEqual(app.json('stat'), { さかな: [1, 1], ここ: [1, 0] });
  assert.deepStrictEqual(app.json('bank.d'), { さかな: { w: 1, s: 0 } });
});

test('flipped one way then back: the last verdict is the one that counts', () => {
  const { app, delta } = quiz(makeStorage(), ['さかな', 'ここ'], 'd', (app, i) => {
    if (i === 0) { app.recog.pad.push(true, false, true); app.write(); app.undo(); return; }   // wrong -> right
    app.undo();                    // right -> wrong again
    app.recog.pad.push(true, true);
    app.write();
  });
  assert.deepStrictEqual(delta, { こ: [2, 0] });
  assert.deepStrictEqual(app.json('[quiz.ok, quiz.no]'), [1, 1]);
});

/* ---------- storage ---------- */

test('the stored kana stats are the page\'s own, and the next load keeps counting on top of the old numbers', () => {
  const storage = makeStorage({ 'kanadrill:v1:kana': JSON.stringify({ か: [3, 2], さ: [5, 0], な: [0, 0] }) });
  // さ right, か wrong, な right - each on top of what was already stored
  const first = quiz(storage, ['さかな'], 'd', app => { app.recog.pad.push(true, false, true); app.write(); });
  assert.deepStrictEqual(first.app.json('kstat'), { か: [3, 3], さ: [6, 0], な: [1, 0] });
  assert.deepStrictEqual(JSON.parse(storage.getItem('kanadrill:v1:kana')), first.app.json('kstat'));
  assert.equal(first.app.el('resWeak').innerHTML, '本组出错的假名：<b lang="ja">か</b>×1');
  // a reload reads exactly that back and goes on from there
  const next = quiz(storage, ['ここ'], 'd', app => { app.recog.pad.push(true, false); app.write(); });
  assert.deepStrictEqual(next.delta, { こ: [1, 1] });
  assert.deepStrictEqual(next.app.json('kstat'), { か: [3, 3], さ: [6, 0], な: [1, 0], こ: [1, 1] });
  assert.deepStrictEqual(JSON.parse(storage.getItem('kanadrill:v1:kana')), next.app.json('kstat'));
});

/* ---------- what a record keeps ---------- */

test('a record says where its verdict came from and what backs it - never the ink', () => {
  const hand = quiz(makeStorage(), ['さかな', 'ここ'], 'd', (app, i) => {
    app.recog.pad.push(...(i === 0 ? [true, false, true] : [true, false]));
    if (i === 1) app.recog.rescued.push(1);
    app.write();
  });
  assert.deepStrictEqual(hand.app.json('quiz.records.map(r => [r.ok, r.self, r.ev])'), [
    [false, true, { src: 'hand', boxes: [true, false, true], rescued: [] }],
    [true, true, { src: 'hand', boxes: [true, false], rescued: [1] }],
  ]);
  assert.ok(!JSON.stringify(hand.app.json('quiz.records')).includes('strokes'));

  const paper = quiz(makeStorage(), ['さかな'], 'd', app => app.paper(false));
  assert.deepStrictEqual(paper.app.json('quiz.records.map(r => r.ev)'), [{ src: 'paper' }]);
  const mcq = quiz(makeStorage(), ['さかな'], 'm', app => app.pick(true));
  assert.deepStrictEqual(mcq.app.json('quiz.records.map(r => r.ev)'), [{ src: 'mcq' }]);
  const givenUp = quiz(makeStorage(), ['さかな'], 'r', app => app.giveup());
  assert.deepStrictEqual(givenUp.app.json('quiz.records.map(r => r.ev)'), [{ src: 'giveup' }]);
  const typed = quiz(makeStorage(), ['ここ', 'さかな'], 'r', (app, i) => app.type(i ? 'sakana' : 'koka'));
  assert.deepStrictEqual(typed.app.json('quiz.records.map(r => r.ev)'), [{ src: 'type', miss: 1 }, { src: 'type', miss: -1 }]);
  assert.deepStrictEqual(typed.app.json('quiz.records.map(r => r.ans)'), ['koka', 'sakana']);
});

test('the weak list counts kana over the whole set, most frequent first', () => {
  const { app, delta } = quiz(makeStorage(), ['さかな', 'かさ', 'ここ', 'ここ'], 'd', (app, i) => {
    app.recog.pad.push(...[[true, false, true], [false, true], [true, false], [true, false]][i]);
    app.write();
  });
  assert.deepStrictEqual(delta, { さ: [2, 0], か: [0, 2], な: [1, 0], こ: [2, 2] });
  assert.equal(app.el('resWeak').innerHTML, '本组出错的假名：<b lang="ja">か</b>×2 <b lang="ja">こ</b>×2');
});

test('a mixed set: each source contributes only what it can vouch for', () => {
  const { app, delta } = quiz(makeStorage(), ['さかな', 'ここ', 'さかな', 'かさ'], 'd', (app, i) => {
    if (i === 0) { app.recog.pad.push(true, false, true); app.write(); return; }       // hand: か wrong
    if (i === 1) { app.paper(false); return; }                                         // paper: no per-kana evidence
    if (i === 2) { app.undo(); }                                                       // the paper word was in fact right
    app.recog.pad.push(true, true, ...(i === 2 ? [true] : [])); app.write();           // hand: every box right
  });
  // さかな: さ ok, か wrong, な ok, then all right again; かさ: all right; ここ: paper only
  assert.deepStrictEqual(delta, { さ: [3, 0], か: [2, 1], な: [2, 0] });
  assert.deepStrictEqual(app.json('[quiz.ok, quiz.no]'), [3, 1]);
  // wrong once, right once: the bank keeps the word (two right in a row would remove it)
  assert.deepStrictEqual(app.json('bank.d'), { さかな: { w: 1, s: 1 } });
});
