// undo/clear probe: verifies the pad's stroke-level controls still work after
// the padCheck hybrid integration - write, undo one stroke, clear all, then a
// full rewrite that grades correctly. Same harness as ui-probe: build a probe
// page from index.html and drive it in headless chrome.
//   node tools/undo-probe.js          build only
//   node tools/undo-probe.js --run    build, run chrome, print the report
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const root = path.join(__dirname, '..');
const PROBE = `(function () {
  const out = [];
  const log = (k, v) => out.push(k + ': ' + v);
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const btn = txt => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === txt);
  const strokesOf = () => pad.boxes.map(b => b.strokes.length);
  const write = (st, c) => { st.strokes = STROKES[c].map(s => s.map(([x, y]) => [x / 109 * st.size, y / st.size * 109])); st.mark = ''; };

  window.addEventListener('load', async () => {
    try {
      localStorage.clear();
      await sleep(50);
      document.getElementById('btnUwDemo').click();
      await sleep(60);
      btn('我的词表').click();
      await sleep(40);
      btn('听写 · 看读音写假名').click();
      await sleep(60);
      document.getElementById('btnStart').click();
      await sleep(120);
      // make sure we are on a multi-box word
      const ki = quiz.items.findIndex(it => it.k.length >= 2);
      if (ki >= 0) { quiz.i = ki; renderQ(); await sleep(80); }
      const q = quiz.items[quiz.i];
      log('word', q.k + ' (' + pad.chars.length + ' boxes)');

      // 1) write every box from its template
      [...q.k].forEach((c, i) => write(pad.boxes[i], c));
      padSync();
      const before = strokesOf();
      log('written', before.join(','));
      log('checkEnabled', !document.getElementById('btnCheck').disabled);

      // 2) undo one stroke - the last box with ink loses exactly one stroke
      document.getElementById('btnPadUndo').click();
      await sleep(40);
      const afterUndo = strokesOf();
      const last = before.map((n, i) => [n, i]).filter(([n]) => n > 0).pop();
      log('afterUndo', afterUndo.join(','));
      log('undoRemovedOne', afterUndo[last[1]] === last[0] - 1 ? 'yes' : 'NO - expected ' + (last[0] - 1) + ' at box ' + last[1]);

      // 3) clear everything - all boxes empty, check disabled again
      document.getElementById('btnPadClear').click();
      await sleep(40);
      log('afterClear', strokesOf().join(','));
      log('checkDisabledAfterClear', document.getElementById('btnCheck').disabled ? 'yes' : 'NO');

      // 4) rewrite the whole word and grade - the hybrid path must still pass
      [...q.k].forEach((c, i) => write(pad.boxes[i], c));
      padSync();
      document.getElementById('btnCheck').click();
      await sleep(120);
      log('verdict', document.getElementById('qFb').textContent.replace(/\\s+/g, ' ').trim().slice(0, 60));
      log('marks', [...document.querySelectorAll('#padBoxes .box')].map(b => b.className.replace('box', '').trim() || '-').join(' '));
      log('jsErrors', (window.__errs || []).join(' ;; ') || 'none');
      const pre = document.createElement('pre');
      pre.id = 'probeOut';
      pre.textContent = out.join('\\n');
      document.body.appendChild(pre);
    } catch (e) {
      out.push('ERROR: ' + (e && e.stack || e));
      const pre = document.createElement('pre');
      pre.id = 'probeOut';
      pre.textContent = out.join('\\n');
      document.body.appendChild(pre);
    }
  });
})();`;

const hook = '<script>window.__errs=[];window.addEventListener("error",function(e){'
  + 'var st=(e.error&&e.error.stack)||"nostack";'
  + 'window.__errs.push((e.message||"")+" @file="+(e.filename||"-")+":"+(e.lineno||0)+" :: "+st.split("\\n").slice(0,3).join(" / "))'
  + '});</script>\n';
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8')
  .replace(/<link[^>]*fonts\.(googleapis|gstatic)[^>]*>\s*/g, '')
  .replace('</head>', hook + '</head>')
  .replace('</body>', '<script>\n' + PROBE + '\n</script>\n</body>');
const file = path.join(root, 'undo-probe.html');
fs.writeFileSync(file, html);
console.log('wrote undo-probe.html');

if (process.argv.includes('--run')) {
  const candidates = [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome', '/usr/bin/chromium',
  ];
  const bin = candidates.find(p => fs.existsSync(p));
  if (!bin) { console.log('no chrome/edge found; open undo-probe.html yourself'); process.exit(0); }
  const http = require('http');
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
  const server = http.createServer((req, res) => {
    const p = decodeURIComponent(req.url.split('?')[0]);
    const f = path.join(root, p === '/' ? 'undo-probe.html' : p);
    if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end('nope'); return; }
    res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  });
  server.listen(0, '127.0.0.1', () => {
    const port = server.address().port;
    execFile(bin, ['--headless=new', '--disable-gpu', '--virtual-time-budget=12000',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
      '--dump-dom', `http://127.0.0.1:${port}/undo-probe.html`],
    { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: 90000 },
    (err, dom) => {
      server.close();
      if (err && !dom) { console.error('chrome failed: ' + err.message); process.exit(1); }
      const m = String(dom).match(/<pre id="probeOut">([\s\S]*?)<\/pre>/);
      if (!m) { console.log('probe did not finish (no #probeOut in the DOM)'); process.exit(1); }
      const report = m[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
      console.log(report);
      if (/ERROR:|jsErrors: (?!none)|NO/.test(report)) process.exit(1);
    });
  });
}
