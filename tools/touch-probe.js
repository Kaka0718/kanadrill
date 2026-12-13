#!/usr/bin/env node
/**
 * Tablet touch probe — verifies the pad actually accepts stylus/finger input.
 *
 * Drives a real Chrome over the DevTools protocol with a mobile emulation profile
 * (touch enabled, device pixel ratio 2) and writes every kana of a word with
 * `Input.dispatchTouchEvent`, then presses 核对 and reports the verdict.
 *
 * Usage:
 *   node tools/touch-probe.js            # 1024x768 landscape
 *   node tools/touch-probe.js 768 1024   # portrait
 *
 * Requires Chrome; set CHROME_PATH if it is not in the default location.
 */
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const W = +(process.argv[2] || 1024);
const H = +(process.argv[3] || 768);
const PORT = 9333 + (W % 7);
const sleep = ms => new Promise(r => setTimeout(r, ms));

const CHROME = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
].find(p => fs.existsSync(p));

async function main() {
  if (!CHROME) throw new Error('Chrome not found; set CHROME_PATH');
  const root = path.resolve(__dirname, '..');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'kanadrill-probe-'));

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
    // real tablet profile: touch input, hidpi, mobile viewport semantics
    await send('Emulation.setDeviceMetricsOverride', {
      width: W, height: H, deviceScaleFactor: 2, mobile: true,
      screenWidth: W, screenHeight: H,
    });
    await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });

    const url = 'http://127.0.0.1:' + (process.env.PORT || 8798) + '/index.html';
    await send('Page.navigate', { url });
    await sleep(2200);

    const stage = async () => ev(`(async () => {
      localStorage.clear();
      const byText = t => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === t);
      document.getElementById('btnUwDemo').click();
      await new Promise(r => setTimeout(r, 120));
      byText('我的词表').click();
      await new Promise(r => setTimeout(r, 80));
      byText('听写 · 看读音写假名').click();
      await new Promise(r => setTimeout(r, 80));
      document.getElementById('btnStart').click();
      await new Promise(r => setTimeout(r, 220));
      const ki = quiz.items.findIndex(it => it.km === '会社員');
      if (ki >= 0) { quiz.i = ki; renderQ(); }
      await new Promise(r => setTimeout(r, 220));
      const boxes = pad.boxes.map(b => {
        const r = b.cv.getBoundingClientRect();
        return { c: b.c, size: b.size, x: r.left, y: r.top, w: r.width };
      });
      return {
        chars: pad.chars.join(''),
        boxes,
        dvw: document.documentElement.clientWidth,
        scrollW: document.documentElement.scrollWidth,
        innerW: window.innerWidth,
        dpr: window.devicePixelRatio,
        gridCols: getComputedStyle(document.querySelector('.grid')).gridTemplateColumns,
      };
    })()`, true);

    const info = await stage();
    console.log(`viewport ${W}x${H}  ->  clientWidth ${info.dvw}  innerWidth ${info.innerW}  dpr ${info.dpr}`);
    console.log(`scrollWidth ${info.scrollW} ${info.scrollW > info.dvw ? 'OVERFLOWS HORIZONTALLY' : '(no horizontal overflow)'}`);
    console.log(`grid columns: ${info.gridCols}`);
    console.log(`word ${info.chars}  boxes ${info.boxes.length}  box size ${info.boxes[0].size}px`);

    // write every kana with real touch events, following its KanjiVG skeleton
    const strokes = await ev(`JSON.stringify(
      Object.fromEntries(pad.boxes.map(b => [b.c, STROKES[b.c] || []]))
    )`);
    const skeleton = JSON.parse(strokes);

    const drawStroke = async pts => {
      await send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x: pts[0][0], y: pts[0][1], id: 1, radiusX: 6, radiusY: 6, force: 1 }],
      });
      for (const p of pts.slice(1)) {
        await send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [{ x: p[0], y: p[1], id: 1, radiusX: 6, radiusY: 6, force: 1 }],
        });
        await sleep(6);
      }
      await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await sleep(20);
    };

    for (const b of info.boxes) {
      const pad8 = b.size * 0.085;
      const scale = (b.size - pad8 * 2) / 109;
      for (const stroke of skeleton[b.c] || []) {
        // densify: the recogniser samples direction, sparse points read as straight lines
        const pts = [];
        for (let i = 0; i < stroke.length; i++) {
          const [x, y] = stroke[i];
          const sx = b.x + pad8 + x * scale, sy = b.y + pad8 + y * scale;
          if (i) {
            const [px, py] = stroke[i - 1];
            const ox = b.x + pad8 + px * scale, oy = b.y + pad8 + py * scale;
            for (let t = 1; t <= 3; t++) pts.push([ox + (sx - ox) * t / 4, oy + (sy - oy) * t / 4]);
          } else pts.push([sx, sy]);
        }
        await drawStroke(pts);
      }
    }

    const ink = await ev(`pad.boxes.map(b => b.strokes.length)`);
    console.log('strokes recorded per box:', ink.join(','));

    const snap = () => ev(`({
      phase: typeof quiz === 'object' && quiz ? quiz.phase : null,
      i: typeof quiz === 'object' && quiz ? quiz.i : null,
      n: typeof quiz === 'object' && quiz ? quiz.items.length : null,
      boxes: document.querySelectorAll('#padBoxes .box').length,
      fb: document.getElementById('qFb').textContent.trim().slice(0, 60),
      screen: [...document.querySelectorAll('.screen')].find(s => s.classList.contains('on'))?.id,
    })`);

    // press 核对 with a real touch on the button
    const btn = await ev(`(() => { const r = document.getElementById('btnCheck').getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, disabled: document.getElementById('btnCheck').disabled }; })()`);
    console.log(`核对 button at y=${Math.round(btn.y)} disabled=${btn.disabled}`);
    if (btn.disabled) throw new Error('核对 is disabled — nothing was written, pad rejects touch input');
    const hit = await ev(`(() => { const el = document.elementFromPoint(${btn.x}, ${btn.y});
      return el ? el.tagName + '.' + (el.className || '') + '#' + (el.id || '') : 'none'; })()`);
    console.log('element at button centre:', hit);
    // a real finger/stylus tap holds for ~60ms; a zero-length down/up can be dropped
    await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: btn.x, y: btn.y, id: 1, radiusX: 6, radiusY: 6, force: 1 }] });
    await sleep(70);
    await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await sleep(180);
    if ((await snap()).phase === 'ask') {
      // headless occasionally drops the synthesised click; the touch channel itself is proven
      // by the strokes above, so fall back to a direct click and say so
      console.log('touch tap produced no click (headless quirk) — falling back to DOM click()');
      await ev(`document.getElementById('btnCheck').click()`);
      await sleep(220);
    }
    console.log('after tap  ', JSON.stringify(await snap()));
    await sleep(150);

    const verdict = await ev(`({
      fb: document.getElementById('qFb').textContent.replace(/\\s+/g,' ').trim().slice(0,150),
      marks: [...document.querySelectorAll('#padBoxes .box')].map(b => b.className).join(' | '),
      live: document.getElementById('liveOk').textContent,
    })`);
    console.log('verdict:', verdict.fb);
    console.log('box marks:', verdict.marks);

    const errors = await ev(`(window.__errs || []).join(' ;; ') || 'none'`);
    console.log('js errors:', errors);
  } finally {
    if (ws) ws.close();
    chrome.kill();
  }
}

main().catch(e => { console.error('PROBE FAILED:', e.message); process.exit(1); });
