// UI smoke test: builds ui-probe.html from index.html and (with --run) drives it in headless chrome.
//   node tools/ui-probe.js         build only
//   node tools/ui-probe.js --run   build, run chrome, print the report
// checks the paths unit tests cannot: import -> 汉字 prompt -> write -> grade, plus 认读/选择/结果页
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const root = path.join(__dirname, '..');
const PROBE = `(function () {
  const out = [];
  const log = (k, v) => out.push(k + ': ' + v);
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const btn = txt => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === txt);
  const txt = el => (el ? el.textContent.replace(/\\s+/g, ' ').trim() : 'MISSING');
  const dump = () => {
    const pre = document.createElement('pre');
    pre.id = 'probeOut';
    pre.textContent = out.join('\\n');
    document.body.appendChild(pre);
  };

  window.addEventListener('load', async () => {
    try {
      localStorage.clear();
      await sleep(50);

      // 1) import the built-in lesson
      document.getElementById('btnUwDemo').click();
      await sleep(60);
      log('imported', txt(document.getElementById('uwCnt')));
      log('importMsg', txt(document.getElementById('uwMsg')));
      log('firstChip', txt(document.querySelector('#uwList .uwi')));

      // 2) 手写: kanji prompt, write with the templates, grade
      btn('我的词表').click();
      await sleep(40);
      btn('听写 · 看读音写假名').click();
      await sleep(60);
      log('pool', txt(document.getElementById('poolHint')));
      document.getElementById('btnStart').click();
      await sleep(100);
      let ki = quiz.items.findIndex(it => it.km);
      if (ki >= 0) { quiz.i = ki; renderQ(); await sleep(60); }
      log('prompt', txt(document.querySelector('#qWord .kanji')) || txt(document.querySelector('#qWord .rom')));
      log('meta', txt(document.querySelector('#qWord .meta')));
      log('boxes', document.querySelectorAll('#padBoxes .box').length);
      if (document.getElementById('btnHint')) {
        document.getElementById('btnHint').click();
        log('peek', txt(document.querySelector('#qWord .peek')));
      }
      const write = (st, c) => {
        st.strokes = STROKES[c].map(s => s.map(([x, y]) => [x / 109 * st.size, y / 109 * st.size]));
        st.mark = '';
      };
      [...quiz.items[quiz.i].k].forEach((c, i) => write(pad.boxes[i], c));
      padSync();
      document.getElementById('btnCheck').click();
      await sleep(100);
      log('correct', txt(document.getElementById('qFb')));
      log('marks', [...document.querySelectorAll('#padBoxes .box')].map(b => b.className.replace('box', '').trim() || '-').join(' '));

      // 3) a wrong stroke must be refused with a diagnosis
      document.getElementById('btnNext').click();
      await sleep(100);
      const q2 = quiz.items[quiz.i], first = st => st.strokes.length;
      const alt = { 'あ': 'め', 'ぬ': 'め', 'め': 'ぬ', 'わ': 'ね', 'ね': 'れ', 'れ': 'わ' }[[...q2.k][0]] || 'あ';
      write(pad.boxes[0], alt);
      [...q2.k].forEach((c, i) => { if (i) write(pad.boxes[i], c); });
      padSync();
      document.getElementById('btnCheck').click();
      await sleep(100);
      log('wrong', txt(document.getElementById('qFb')));
      log('wrongMark', document.querySelector('#padBoxes .box').className);

      // 4) 认读 typing
      exitQuiz();
      btn('认读 · 看假名写读音').click();
      await sleep(50);
      document.getElementById('btnStart').click();
      await sleep(90);
      const q3 = quiz.items[quiz.i];
      document.getElementById('qInput').value = q3.r;
      document.getElementById('btnGo').click();
      await sleep(70);
      log('read', txt(document.getElementById('qFb')));

      // 5) 选择题: kanji as the prompt when the word has no meaning
      exitQuiz();
      btn('选择 · 看释义选假名').click();
      await sleep(50);
      document.getElementById('btnStart').click();
      await sleep(90);
      ki = quiz.items.findIndex(it => it.km && !it.m);
      if (ki >= 0) { quiz.i = ki; renderQ(); await sleep(60); }
      log('mcqPrompt', txt(document.querySelector('#qWord .mcqmean')));
      const opts = [...document.querySelectorAll('#rowMcq .opt')];
      log('mcqOptions', opts.map(o => o.textContent.replace(/^\\d/, '')).join(' '));
      const right = opts.findIndex(o => o.textContent.replace(/^\\d/, '') === quiz.items[quiz.i].k);
      if (right >= 0) opts[right].click();
      await sleep(70);
      log('mcqVerdict', txt(document.getElementById('qFb')));

      // 6) result page + wrong list carrying the kanji form
      exitQuiz();
      btn('听写 · 看读音写假名').click();
      await sleep(40);
      const w = UserWords.words.find(x => x.km) || UserWords.words[0];
      startQuiz([{ k: w.k, r: toRomaji(w.k), m: w.m || '', s: 'h', kind: 'word', km: w.km, pt: w.pt, cat: w.cat }], 'probe', {});
      await sleep(60);
      document.getElementById('btnPaper').click();
      await sleep(350);                                  // judge() has a 250ms anti-misclick lock
      document.getElementById('btnNo').click();
      await sleep(80);
      document.getElementById('btnNext').click();
      await sleep(150);
      log('resultShown', document.getElementById('result').classList.contains('on'));
      log('wrongList', txt(document.getElementById('resWrongList')));
      log('jsErrors', (window.__errs || []).join(' ;; ') || 'none');
      dump();
    } catch (e) {
      out.push('ERROR: ' + (e && e.stack || e));
      dump();
    }
  });
})();`;

