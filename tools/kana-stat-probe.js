// kana stats + 改判 probe: drives the real page in headless chrome with the real recogniser -
// write with the stroke templates (one box deliberately wrong), check, tap the undo link both
// ways, finish, then reload and compare the result page, the in-memory kana stats and
// localStorage. Same harness as ui-probe: a probe page built from index.html, its report read
// back from the DOM. Nothing is written to disk - the page is served from memory.
//   node tools/kana-stat-probe.js --run    run chrome, print the report, exit 1 on any mismatch
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const root = path.join(__dirname, '..');

const PROBE = `(function () {
  const out = [];
  const log = (k, v) => out.push(k + ': ' + v);
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const $ = id => document.getElementById(id);
  const txt = el => (el ? el.textContent.replace(/\\s+/g, ' ').trim() : 'MISSING');
  const btn = t => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === t);
  const dump = () => { const pre = document.createElement('pre'); pre.id = 'probeOut'; pre.textContent = out.join('\\n'); document.body.appendChild(pre); };
  const fail = e => { out.push('ERROR: ' + (e && e.stack || e)); dump(); };
  const recs = () => JSON.stringify(quiz.records.map(r => [r.ok, r.ev]));
  const link = () => ($('btnUndo').hidden ? 'HIDDEN' : txt($('btnUndo')));
  const write = (st, c) => { st.strokes = STROKES[c].map(s => s.map(([x, y]) => [x / 109 * st.size, y / st.size * 109])); st.mark = ''; };

  window.addEventListener('load', async () => {
    try {
      // 0) start from an empty storage: clear it and load the page again
      if (location.hash !== '#p1' && location.hash !== '#p2') { localStorage.clear(); location.hash = 'p1'; location.reload(); return; }
      // 2) after the reload only localStorage survived; the page must have rebuilt the stats from it
      if (location.hash === '#p2') {
        log('reloadedKstat', JSON.stringify(kstat));
        log('reloadedStored', localStorage.getItem('kanadrill:v1:kana'));
        log('jsErrors2', (window.__errs || []).join(' ;; ') || 'none');
        out.unshift(...JSON.parse(sessionStorage.getItem('kanaProbe') || '["ERROR: report of the first page lost"]'));
        sessionStorage.removeItem('kanaProbe');
        dump();
        return;
      }
      await sleep(50);
      btn('听写 · 看读音写假名').click();
      await sleep(60);
      startQuiz([{ k: 'さかな', r: 'sakana', m: '', s: 'h', kind: 'word' }, { k: 'ここ', r: 'koko', m: '', s: 'h', kind: 'word' }], 'kana-probe', {});
      await sleep(80);

      // 1) さかな, the middle box written as something else: the pad must fail that box only
      log('word1', quiz.items[0].k + ' (' + pad.chars.join('') + ')');
      write(pad.boxes[0], 'さ'); write(pad.boxes[1], 'め'); write(pad.boxes[2], 'な');
      padSync();
      $('btnCheck').click();
      await sleep(150);
      log('verdict1', txt($('qFb')));
      log('marks1', pad.boxes.map(st => st.mark || '-').join(' '));
      log('record1', recs());
      log('undoLink1', link());

      // 2) 点错了？改成写对了 - a person overrules the pad
      $('btnUndo').click();
      await sleep(120);
      log('afterFlipRight', recs());
      log('scoreAfterFlipRight', JSON.stringify([quiz.ok, quiz.no]));
      await sleep(700);                        // flip() advances on its own after 500ms

      // 3) on the next word the link offers to flip the previous one back
      log('atWord2', quiz.i === 1 && quiz.phase === 'ask' ? 'yes' : 'NO');
      log('undoLink2', link());
      $('btnUndo').click();
      await sleep(80);
      log('afterFlipBack', recs());
      log('scoreAfterFlipBack', JSON.stringify([quiz.ok, quiz.no]));

      // 4) ここ, only the second box wrong
      write(pad.boxes[0], 'こ'); write(pad.boxes[1], 'ね');
      padSync();
      $('btnCheck').click();
      await sleep(150);
      log('verdict2', txt($('qFb')));
      log('marks2', pad.boxes.map(st => st.mark || '-').join(' '));
      log('record2', recs());

      // 5) result page: the word flipped twice counts for nothing, ここ for one こ right and one wrong
      $('btnNext').click();
      await sleep(150);
      log('resultShown', $('result').classList.contains('on') ? 'yes' : 'NO');
      log('weak', $('resWeak').hidden ? 'HIDDEN' : txt($('resWeak')));
      log('kstat', JSON.stringify(kstat));
      log('stored', localStorage.getItem('kanadrill:v1:kana'));
      log('stat', JSON.stringify(stat));
      log('bank', JSON.stringify(bank.d));
      log('score', JSON.stringify([quiz.ok, quiz.no]));
      log('jsErrors1', (window.__errs || []).join(' ;; ') || 'none');

      // hand the report to the reloaded page and reload
      sessionStorage.setItem('kanaProbe', JSON.stringify(out));
      location.hash = 'p2';
      location.reload();
    } catch (e) { fail(e); }
  });
})();`;

