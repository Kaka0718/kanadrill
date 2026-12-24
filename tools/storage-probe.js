// storage-failure probe: the real page in headless Chrome with a TEMPORARY browser profile
// (a fresh --user-data-dir, never the personal one), where writes are made to fail once for
// specific keys. Verifies, with the DOM and localStorage, that:
//   A. pasting a word list while it cannot be saved: no success message, the text is kept,
//      the list is unchanged; after the write works again, retrying twice puts the word in
//      exactly once
//   B. the same for a file import (the file content is kept)
//   C. finishing a round while the kana stats cannot be saved: the result page says so, and
//      the retry writes the kept snapshot once - history, the wrong-word book and the day's
//      count are each counted once
//   then a refresh: every key that landed is still there
//   node tools/storage-probe.js --run    run chrome, print the report, exit 1 on any mismatch
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');

const root = path.join(__dirname, '..');

const PROBE = `(function () {
  const out = [];
  const log = (k, v) => out.push(k + ': ' + (typeof v === 'string' ? v : JSON.stringify(v)));
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const $ = id => document.getElementById(id);
  const txt = el => (el ? el.textContent.replace(/\\s+/g, ' ').trim() : 'MISSING');
  const dump = () => { const pre = document.createElement('pre'); pre.id = 'probeOut'; pre.textContent = out.join('\\n'); document.body.appendChild(pre); };
  const fail = e => { out.push('ERROR: ' + (e && e.stack || e)); dump(); };
  const K = k => 'kanadrill:v1:' + k;
  const read = k => localStorage.getItem(k);
  const parse = k => { const v = read(k); return v === null ? null : JSON.parse(v); };
  // make the next N writes to a key fail with QuotaExceededError
  const failOnce = (key, times = 1) => {
    const real = localStorage.setItem.bind(localStorage);
    let left = times;
    Object.defineProperty(localStorage, 'setItem', {
      configurable: true, writable: true,
      value: function (k, v) {
        if (k === key && left > 0) { left--; const e = new Error('The quota has been exceeded.'); e.name = 'QuotaExceededError'; e.code = 22; throw e; }
        return real(k, v);
      }
    });
  };
  const today = () => { const d = new Date(); return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); };

  window.addEventListener('load', async () => {
    try {
      const state = sessionStorage.getItem('probeState');
      if (state === 'verify') {
        // ---- after the refresh: what landed is still there, read back by a fresh page ----
        // the run page's logs are carried over so one report covers both
        try { out.unshift(...JSON.parse(sessionStorage.getItem('probeRun') || '[]')); } catch (e) {}
        sessionStorage.removeItem('probeRun');
        log('V.userWords', parse(K('userWords')));
        log('V.histLen', parse(K('hist')).length);
        log('V.dayN', parse(K('day')).n);
        log('V.kana', parse(K('kana')));
        log('V.bank', parse(K('bank')));
        log('V.memoryKstat', kstat);
        log('V.memoryHistLen', hist.length);
        log('V.homeNoticeHidden', $('storeNotice').hidden);
        log('jsErrors', (window.__errs || []).join(' ;; ') || 'none');
        dump();
        return;
      }
      if (!state) {
        // ---- first load: seed the old data, then reload so the app reads it ----
        localStorage.clear();
        localStorage.setItem(K('userWords'), JSON.stringify([{ k: 'かばん', m: '书包', s: 'h' }]));
        localStorage.setItem(K('hist'), JSON.stringify([{ t: 1, mode: 'r', label: '旧记录', ok: 1, total: 1, s: 5 }]));
        localStorage.setItem(K('day'), JSON.stringify({ d: today(), n: 4, streak: 2 }));
        localStorage.setItem(K('bank'), JSON.stringify({ r: {} }));
        sessionStorage.setItem('probeState', 'run');
        location.reload();
        return;
      }
      // ---- the run: the seeded old data is in place ----
      await sleep(120);

      // A: paste a word list, the list cannot be saved for two writes
      log('A.seeded', parse(K('userWords')));
      failOnce(K('userWords'), 2);
      $('uwText').value = 'ねこ,猫';
      $('btnUwAdd').click();
      await sleep(80);
      log('A.msg', txt($('uwMsg')));
      log('A.textKept', $('uwText').value);
      log('A.storedUserWords', parse(K('userWords')));
      log('A.listHasNeko', $('uwList').textContent.includes('ねこ'));
      $('btnUwRetry').click();
      await sleep(80);
      log('A.retry1.msg', txt($('uwMsg')));
      log('A.retry1.storedUserWords', parse(K('userWords')));
      $('btnUwRetry').click();
      await sleep(80);
      log('A.retry2.msg', txt($('uwMsg')));
      log('A.retry2.storedUserWords', parse(K('userWords')));
      log('A.retry2.textCleared', $('uwText').value);

      // B: import from a file, the list cannot be saved for two writes. The real file
      // handler reads the file and calls uwImport(text, 'file'); call that directly - the
      // storage path under test is identical, and a real File's async text() does not resolve
      // under Chrome's virtual-time budget
      $('uwText').value = 'まだあるメモ';
      failOnce(K('userWords'), 2);
      uwImport('いぬ,狗', 'file');
      await sleep(80);
      log('B.msg', txt($('uwMsg')));
      log('B.storedUserWords', parse(K('userWords')));
      log('B.textUntouched', $('uwText').value);
      $('btnUwRetry').click();
      await sleep(80);
      log('B.retry1.msg', txt($('uwMsg')));
      log('B.retry1.storedUserWords', parse(K('userWords')));
      $('btnUwRetry').click();
      await sleep(80);
      log('B.retry2.msg', txt($('uwMsg')));
      log('B.retry2.storedUserWords', parse(K('userWords')));

      // C: finish a round, the kana stats cannot be saved once
      failOnce(K('kana'), 1);
      startQuiz([{ k: 'さかな', r: 'sakana', m: '', s: 'h', kind: 'word' }], 'storage-probe', {});
      await sleep(80);
      $('qInput').value = 'x';
      $('btnGo').click();                 // submit: a wrong answer
      await sleep(80);
      $('btnGo').click();                 // next -> the round finishes
      await sleep(150);
      log('C.resNote', $('resSaveNote').hidden ? '(hidden)' : txt($('resSaveNote')));
      log('C.homeNotice', $('storeNotice').hidden ? '(hidden)' : '(shown)');
      log('C.kana', parse(K('kana')));
      log('C.histLen', parse(K('hist')).length);
      log('C.dayN', parse(K('day')).n);
      log('C.bank', parse(K('bank')));
      $('btnResave').click();
      await sleep(80);
      log('C.retry1.resNoteHidden', $('resSaveNote').hidden);
      log('C.retry1.kana', parse(K('kana')));
      log('C.retry1.histLen', parse(K('hist')).length);
      log('C.retry1.dayN', parse(K('day')).n);
      // after the retry there is nothing left to retry: the note is gone and the button with it
      log('C.retry2.btnGone', $('btnResave') === null);
      log('C.retry2.kana', parse(K('kana')));
      log('C.retry2.resNoteHidden', $('resSaveNote').hidden);
      log('jsErrors1', (window.__errs || []).join(' ;; ') || 'none');

      // ---- refresh: everything that landed must survive ----
      sessionStorage.setItem('probeRun', JSON.stringify(out));
      sessionStorage.setItem('probeState', 'verify');
      location.reload();
    } catch (e) { fail(e); }
  });
})();`;

