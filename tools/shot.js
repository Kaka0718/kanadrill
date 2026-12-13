#!/usr/bin/env node
/**
 * Screenshot helper with real device emulation.
 *
 * `chrome --headless --window-size=390,844` lies: on Windows the headless window has a
 * minimum width, so the page lays out wider than the requested size and the PNG is just
 * cropped — which looks exactly like a broken layout. This drives the DevTools protocol
 * instead, so a 390px viewport really is 390 CSS px wide.
 *
 * Usage:
 *   node tools/shot.js 390 844 home  shots/phone-home.png
 *   node tools/shot.js 768 1024 quiz shots/tablet-quiz.png --full
 *   node tools/shot.js 1024 768 home shots/tablet-home.png --cols
 *
 *   page: home | quiz | mcq | result
 *   --full   capture the whole scroll height instead of the viewport
 *   --cols   print computed layout facts (viewport, scrollWidth, grid columns, box size)
 *
 * Requires a local static server on PORT (default 8798) serving the repo root.
 */
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const W = +(process.argv[2] || 1024);
const H = +(process.argv[3] || 768);
const PAGE = process.argv[4] || 'home';
const OUT = process.argv[5] || path.join('shots', `${PAGE}-${W}x${H}.png`);
const FULL = process.argv.includes('--full');
const COLS = process.argv.includes('--cols');
const PORT = 9333 + (W % 7);
const sleep = ms => new Promise(r => setTimeout(r, ms));

const CHROME = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
].find(p => fs.existsSync(p));

/** Stage a screen the same way tools/touch-probe.js does, so shots match real use. */
const STAGE = {
  home: '',
  quiz: `
    byText('我的词表').click(); await sleep(90);
    byText('听写 · 看读音写假名').click(); await sleep(90);
    document.getElementById('btnStart').click(); await sleep(240);
    const ki = quiz.items.findIndex(it => it.km === ${JSON.stringify(process.env.WORD || '会社員')});
    if (ki >= 0) { quiz.i = ki; renderQ(); }
    await sleep(240);`,
  mcq: `
    byText('我的词表').click(); await sleep(90);
    byText('选择 · 看释义选假名').click(); await sleep(90);
    document.getElementById('btnStart').click(); await sleep(300);`,
  result: `
    byText('我的词表').click(); await sleep(90);
    byText('选择 · 看释义选假名').click(); await sleep(90);
    document.getElementById('btnStart').click(); await sleep(300);
    for (let k = 0; k < 8 && quiz && quiz.phase === 'ask'; k++) {
      const o = document.querySelector('.opt');
      if (o) o.click();
      await sleep(280);
      if (quiz && quiz.phase === 'fb') { document.getElementById('btnNext').click(); await sleep(220); }
    }
    quiz.i = quiz.items.length; await finish(); await sleep(300);`,
};

async function main() {
  if (!CHROME) throw new Error('Chrome not found; set CHROME_PATH');
  if (!(PAGE in STAGE)) throw new Error(`unknown page "${PAGE}" (home|quiz|mcq|result)`);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'kanadrill-shot-'));
  const chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
    'about:blank',
  ], { stdio: 'ignore' });

  let ws;
  try {
    let targets = null;
    for (let i = 0; i < 60 && !targets; i++) {
      await sleep(200);
      try {
        const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
        if (list.some(t => t.type === 'page')) targets = list;
      } catch { /* not up yet */ }
    }
    if (!targets) throw new Error('could not reach Chrome devtools');

    ws = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

    let id = 0;
    const pending = new Map();
    ws.onmessage = e => {
      const m = JSON.parse(e.data);
      if (m.id && pending.has(m.id)) {
        const p = pending.get(m.id); pending.delete(m.id);
        m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result);
      }
    };
    const send = (method, params = {}) => new Promise((res, rej) => {
      const i = ++id; pending.set(i, { res, rej });
      ws.send(JSON.stringify({ id: i, method, params }));
    });
    const ev = async (expression, awaitPromise = false) => {
      const r = await send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true });
      if (r.exceptionDetails) {
        throw new Error('page error: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
      }
      return r.result.value;
    };

    await send('Page.enable');
    await send('Runtime.enable');
    await send('Emulation.setDeviceMetricsOverride', {
      width: W, height: H, deviceScaleFactor: 2, mobile: true,
      screenWidth: W, screenHeight: H,
    });
    await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });

    await send('Page.navigate', { url: 'http://127.0.0.1:' + (process.env.PORT || 8798) + '/index.html' });
    await sleep(2200);

    if (STAGE[PAGE]) {
      await ev(`(async () => {
        localStorage.clear();
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        const byText = t => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === t);
        document.getElementById('btnUwDemo').click(); await sleep(120);
        ${STAGE[PAGE]}
      })()`, true);
    }

    if (COLS) {
      const facts = await ev(`(() => {
        const de = document.documentElement;
        const g = document.querySelector('.grid');
        const pad = document.querySelector('#padBoxes .box');
        return {
          clientW: de.clientWidth, scrollW: de.scrollWidth, innerW: innerWidth,
          grid: g ? getComputedStyle(g).gridTemplateColumns : '(no grid)',
          box: pad ? Math.round(pad.getBoundingClientRect().width) : 0,
          qcardH: Math.round((document.getElementById('qCard') || { getBoundingClientRect: () => ({ height: 0 }) }).getBoundingClientRect().height),
          actionsY: (() => {
            const a = document.getElementById('actions');
            return a ? Math.round(a.getBoundingClientRect().bottom) : 0;
          })(),
          vh: innerHeight,
        };
      })()`);
      console.log(`layout ${W}x${H}: clientW ${facts.clientW} innerW ${facts.innerW} scrollW ${facts.scrollW}` +
        `${facts.scrollW > facts.clientW ? '  OVERFLOW' : ''}`);
      console.log(`  grid: ${facts.grid}`);
      console.log(`  box: ${facts.box}px   qcard: ${facts.qcardH}px   actions bottom: ${facts.actionsY} / viewport ${facts.vh}`);
    }

    const params = { format: 'png' };
    if (FULL) {
      const m = await send('Page.getLayoutMetrics');
      const h = Math.ceil(m.cssContentSize.height);
      params.clip = { x: 0, y: 0, width: W, height: h, scale: 1 };
      params.captureBeyondViewport = true;
    }
    const shot = await send('Page.captureScreenshot', params);
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, Buffer.from(shot.data, 'base64'));
    console.log('wrote ' + OUT);
  } finally {
    try { ws && ws.close(); } catch { /* ignore */ }
    chrome.kill();
  }
}

main().catch(e => { console.error('ERROR: ' + e.message); process.exit(1); });
