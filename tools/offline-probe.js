#!/usr/bin/env node
/**
 * Offline PWA probe - the REAL offline test, not a code review:
 *   1. serve the repo over http://127.0.0.1 (secure context, SW registrable)
 *   2. load the page, wait for the service worker, verify every APP_SHELL
 *      entry is present in the cache (parsed from sw.js itself)
 *   3. force the network OFFLINE via CDP and reload
 *   4. assert the app still boots, all recognition modules are present and a
 *      dictation quiz can start - with zero page exceptions
 *
 * Usage: node tools/offline-probe.js
 */
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const sleep = ms => new Promise(r => setTimeout(r, ms));

const PORT = 8799;
const CHROME = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
].find(p => fs.existsSync(p));

const root = path.resolve(__dirname, '..');
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };

async function main() {
  if (!CHROME) throw new Error('Chrome not found; set CHROME_PATH');
  const server = http.createServer((req, res) => {
    const p = decodeURIComponent(req.url.split('?')[0]);
    const f = path.join(root, p === '/' ? 'index.html' : p);
    if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end('nope'); return; }
    res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  });
  await new Promise(res => server.listen(PORT, '127.0.0.1', res));

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'kanadrill-offline-'));
  const chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--remote-debugging-port=9341',
    `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
    'about:blank',
  ], { stdio: 'ignore' });

  const out = [];
  const log = (k, v) => { out.push(`${k}: ${v}`); console.log(`${k}: ${v}`); };
  let failed = false;

  try {
    // reach the devtools endpoint
    let targets = null;
    for (let i = 0; i < 60 && !targets; i++) {
      await sleep(200);
      try {
        const list = await (await fetch(`http://127.0.0.1:9341/json/list`)).json();
        if (list.some(t => t.type === 'page')) targets = list;
      } catch { /* not up yet */ }
    }
    if (!targets) throw new Error('could not reach Chrome devtools');
    const ws = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

    let id = 0;
    const pending = new Map();
    const exceptions = [];
    ws.onmessage = e => {
      const m = JSON.parse(e.data);
      if (m.id && pending.has(m.id)) {
        const p = pending.get(m.id); pending.delete(m.id);
        m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result);
      } else if (m.method === 'Runtime.exceptionThrown')
        exceptions.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text || 'unknown');
    };
    const send = (method, params = {}) => new Promise((res, rej) => {
      const i = ++id; pending.set(i, { res, rej });
      ws.send(JSON.stringify({ id: i, method, params }));
    });
    const ev = async (expression, awaitPromise = false) => {
      const r = await send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true });
      if (r.exceptionDetails)
        throw new Error('page error: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
      return r.result.value;
    };

    await send('Page.enable');
    await send('Runtime.enable');

    // ---- phase 1: online load, service worker ready, precache verified ----
    await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/index.html` });
    await sleep(1200);
    const swReady = await ev(`navigator.serviceWorker.ready.then(() => true).catch(() => false)`, true);
    log('swRegistered', swReady ? 'yes' : 'NO');
    if (!swReady) throw new Error('service worker did not register');

    // verify every APP_SHELL entry is actually cached (parse it out of sw.js)
    const shellCheck = await ev(`(async () => {
      const res = await fetch('./sw.js');
      const src = await res.text();
      const m = src.match(/APP_SHELL = \\[([\\s\\S]*?)\\];/);
      const files = [...m[1].matchAll(/'\\.\\/([^']+)'/g)].map(x => x[1]);
      const missing = [];
      for (const f of files) {
        const hit = await caches.match('./' + f);
        if (!hit) missing.push(f);
      }
      const version = (src.match(/const CACHE = '([^']+)'/) || [])[1];
      return { files: files.length, missing, version };
    })()`, true);
    log('cacheVersion', shellCheck.version);
    log('precached', `${shellCheck.files - shellCheck.missing.length}/${shellCheck.files} entries`);
    if (shellCheck.missing.length) throw new Error('missing from cache: ' + shellCheck.missing.join(', '));

    // ---- phase 2: go OFFLINE and reload ----
    await send('Network.enable');
    await send('Network.emulateNetworkConditions',
      { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
    await send('Page.reload', { ignoreCache: false });
    await sleep(2200);

    const boot = await ev(`(async () => ({
      readyState: document.readyState,
      kanaRecog: typeof KanaRecog === 'object' && KanaRecog !== null,
      kanaMultiFeat: typeof KanaMultiFeat === 'object' && KanaMultiFeat !== null,
      wordRecog: typeof WordRecog === 'object' && WordRecog !== null,
      data: typeof DATA === 'object' && DATA !== null,
      swControlled: !!navigator.serviceWorker.controller,
      title: document.title,
    }))()`, true);
    log('offlineReload', `readyState=${boot.readyState} title=${boot.title ? 'present' : 'MISSING'}`);
    log('modulesFromCache', `KanaRecog=${boot.kanaRecog} KanaMultiFeat=${boot.kanaMultiFeat} WordRecog=${boot.wordRecog} DATA=${boot.data}`);
    log('swControlled', boot.swControlled ? 'yes' : 'no');
    if (!boot.kanaRecog || !boot.kanaMultiFeat || !boot.wordRecog || !boot.data)
      throw new Error('a recognition module did not load from the offline cache');

    // ---- phase 3: the app must still WORK offline - start a dictation quiz ----
    const flow = await ev(`(async () => {
      const byText = t => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === t);
      document.getElementById('btnUwDemo').click();
      await new Promise(r => setTimeout(r, 120));
      byText('我的词表').click();
      await new Promise(r => setTimeout(r, 80));
      byText('听写 · 看读音写假名').click();
      await new Promise(r => setTimeout(r, 80));
      document.getElementById('btnStart').click();
      await new Promise(r => setTimeout(r, 220));
      const padEl = document.getElementById('pad');
      return {
        quizShown: document.getElementById('quiz').classList.contains('on'),
        padShown: !padEl.hidden && padEl.querySelectorAll('.box').length > 0,
        boxes: padEl.querySelectorAll('.box').length,
      };
    })()`, true);
    log('offlineQuiz', `quiz=${flow.quizShown} pad=${flow.padShown} boxes=${flow.boxes}`);
    if (!flow.quizShown || !flow.padShown) throw new Error('dictation quiz failed to start offline');

    log('pageExceptions', exceptions.length ? exceptions.join(' ;; ') : 'none');
    failed = exceptions.length > 0;

    await send('Network.emulateNetworkConditions',
      { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  } catch (e) {
    console.log('PROBE FAILED: ' + e.message);
    failed = true;
  } finally {
    // let chrome actually exit before removing its profile - on Windows the
    // files stay locked until the process is gone, and a best-effort cleanup
    // must never turn a passing probe into a failing exit code
    const exited = new Promise(res => { chrome.on('exit', res); chrome.kill(); });
    await Promise.race([exited, sleep(3000)]);
    server.close();
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* profile dir may still be locked - harmless temp litter */ }
  }
  if (failed || out.some(l => /NO|MISSING|FAILED/.test(l))) process.exit(1);
}

main();