// ---- what every line must say: literals derived by hand from the rules ----
const EXPECT = [
  ['A.seeded', v => eq(v, [{ k: 'かばん', m: '书包', s: 'h' }])],
  ['A.msg', v => /没有保存/.test(v) && !v.includes('✓')],
  ['A.textKept', v => v === 'ねこ,猫'],
  ['A.storedUserWords', v => eq(v, [{ k: 'かばん', m: '书包', s: 'h' }])],
  ['A.listHasNeko', v => v === false],
  ['A.retry1.msg', v => /没有保存/.test(v)],
  ['A.retry1.storedUserWords', v => eq(v, [{ k: 'かばん', m: '书包', s: 'h' }])],
  ['A.retry2.msg', v => v.includes('✓ 导入 1 条')],
  ['A.retry2.storedUserWords', v => eq(v, [{ k: 'かばん', m: '书包', s: 'h' }, { k: 'ねこ', m: '猫', s: 'h' }])],
  ['A.retry2.textCleared', v => v === ''],
  ['B.msg', v => /没有保存/.test(v) && v.includes('文件内容已保留') && !v.includes('✓')],
  ['B.storedUserWords', v => eq(v, [{ k: 'かばん', m: '书包', s: 'h' }, { k: 'ねこ', m: '猫', s: 'h' }])],
  ['B.textUntouched', v => v === 'まだあるメモ'],
  ['B.retry1.msg', v => /没有保存/.test(v)],
  ['B.retry1.storedUserWords', v => eq(v, [{ k: 'かばん', m: '书包', s: 'h' }, { k: 'ねこ', m: '猫', s: 'h' }])],
  ['B.retry2.msg', v => v.includes('✓ 导入 1 条')],
  ['B.retry2.storedUserWords', v => eq(v, [{ k: 'かばん', m: '书包', s: 'h' }, { k: 'ねこ', m: '猫', s: 'h' }, { k: 'いぬ', m: '狗', s: 'h' }])],
  ['C.resNote', v => /没有完全保存/.test(v) && v.includes('假名统计')],
  ['C.homeNotice', v => v === '(shown)'],
  ['C.kana', v => v === null],
  ['C.histLen', v => v === 2],
  ['C.dayN', v => v === 5],
  ['C.bank', v => eq(v, { r: { さかな: { w: 1, s: 0 } }, d: {} })],
  ['C.retry1.resNoteHidden', v => v === true],
  ['C.retry1.kana', v => eq(v, { さ: [0, 1], か: [1, 0], な: [1, 0] })],
  ['C.retry1.histLen', v => v === 2],
  ['C.retry1.dayN', v => v === 5],
  ['C.retry2.btnGone', v => v === true],
  ['C.retry2.kana', v => eq(v, { さ: [0, 1], か: [1, 0], な: [1, 0] })],
  ['C.retry2.resNoteHidden', v => v === true],
  ['V.userWords', v => eq(v, [{ k: 'かばん', m: '书包', s: 'h' }, { k: 'ねこ', m: '猫', s: 'h' }, { k: 'いぬ', m: '狗', s: 'h' }])],
  ['V.histLen', v => v === 2],
  ['V.dayN', v => v === 5],
  ['V.kana', v => eq(v, { さ: [0, 1], か: [1, 0], な: [1, 0] })],
  ['V.bank', v => eq(v, { r: { さかな: { w: 1, s: 0 } }, d: {} })],
  ['V.memoryKstat', v => eq(v, { さ: [0, 1], か: [1, 0], な: [1, 0] })],
  ['V.memoryHistLen', v => v === 2],
  ['V.homeNoticeHidden', v => v === true],
  ['jsErrors1', v => v === 'none'],
  ['jsErrors', v => v === 'none'],
];