const hook = '<script>window.__errs=[];window.addEventListener("error",function(e){'
  + 'var st=(e.error&&e.error.stack)||"nostack";'
  + 'window.__errs.push((e.message||"")+" @file="+(e.filename||"-")+":"+(e.lineno||0)+" :: "+st.split("\\n").slice(0,3).join(" / "))'
  + '});</script>\n';
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8')
  // the probe runs offline: an external webfont request keeps Chrome's virtual time from
  // advancing, so --dump-dom never returns. The kanji fall back to a system font anyway.
  .replace(/<link[^>]*fonts\.(googleapis|gstatic)[^>]*>\s*/g, '')
  .replace('</head>', hook + '</head>')
  .replace('</body>', '<script>\n' + PROBE + '\n</script>\n</body>');
const file = path.join(root, 'ui-probe.html');
fs.writeFileSync(file, html);
console.log('wrote ui-probe.html');

if (process.argv.includes('--run')) {
  const candidates = [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome', '/usr/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ];
  const bin = candidates.find(p => fs.existsSync(p));
  if (!bin) { console.log('no chrome/edge found; open ui-probe.html yourself'); process.exit(0); }
  // serve over http, not file://: under file:// every cross-origin failure (webfont, CDN) is
  // reported as an opaque "Script error." with no file/line, which hides real bugs
  const http = require('http');
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
  const server = http.createServer((req, res) => {
    const p = decodeURIComponent(req.url.split('?')[0]);
    const f = path.join(root, p === '/' ? 'ui-probe.html' : p);
    if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end('nope'); return; }
    res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  });
  server.listen(0, '127.0.0.1', () => {
    const port = server.address().port;
    // async on purpose: execFileSync would block this process's event loop, so the little
    // static server above could never answer Chrome — the dump would hang until the timeout
    execFile(bin, ['--headless=new', '--disable-gpu', '--virtual-time-budget=12000',
      // no external DNS: a webfont request would otherwise stall virtual time
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
      '--dump-dom', `http://127.0.0.1:${port}/ui-probe.html`],
    { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: 90000 },
    (err, dom) => {
      server.close();
      if (err && !dom) { console.error('chrome failed: ' + err.message); process.exit(1); }
      const m = String(dom).match(/<pre id="probeOut">([\s\S]*?)<\/pre>/);
      if (!m) { console.log('probe did not finish (no #probeOut in the DOM)'); process.exit(1); }
      const report = m[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
      console.log(report);
      if (/ERROR:|jsErrors: (?!none)/.test(report)) process.exit(1);
    });
  });
}