// what every line of the report must say
const EXPECT = [
  ['word1', /^さかな \(さかな\)$/],
  ['verdict1', /^× 核对没过 sakana .*第 2 格不像 か，像 め。/],
  ['marks1', /^ok no ok$/],
  ['record1', /^\[\[false,\{"src":"hand","boxes":\[true,false,true\],"rescued":\[\]\}\]\]$/],
  ['undoLink1', /^点错了？改成写对了$/],
  ['afterFlipRight', /^\[\[true,\{"src":"hand"\}\]\]$/],
  ['scoreAfterFlipRight', /^\[1,0\]$/],
  ['atWord2', /^yes$/],
  ['undoLink2', /^上一题其实写错了？改回$/],
  ['afterFlipBack', /^\[\[false,\{"src":"hand"\}\]\]$/],
  ['scoreAfterFlipBack', /^\[0,1\]$/],
  ['verdict2', /^× 核对没过 koko .*第 2 格不像 こ，像 ね。/],
  ['marks2', /^ok no$/],
  ['record2', /^\[\[false,\{"src":"hand"\}\],\[false,\{"src":"hand","boxes":\[true,false\],"rescued":\[\]\}\]\]$/],
  ['resultShown', /^yes$/],
  ['weak', /^本组出错的假名：こ×1$/],
  ['kstat', /^\{"こ":\[1,1\]\}$/],
  ['stored', /^\{"こ":\[1,1\]\}$/],
  ['stat', /^\{"さかな":\[1,1\],"ここ":\[1,1\]\}$/],
  ['bank', /^\{"さかな":\{"w":1,"s":0\},"ここ":\{"w":1,"s":0\}\}$/],
  ['score', /^\[0,2\]$/],
  ['reloadedKstat', /^\{"こ":\[1,1\]\}$/],
  ['reloadedStored', /^\{"こ":\[1,1\]\}$/],
  ['jsErrors1', /^none$/],
  ['jsErrors2', /^none$/],
];

const hook = '<script>window.__errs=[];window.addEventListener("error",function(e){'
  + 'var st=(e.error&&e.error.stack)||"nostack";'
  + 'window.__errs.push((e.message||"")+" @file="+(e.filename||"-")+":"+(e.lineno||0)+" :: "+st.split("\\n").slice(0,3).join(" / "))'
  + '});</script>\n';
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8')
  // the probe runs offline: an external webfont request keeps Chrome's virtual time from
  // advancing, so --dump-dom never returns. The kana fall back to a system font anyway.
  .replace(/<link[^>]*fonts\.(googleapis|gstatic)[^>]*>\s*/g, '')
  .replace('</head>', hook + '</head>')
  .replace('</body>', '<script>\n' + PROBE + '\n</script>\n</body>');

if (!process.argv.includes('--run')) {
  console.log('nothing to build: the probe page is served from memory. run: node tools/kana-stat-probe.js --run');
  process.exit(0);
}

const candidates = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
];
const bin = candidates.find(p => fs.existsSync(p));
if (!bin) { console.log('no chrome/edge found'); process.exit(2); }
console.log('browser: ' + bin);

// served over http rather than file://: localStorage and the service worker need an origin,
// and a cross-origin failure under file:// is an opaque "Script error." with no file/line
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
  execFile(bin, ['--headless=new', '--disable-gpu', '--virtual-time-budget=15000',
    // no external DNS: a webfont request would otherwise stall virtual time
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    '--dump-dom', `http://127.0.0.1:${port}/index.html`],
  { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: 90000 },
  (err, dom) => {
    server.close();
    if (err && !dom) { console.error('chrome failed: ' + err.message); process.exit(2); }
    const m = String(dom).match(/<pre id="probeOut">([\s\S]*?)<\/pre>/);
    if (!m) { console.log('probe did not finish (no #probeOut in the DOM)'); process.exit(1); }
    const report = m[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
    // chrome writes its DOM dump in text mode on Windows, so lines may end in \r\n
    const lines = report.split(/\r?\n/);
    const get = key => { const l = lines.find(x => x.startsWith(key + ': ')); return l ? l.slice(key.length + 2) : undefined; };
    let bad = 0;
    for (const [key, re] of EXPECT) {
      const v = get(key);
      const ok = v !== undefined && re.test(v);
      if (!ok) bad++;
      console.log(`${ok ? 'PASS' : 'FAIL'}  ${key}: ${v === undefined ? 'MISSING' : v}`);
    }
    if (/^ERROR:/m.test(report)) { bad++; console.log(report.split('\n').filter(l => l.startsWith('ERROR:')).join('\n')); }
    console.log(bad ? `kana-stat probe: ${bad} FAILED of ${EXPECT.length}` : `kana-stat probe: all ${EXPECT.length} checks passed`);
    process.exit(bad ? 1 : 0);
  });
});
