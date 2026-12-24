// Loading the real page scripts - app.js included - inside a vm context with a minimal
// fake DOM, so a whole quiz (answer -> record -> undo -> result page -> kana stats ->
// localStorage) runs under node --test with no browser and no dependencies. Native JS only.
//
// The recognisers are stand-ins: every box verdict is whatever the test queued in
// `recog.pad`, and the whole-word pass hands back the rescue list queued in `recog.rescued`,
// so a test never depends on what the ink looks like. Everything else - tokenising,
// settling, undo, stats, storage - is the shipped code.
const fs = require('fs');
const path = require('path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..', '..');
// page scripts in index.html order; the three recognisers are stand-ins defined in boot()
const SCRIPTS = ['storage.js', 'check.js', 'data.js', 'words.js', 'lessons.js', 'strokes.js', 'app.js'];

// a canvas 2d context takes any call and any property write
const fakeCtx = () => new Proxy({}, {
  get: (t, p) => (p in t ? t[p] : (t[p] = () => {})),
  set: (t, p, v) => { t[p] = v; return true; },
});

function fakeElement(tag) {
  const listeners = {};
  const el = {
    tagName: tag, style: { setProperty() {} }, dataset: {}, hidden: false, disabled: false, clientWidth: 800,
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    appendChild(c) { return c; }, append() {}, setAttribute() {},
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    querySelector: () => fakeElement('div'), querySelectorAll: () => [],
    insertAdjacentHTML() {}, closest: () => null, focus() {}, remove() {}, click() {},
  };
  if (tag === 'canvas') el.getContext = fakeCtx;
  el._listeners = listeners;
  return el;
}

// one localStorage, shared by as many "page loads" as a test needs
function makeStorage(init = {}) {
  const m = new Map(Object.entries(init));
  return {
    getItem: k => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: k => { m.delete(k); },
    clear: () => m.clear(),
    dump: () => Object.fromEntries(m),
  };
}

// per-kana difference of two kana stat tables, e.g. { か: [0, 1] }; unchanged kana are dropped
function kanaDelta(before = {}, after = {}) {
  const out = {};
  for (const k of Object.keys(after)) {
    const d = after[k].map((v, i) => v - ((before[k] || [0, 0])[i] || 0));
    if (d[0] || d[1]) out[k] = d;
  }
  return out;
}

// one page load of the app, on the given storage. root is the directory holding the page
// scripts when that is not this checkout (a snapshot, an isolated copy)
function boot(storage = makeStorage(), root = ROOT) {
  const els = new Map();
  const timers = [];
  const anchors = [], blobs = [];       // what the page created for a download, and the data it holds
  const recog = {
    pad: [],        // per-box ok flags, consumed in box order; a missing flag counts as ok
    rescued: [],    // box positions the whole-word pass lets through
  };
  const document = {
    getElementById: id => { if (!els.has(id)) els.set(id, fakeElement('#' + id)); return els.get(id); },
    createElement: tag => { const el = fakeElement(tag); anchors.push(el); return el; },
    createTextNode: () => ({}),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    body: fakeElement('body'),
    documentElement: fakeElement('html'),
  };
  const sandbox = {
    document,
    localStorage: storage,
    location: { hash: '', pathname: '/', search: '' },
    history: { replaceState() {} },
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    matchMedia: () => ({ matches: true }),      // no fade: a box mark redraws at once
    requestAnimationFrame: () => 0,
    performance,
    console,
    // timers are recorded, never fired: the test drives next() itself
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    scrollTo() {}, addEventListener() {},
    // a download is an <a download> pointing at an object URL of a Blob: keep both, so a test can
    // read back what the page offered
    Blob,
    URL: { createObjectURL: blob => { blobs.push(blob); return 'blob:' + blobs.length; }, revokeObjectURL() {} },
  };
  sandbox.window = sandbox;
  // recognition stand-ins; app.js binds verifyBox to them at load and calls WordRecog at check time
  sandbox.KanaRecog = { verify: () => ({ ok: true, candidates: [] }) };
  sandbox.KanaMultiFeat = {
    verifyKanaMulti: () => {
      const ok = recog.pad.length ? recog.pad.shift() : true;
      return { ok, expected: '', recognized: '', candidates: [], reason: ok ? '' : 'shape', looksLike: '' };
    },
  };
  sandbox.WordRecog = {
    jointVerdict: results => {
      const failed = results.map((r, i) => (r.ok ? -1 : i)).filter(i => i >= 0);
      const rescued = recog.rescued.filter(i => failed.includes(i));
      return { word: null, ok: failed.every(i => rescued.includes(i)), rescued };
    },
  };
  const ctx = vm.createContext(sandbox);
  const run = (code, filename) => vm.runInContext(code, ctx, { filename });
  for (const f of SCRIPTS) {
    const file = path.join(root, f);
    if (fs.existsSync(file)) run(fs.readFileSync(file, 'utf8'), f);   // an older tree has no storage.js
  }

  return {
    storage, recog, timers, el: document.getElementById,
    // evaluate inside the page; the top-level lets/consts of app.js are reachable
    run,
    // evaluate and bring the result back as plain data (the page's objects are from another realm)
    json: code => JSON.parse(run(`JSON.stringify(${code})`)),
    // kana stats as persisted, i.e. what the next page load will read
    stored: () => JSON.parse(storage.getItem('kanadrill:v1:kana') || 'null'),
    // start a quiz on fixed items; mode 'd' handwriting, 'r' typed, 'm' choice
    start(items, mode) {
      run(`settings.mode = ${JSON.stringify(mode)}; startQuiz(${JSON.stringify(items)}, 'harness', {})`);
    },
    // handwriting: ink in every box, then 核对 - the stand-ins answer from recog.pad / recog.rescued
    write() { run('pad.boxes.forEach(st => { st.strokes = [[[10, 10], [20, 20]]]; }); padSync(); padCheck()'); },
    type(ans) { run(`$('qInput').value = ${JSON.stringify(ans)}; submit()`); },
    // wrote it on paper, looked at the answer and graded it yourself
    paper(ok) { run(`reveal(); lockUntil = 0; judge(${!!ok})`); },   // judge() has a 250ms anti-misclick lock
    pick(right) {
      const q = 'quiz.items[quiz.i].k';
      const idx = right ? `quiz.mcq.indexOf(${q})` : `quiz.mcq.findIndex(k => k !== ${q})`;
      run(`mcqPick(${idx})`);
    },
    giveup() { run('$("btnGiveup").onclick()'); },
    next() { run('next()'); },
    // the undo link (改判), whatever it is bound to at this moment
    undo() { run('$("btnUndo").onclick()'); },
    // run the listeners an element was given through addEventListener (e.g. the word list's ×)
    fire(id, type, event) { (els.get(id)._listeners[type] || []).forEach(fn => fn(event)); },
    // what the page offered for download so far: [{ name, blob }] - blob.text() gives the content
    downloads: () => anchors.filter(el => el.download).map(el => ({ name: el.download, blob: blobs[+el.href.slice(5) - 1] })),
  };
}

module.exports = { boot, makeStorage, kanaDelta };