const sortKeys = o => (o && typeof o === 'object' && !Array.isArray(o))
  ? Object.fromEntries(Object.keys(o).sort().map(k => [k, sortKeys(o[k])])) : o;
const eq = (a, b) => JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));

const hook = '<script>window.__errs=[];window.addEventListener("error",function(e){'
  + 'var st=(e.error&&e.error.stack)||"nostack";window.__errs.push((e.message||"")+" @"+(e.filename||"-")+":"+(e.lineno||0)+" :: "+st.split("\\n").slice(0,3).join(" / "));});</script>\n';
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8')
  // the probe runs offline: an external webfont request keeps Chrome's virtual time from
  // advancing, so --dump-dom never returns. The kana fall back to a system font anyway.
  .replace(/<link[^>]*fonts\.(googleapis|gstatic)[^>]*>\s*/g, '')
  .replace('</head>', hook + '</head>')
  .replace('</body>', '<script>\n' + PROBE + '\n</script>\n</body>');

if (!process.argv.includes('--run')) {
  console.log('nothing to build: the probe page is served from memory. run: node tools/storage-probe.js --run');
  process.exit(0);
}

const candidates = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
];
const bin = candidates.find(p => fs.existsSync(p));
if (!bin) { console.log('BLOCKED: no chrome/edge found'); process.exit(2); }
// a fresh temporary profile: this check never touches the personal browser data
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'kanadrill-storage-'));
console.log('browser: ' + bin + '\nprofile: ' + profile);

const http = require('http');
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/' || p === '/index.html') { res.writeHead(200, { 'content-type': types['.html'] }); res.end(html); return; }
  const f = path.join(root, p);
  if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end('nope'); return; }
  res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});
server.listen(0, '127.0.0.1', () => {
  const port = server.address().port;
  // async on purpose: a sync execFile would block the event loop this little server runs on
  execFile(bin, ['--headless=new', '--disable-gpu', '--virtual-time-budget=20000',
    '--user-data-dir=' + profile,
    // no external DNS: a webfont request would otherwise stall virtual time
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    '--dump-dom', `http://127.0.0.1:${port}/index.html`],
  { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: 120000 },
  (err, dom) => {
    server.close();
    const done = () => { try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* profile may still be locked - harmless temp litter */ } };
    if (err && !dom) { console.log('BLOCKED: chrome failed: ' + err.message); done(); process.exit(2); }
    const m = String(dom).match(/<pre id="probeOut">([\s\S]*?)<\/pre>/);
    if (!m) { console.log('BLOCKED: the page did not report (no #probeOut)'); done(); process.exit(2); }
    const report = m[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
    const get = {};
    for (const line of report.split(/\r?\n/)) { const i = line.indexOf(': '); if (i > 0) get[line.slice(0, i)] = line.slice(i + 2); }
    let bad = 0;
    for (const [key, test] of EXPECT) {
      const raw = get[key];
      let value = raw;
      if (raw !== undefined) { try { value = JSON.parse(raw); } catch { /* text */ } }
      const ok = raw !== undefined && test(value);
      if (!ok) bad++;
      console.log(`${ok ? 'PASS' : 'FAIL'}  ${key}: ${raw === undefined ? 'MISSING' : raw.slice(0, 240)}`);
    }
    if (/^ERROR:/m.test(report)) { bad++; console.log(report.split('\n').filter(l => l.startsWith('ERROR:')).join('\n')); }
    console.log(bad ? `storage probe: ${bad} of ${EXPECT.length} FAILED` : `storage probe: all ${EXPECT.length} checks passed`);
    done();
    process.exit(bad ? 1 : 0);
  });
});
