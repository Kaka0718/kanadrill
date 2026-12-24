const { KANA, TABLES, LOOKUP, tokenize, checkAnswer, firstMismatch, toRomaji, difficulty, kanaOutcomes } = KanaCheck;
const { verify: verifyKana } = KanaRecog;
// hybrid dictation check: 'multi' runs the Stage-3 multi-feature scorer (structure
// channels + the fine-map dakuten signal promoted into the ranking), 'classic'
// keeps the old path selectable. Both scorers share prepareInk, the template
// cache and the verdict gates - only the ranking score differs, and both return
// exactly the same shape (ok / candidates / ...), which is all padCheck consumes.
const RECOG_MODE = 'multi';   // 'multi' | 'classic' - old path kept, not deleted
const verifyBox = RECOG_MODE === 'multi' && window.KanaMultiFeat
  ? (raw, expected) => KanaMultiFeat.verifyKanaMulti(raw, expected)
  : (raw, expected) => verifyKana(raw, expected);
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = s => String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const WORD = new Map(DATA.words.map(w => [w.k, w]));

/* ---------------- storage ---------------- */
// Everything the page keeps goes through KanaStorage (storage.js): a write that fails is
// returned and never swallowed, and a stored value that does not hold its shape is reported
// and kept as it is - see saveNotice().
const KEY = 'kanadrill:v1:';
const opened = KanaStorage.detect();
const store = KanaStorage.open(opened.backend, opened.state);
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const isPair = v => Array.isArray(v) && v.length === 2 && v.every(Number.isFinite);
const isHist = h => isObj(h) && Number.isFinite(h.t) && typeof h.label === 'string' && Number.isFinite(h.ok) && Number.isFinite(h.total) && Number.isFinite(h.s);
// what each key must hold, as a whole and entry by entry
const SHAPE = {
  bank: [v => isObj(v) && Object.values(v).every(isObj), isObj],        // per mode: k -> {w: wrong count, s: correct streak}
  hist: [v => Array.isArray(v) && v.every(isHist), isHist],
  stat: [v => isObj(v) && Object.values(v).every(isPair), isPair],      // k -> [seen, wrong]
  kana: [v => isObj(v) && Object.values(v).every(isPair), isPair],      // kana -> [ok, wrong]
  day: [v => v === null || (isObj(v) && typeof v.d === 'string' && Number.isFinite(v.n) && Number.isFinite(v.streak)), null],
  settings: [v => isObj(v) && (v.kanaTypes === undefined || Array.isArray(v.kanaTypes)), null],
  refScript: [v => ['h', 'k', 'b'].includes(v), null],
};
// read a key. A stored value that does not hold its shape is neither thrown away nor written
// over: the entries that do hold are used, the stored text stays until a person confirms
// (saveNotice), and writes to the key wait until then
function load(k, fallback) {
  const r = store.read(KEY + k, SHAPE[k][0], fallback), part = SHAPE[k][1];
  if (r.state !== 'damaged') return r.value;
  // keep the entries that hold their shape, in a container of the kind the key uses
  if (!part || !(isObj(r.value) || Array.isArray(r.value))) return fallback;
  if (Array.isArray(fallback)) return Array.isArray(r.value) ? r.value.filter(part) : fallback;
  return isObj(r.value) ? Object.fromEntries(Object.entries(r.value).filter(([, x]) => part(x))) : fallback;
}
// what did not land, with the value it should have had. retrySave() writes these and nothing
// else: the settlement itself never runs a second time
const unsaved = {};                        // key (without the prefix) -> { value, code }
// write a key and forget any older value that was waiting for it. A failure is only returned:
// the caller decides whether it is kept for a retry (save) or pressed again (the clear buttons)
function put(k, v) {
  const r = store.write(KEY + k, v);
  if (r.ok) delete unsaved[k];
  return r;
}
// write a key; keep what did not land, so the notice can say so and the retry can write it
function save(k, v) {
  const r = put(k, v);
  if (!r.ok) unsaved[k] = { value: JSON.parse(JSON.stringify(v)), code: r.code };
  return r;
}
let bank = Object.assign({ r: {}, d: {} }, load('bank', {}));   // a list saved before a mode existed has no entry for it
let bankMsg = '';                            // why the last 清空错题本 did not go through, shown until one does
let hist = load('hist', []);
let stat = load('stat', {});                 // k -> [seen, wrong]
let kstat = load('kana', {});                // kana -> [ok, wrong]
let day = load('day', null);

/* ---------------- what is not saved, and what to do about it ---------------- */
// the keys by the names the page uses, and the advice for each reason a write did not land
const KEYNAME = { bank: '错题本', stat: '答题统计', kana: '假名统计', hist: '最近成绩', day: '当日题数', settings: '设置', refScript: '五十音图的显示' };
const ADVICE = {
  quota: '浏览器说存储空间不够',
  blocked: '浏览器不允许这个页面保存数据（隐私模式或站点设置）',
  damaged: '存储里原来的内容读不懂，已原样保留',
  gone: '没有可用的存储',
  io: '保存时出错',
};
const advice = code => ADVICE[code] || ADVICE.io;
const unsavedNames = () => Object.keys(unsaved).map(k => KEYNAME[k]).filter(Boolean);
const unsavedWhy = () => [...new Set(Object.values(unsaved).map(u => advice(u.code)))].join('；');
// write what did not land before. It is the kept value that goes out, never a second settlement
function retrySave() {
  Object.keys(unsaved).forEach(k => {
    const r = store.write(KEY + k, unsaved[k].value);
    if (r.ok) delete unsaved[k]; else unsaved[k].code = r.code;
  });
  renderHome();
  showResSave();
}
// a person confirmed replacing the damaged stored value of a key: write what is current for it
function confirmKey(k) {
  store.confirm(KEY + k);
  save(k, unsaved[k] ? unsaved[k].value : { bank, stat, kana: kstat, hist, day, settings: { ...settings, kanaTypes: [...settings.kanaTypes] }, refScript }[k]);
  renderHome();
  showResSave();
}
function download(name, text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
// the notice on the home screen: what is not saved and what can be done about it. It offers a
// retry, the raw text and a confirmation - never a way out that clears the storage
function saveNotice() {
  const lines = [], acts = [];
  if (store.state !== 'ok') lines.push(store.state === 'blocked'
    ? '浏览器不允许这个页面保存数据（隐私模式或站点设置）。练习记录和词表都不会被保留。'
    : '这个环境没有可用的存储，练习记录和词表都不会被保留。');
  const hurt = Object.keys(SHAPE).filter(k => store.isDamaged(KEY + k));
  if (hurt.length) {
    lines.push(`存储里的${hurt.map(k => KEYNAME[k]).join('、')}读不懂（内容损坏）。<b>原值原样保留，没有被改动</b>；读得懂的部分还在用，确认后才会被覆盖。`);
    hurt.forEach(k => acts.push([`btn-raw-${k}`, `下载${KEYNAME[k]}原值`, () => download(`kanadrill-${k}.原值.txt`, store.raw(KEY + k))],
      [`btn-confirm-${k}`, `确认替换${KEYNAME[k]}`, () => confirmKey(k)]));
  }
  const wordsRaw = UserWords.stored.damaged;
  if (wordsRaw) {
    lines.push('存储里的词表读不懂（内容损坏）。<b>原值原样保留，没有被改动</b>；读得懂的词还在，可以先导出备份。');
    acts.push(['btn-raw-words', '下载词表原值', () => download('我的单词表.原值.txt', wordsRaw)],
      ['btn-confirm-words', '确认替换词表', () => { UserWords.confirmDamaged(); renderHome(); }]);
  }
  const names = unsavedNames();
  if (names.length) {
    lines.push(`<b>有内容还没有保存</b>：${names.join('、')}（${unsavedWhy()}）。现在刷新会丢掉这部分。`);
    acts.unshift(['btnSaveRetry', '重试保存', retrySave]);
  }
  $('storeNotice').hidden = !lines.length;
  $('storeMsg').innerHTML = lines.map(l => `<p>${l}</p>`).join('');
  $('storeActs').innerHTML = acts.map(([id, label]) => `<button type="button" class="ghost" id="${id}">${label}</button>`).join('');
  acts.forEach(([id, , fn]) => { $(id).onclick = fn; });
  showResSave();
}
// the result page's own line, for a round whose records did not all land
function showResSave() {
  const names = unsavedNames();
  $('resSaveNote').hidden = !names.length;
  $('resSaveNote').innerHTML = names.length
    ? `<b>没有完全保存</b>：${names.join('、')}（${unsavedWhy()}）。现在刷新会丢掉这部分。 <button type="button" class="giveup" id="btnResave">重试保存</button>`
    : '';
  if (names.length) $('btnResave').onclick = retrySave;
}

/* ---------------- settings ---------------- */
const DEF = { mode: 'r', content: 'wh', diff: 'all', kanaTypes: ['sei', 'dak', 'han', 'yo'], kanaScript: 'b', countSel: '20', custom: 50 };
const settings = Object.assign({}, DEF, load('settings', {}));
settings.kanaTypes = new Set(settings.kanaTypes);
const wantCount = () => settings.countSel === 'custom' ? settings.custom : +settings.countSel;
const saveSettings = () => save('settings', { ...settings, kanaTypes: [...settings.kanaTypes] });

const MODE = [['r', '认读 · 看假名写读音'], ['d', '听写 · 看读音写假名'], ['m', '选择 · 看释义选假名']];
const CONTENT = [['wh', '平假名单词'], ['wk', '片假名单词'], ['wm', '混合单词'], ['kana', '单个假名'], ['mine', '我的词表']];
const modePrefix = m => m === 'd' ? '听写·' : m === 'm' ? '选择·' : '';
const DIFF = [['0', '入门'], ['1', '进阶'], ['2', '挑战'], ['all', '全部']];
const KTYPES = [['sei', '清音'], ['dak', '浊音'], ['han', '半浊音'], ['yo', '拗音'], ['gai', '外来语音']];
const KSHORT = { sei: '清', dak: '浊', han: '半', yo: '拗', gai: '外' };
const KSCRIPT = [['h', '平假名'], ['k', '片假名'], ['b', '混合']];
const COUNTS = [['10', '10 题'], ['20', '20 题']];
const TYPE_LABEL = Object.fromEntries(KTYPES);
const SCRIPT_LABEL = { h: '平假名', k: '片假名', b: '混合' };
const label = (list, v) => (list.find(([x]) => x === v) || [])[1] || '';

function seg(el, opts, get, set) {
  el.innerHTML = '';
  opts.forEach(([v, text]) => {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = text;
    b.classList.toggle('sel', get() === v);
    b.onclick = () => { set(v); seg(el, opts, get, set); afterSetting(); };
    el.appendChild(b);
  });
}
function chips(el, opts, setRef) {
  el.innerHTML = '';
  opts.forEach(([v, text]) => {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = text;
    b.classList.toggle('sel', setRef.has(v));
    b.onclick = () => { setRef.has(v) ? setRef.delete(v) : setRef.add(v); chips(el, opts, setRef); afterSetting(); };
    el.appendChild(b);
  });
}

/* ---------------- pools ---------------- */
function kanaItem(e, s) {
  return { k: s === 'k' ? e.k : e.h, r: e.show, m: '', s, kind: 'kana', e };
}
function kanaItems(entries, script) {
  const out = [];
  entries.forEach(e => {
    if (e.rare) return;
    if (e.h && script !== 'k') out.push(kanaItem(e, 'h'));
    if (script !== 'h') out.push(kanaItem(e, 'k'));
  });
  return out;
}
// kana the handwriting recogniser has templates for; anything else can only be read/quizzed
const WRITABLE = new Set(Object.keys(STROKES));
const writable = k => [...k].every(c => WRITABLE.has(c));
function wordItem(w) {
  const it = { k: w.k, r: w.r || toRomaji(w.k), m: w.m || '', s: w.s, kind: 'word' };
  if (w.km) it.km = w.km;
  if (w.pt) it.pt = w.pt;
  if (w.cat) it.cat = w.cat;
  return it;
}
// "中国（ちゅうごく）①［名］" — the shape textbooks print, reused in feedback
function jpForm(q) {
  const tail = (q.pt || '') + (q.cat ? `［${q.cat}］` : '');
  return q.km ? `${q.km}（${q.k}）${tail}` : q.k + tail;
}
function buildPool() {
  if (settings.content === 'kana') return kanaItems(KANA.filter(e => settings.kanaTypes.has(e.type)), settings.kanaScript);
  if (settings.content === 'mine') {
    const all = UserWords.words.map(w => ({ ...wordItem(w), b: difficulty(w.k) }));
    // 手写听写 needs a stroke template for every kana in the word
    return settings.mode === 'd' ? all.filter(it => writable(it.k)) : all;
  }
  const scr = { wh: 'h', wk: 'k', wm: 'b' }[settings.content];
  return DATA.words.filter(w => (scr === 'b' || w.s === scr) && (settings.diff === 'all' || w.b === +settings.diff)).map(wordItem);
}
// unseen first, then words you got wrong before
function pick(pool, n) {
  const items = pool.slice();
  const w = items.map(it => { const s = stat[it.k]; return s ? 1 + 2 * Math.min(s[1], 3) : 4; });
  const out = [];
  while (out.length < n && items.length) {
    let total = 0; for (const x of w) total += x;
    let r = Math.random() * total, j = 0;
    for (; j < items.length - 1; j++) { r -= w[j]; if (r < 0) break; }
    out.push(items[j]); items.splice(j, 1); w.splice(j, 1);
  }
  return out;
}
function modeLabel() {
  let s;
  if (settings.content === 'kana') {
    const t = KTYPES.filter(([v]) => settings.kanaTypes.has(v)).map(([v]) => KSHORT[v]).join('+') || '—';
    s = `假名·${t}·${SCRIPT_LABEL[settings.kanaScript]}`;
  } else if (settings.content === 'mine') s = '我的词表';
  else s = `${label(CONTENT, settings.content)}·${label(DIFF, settings.diff)}`;
  return modePrefix(settings.mode) + s;
}
function afterSetting() {
  const kanaMode = settings.content === 'kana', mine = settings.content === 'mine';
  $('fieldDiff').hidden = kanaMode || mine;
  $('fieldKanaType').hidden = !kanaMode;
  $('fieldKanaScript').hidden = !kanaMode;
  const pool = buildPool();
  const unseen = pool.filter(it => !stat[it.k]).length;
  const skipped = mine && settings.mode === 'd' ? UserWords.words.length - pool.length : 0;
  const n = wantCount();
  $('poolHint').textContent = pool.length
    ? `当前范围共 ${pool.length} 个 · 未做过 ${unseen}` + (n > pool.length ? `，不够 ${n} 题，会全部出完` : '')
      + (skipped ? `（${skipped} 个含识别库外的假名，手写题用不了，切到认读/选择可练）` : '')
    : mine ? (skipped ? `词表里的词都含识别库外的假名，手写题出不了，换认读或选择题` : '词表是空的，先在下方「我的单词表」导入') : '当前范围没有可出的题';
  $('btnStart').disabled = pool.length === 0;
  $('btnStart').textContent = settings.mode === 'd' ? '开始听写' : settings.mode === 'm' ? '开始选择题' : '开始测验';
  saveSettings();
  renderBank();
  saveNotice();
}

/* ---------------- tts ---------------- */
const tts = {
  voice: null, dog: null,
  init() {
    if (!('speechSynthesis' in window)) return;
    const find = () => {
      const v = speechSynthesis.getVoices().find(v => /^ja/i.test(v.lang));
      if (v && !this.voice) { this.voice = v; document.body.classList.add('tts'); $('ttsNote').hidden = true; }
      return !!v;
    };
    if (find()) return;
    speechSynthesis.addEventListener('voiceschanged', find);
    setTimeout(find, 1500);
  },
  speak(text) {
    if (!this.voice) return;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'ja-JP'; u.voice = this.voice; u.rate = 0.9;
    speechSynthesis.speak(u);
    clearTimeout(this.dog);
    this.dog = setTimeout(() => speechSynthesis.cancel(), 4000);
  },
};
const SPK_SVG = '<svg viewBox="0 0 16 16"><path d="M2 6h3l4-3v10l-4-3H2z"/><path d="M11 5.5a3 3 0 0 1 0 5" stroke="currentColor" stroke-width="1.4" fill="none"/></svg>';
const spkBtn = k => `<button type="button" class="spk" data-say="${esc(k)}">${SPK_SVG}读音</button>`;
document.addEventListener('click', e => {
  const b = e.target.closest('[data-say]');
  if (b) tts.speak(b.dataset.say);
});

/* ---------------- screens ---------------- */
const show = id => {
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('on'));
  $(id).classList.add('on');
  document.body.classList.toggle('wide', id === 'ref');
  window.scrollTo(0, 0);
};
function route() {
  if (location.hash === '#ref') { renderRef(); show('ref'); }
  else if ($('ref').classList.contains('on')) show('home');
}
window.addEventListener('hashchange', route);

/* ---------------- quiz ---------------- */
let quiz = null, timerId = null, autoId = null, lockUntil = 0;
const AMBIG = { 'お': 'o（あ行）', 'を': 'wo（わ行）', 'じ': 'ji（ざ行）', 'ぢ': 'di（だ行）', 'ず': 'zu（ざ行）', 'づ': 'du（だ行）' };
const TWIN = { 'お': 'を', 'を': 'お', 'じ': 'ぢ', 'ぢ': 'じ', 'ず': 'づ', 'づ': 'ず' };

function startQuiz(items, lab, opts = {}) {
  clearInterval(timerId); clearTimeout(autoId);
  quiz = { mode: settings.mode, items, label: lab, i: 0, ok: 0, no: 0, phase: 'ask', records: [], t0: Date.now(),
    from: opts.from || 'home', again: opts.again || null };
  timerId = setInterval(() => { if (quiz) $('qTime').textContent = fmt(Math.floor((Date.now() - quiz.t0) / 1000)); }, 500);
  $('qTime').textContent = '00:00';
  if (location.hash) history_replace();
  show('quiz');
  renderQ();
}
function history_replace() { history.replaceState(null, '', location.pathname + location.search); }
function startFromSettings() {
  const pool = buildPool();
  if (!pool.length) return;
  startQuiz(pick(pool, wantCount()), modeLabel(), { again: startFromSettings });
}
function fitWord() {
  const el = $('qWord'), card = $('qCard');
  const len = Math.max(1, [...quiz.items[quiz.i].k].length);
  el.style.fontSize = Math.max(28, Math.min(72, Math.floor((card.clientWidth - 56) / len))) + 'px';
  el.style.wordBreak = len > 8 ? 'normal' : 'keep-all';
}
function scriptTag(q) {
  const s = q.s === 'k' ? '片假名' : '平假名';
  return q.kind === 'kana' ? `${s} · ${TYPE_LABEL[q.e.type]}` : s;
}
function promptOf(q) {
  if (q.kind === 'kana') { const h = q.e.h || q.e.k; return AMBIG[h] || q.e.r; }
  return q.r;
}
function twinNote(q) {
  if (q.kind !== 'kana') return '';
  const h = q.e.h || q.e.k, t = TWIN[h];
  if (!t) return '';
  const te = LOOKUP[t];
  const show = x => q.s === 'k' ? x.k : x.h;
  return `<div class="yours">同音：${show(q.e)}（${q.e.row}行）· ${show(te)}（${te.row}行）</div>`;
}
function setRows(on) {
  ['rowType', 'rowCheck', 'rowJudge', 'rowNext', 'rowMcq'].forEach(id => { $(id).hidden = !on.includes(id); });
}

/* ---------------- writing pad ---------------- */
const pad = { boxes: [], chars: [], last: null, font: null };
const INK = '#1B2733', MODEL = '#1F4E79';
const KANA_FONT = getComputedStyle(document.documentElement).getPropertyValue('--kana').trim();
function padSetup(q) {
  pad.chars = [...q.k]; pad.boxes = []; pad.last = null;
  // google serves the face in unicode-range slices, pull the ones this word needs before the check
  pad.font = document.fonts ? document.fonts.load(`600 40px ${KANA_FONT}`, q.k).catch(() => {}) : Promise.resolve();
  const wrap = $('padBoxes'); wrap.innerHTML = '';
  const n = pad.chars.length, dpr = window.devicePixelRatio || 1;
  // tablet: allow much larger boxes so a stylus has room; phones keep the old cap
  const vw = window.innerWidth;
  const cap = vw >= 900 ? 200 : vw >= 700 ? 160 : 112;
  const minSize = vw >= 700 ? 96 : 64;   // below this a kana is no longer writable with a finger
  const gap = 6, avail = $('qCard').clientWidth;
  // one row if the word fits at a comfortable size, otherwise split into balanced rows
  // (a 5+1 wrap on a phone leaves one lonely box, which reads as a bug)
  let size = Math.floor((avail - gap * (n - 1)) / n);
  if (size < minSize && n > 1) {
    const perRowMax = Math.max(1, Math.floor((avail + gap) / (minSize + gap)));
    const perRow = Math.ceil(n / Math.ceil(n / perRowMax));
    size = Math.floor((avail - gap * (perRow - 1)) / perRow);
  }
  size = Math.max(minSize, Math.min(cap, size));
  wrap.style.setProperty('--box', size + 'px');
  pad.chars.forEach(c => {
    const el = document.createElement('div'); el.className = 'box';
    const cv = document.createElement('canvas');
    cv.width = size * dpr; cv.height = size * dpr;
    cv.style.width = cv.style.height = size + 'px';
    el.appendChild(cv); wrap.appendChild(el);
    const ctx = cv.getContext('2d');
    ctx.scale(dpr, dpr);
    const st = { el, cv, ctx, size, c, strokes: [], cur: null, mark: '', fade: 1, raf: 0 };
    cv.addEventListener('pointerdown', e => padDown(st, e));
    cv.addEventListener('pointermove', e => padMove(st, e));
    cv.addEventListener('pointerup', e => padUp(st, e));
    cv.addEventListener('pointercancel', e => padUp(st, e));
    pad.boxes.push(st);
  });
  $('pad').hidden = false;
  $('padBar').hidden = false;
  padSync();
}
function padPos(st, e) { const r = st.cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }
function padDown(st, e) {
  if (!quiz || quiz.phase !== 'ask') return;
  e.preventDefault();
  st.cv.setPointerCapture(e.pointerId);
  st.cur = [padPos(st, e)];
}
function padMove(st, e) {
  if (!st.cur) return;
  e.preventDefault();
  st.cur.push(padPos(st, e));
  if (!st.raf) st.raf = requestAnimationFrame(() => { st.raf = 0; padRedraw(st); });
}
function padUp(st) {
  if (!st.cur) return;
  if (st.cur.length === 1) st.cur.push([st.cur[0][0] + 0.5, st.cur[0][1] + 0.5]);
  st.strokes.push(st.cur); st.cur = null; pad.last = st;
  padRedraw(st);
  padSync();
}
// display only, stored points go to the recogniser as they are
function padStroke(ctx, s, w) {
  let p = s;
  if (p.length > 2) {
    p = [s[0]];
    for (let i = 0; i < s.length - 1; i++) {
      const [ax, ay] = s[i], [bx, by] = s[i + 1];
      p.push([ax * .75 + bx * .25, ay * .75 + by * .25], [ax * .25 + bx * .75, ay * .25 + by * .75]);
    }
    p.push(s[s.length - 1]);
  }
  const d = [0];
  for (let i = 1; i < p.length; i++) d.push(d[i - 1] + Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]));
  const L = d[d.length - 1], k = Math.max(0, Math.min(1, (L - 2 * w) / (6 * w)));   // dots and ticks stay full width
  for (let i = 1; i < p.length; i++) {
    const m = (d[i] + d[i - 1]) / 2;
    const head = .6 + .4 * Math.min(1, m / (2.5 * w)), tail = .4 + .6 * Math.min(1, (L - m) / (4 * w));
    ctx.lineWidth = w * (1 - k * (1 - head * tail));
    ctx.beginPath(); ctx.moveTo(p[i - 1][0], p[i - 1][1]); ctx.lineTo(p[i][0], p[i][1]); ctx.stroke();
  }
}
function padRedraw(st) {
  const ctx = st.ctx;
  ctx.clearRect(0, 0, st.size, st.size);
  if (st.mark) padModel(st);
  ctx.lineCap = 'round'; ctx.strokeStyle = INK;
  const w = Math.max(3.4, st.size / 19);
  st.strokes.forEach(s => padStroke(ctx, s, w));
  if (st.cur && st.cur.length > 1) padStroke(ctx, st.cur, w);
}
// answer glyph under the ink, same face as the card. 0.9em + baseline at .805 lines up with the kanjivg box
function padModel(st) {
  const ctx = st.ctx;
  ctx.save();
  ctx.font = `600 ${st.size * 0.9}px ${KANA_FONT}`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = MODEL; ctx.globalAlpha = (st.mark === 'ok' ? .12 : .3) * st.fade;
  ctx.fillText(st.c, st.size / 2, st.size * 0.805);
  ctx.restore();
}
function padMark(st, ok) {
  const first = !st.mark;
  st.mark = ok ? 'ok' : 'no';
  st.el.classList.toggle('ok', ok); st.el.classList.toggle('no', !ok);
  if (!first || matchMedia('(prefers-reduced-motion: reduce)').matches) { padRedraw(st); return; }
  const t0 = performance.now();
  const step = now => { st.fade = Math.min(1, (now - t0) / 220); padRedraw(st); if (st.fade < 1) requestAnimationFrame(step); };
  step(t0);
}
const padInk = () => pad.boxes.some(b => b.strokes.length);
function padSync() { $('btnCheck').disabled = !padInk(); }
function padUndo() {
  if (!quiz || quiz.phase !== 'ask') return;
  const st = pad.last && pad.last.strokes.length ? pad.last : pad.boxes.slice().reverse().find(b => b.strokes.length);
  if (!st) return;
  st.strokes.pop(); padRedraw(st); padSync();
}
function padClear() {
  if (!quiz || quiz.phase !== 'ask') return;
  pad.boxes.forEach(st => { st.strokes = []; padRedraw(st); });
  padSync();
}
function padCheck() {
  if (!quiz || quiz.phase !== 'ask' || quiz.mode !== 'd' || !padInk()) return;
  const q = quiz.items[quiz.i];
  const results = pad.boxes.map((st, i) => {
    const strokes = st.strokes.map(s => s.map(([x, y]) => [x / st.size * 109, y / st.size * 109]));
    const v = strokes.length ? verifyBox(strokes, pad.chars[i]) : { ok: false, reason: 'empty', candidates: [] };
    padMark(st, v.ok);
    return v;
  });
  // hybrid: whole-word candidate pass over the per-box top-K (no box is prepared
  // or ranked twice), then the dictionary prior may rescue a failed box only when
  // the word matched the target AND the ink there is plausible - a scribbled box
  // or a word the ink clearly spells differently is never overridden
  const verdict = window.WordRecog
    ? WordRecog.jointVerdict(results, q.k)
    : { word: null, ok: results.every(r => r.ok), rescued: [] };
  const boxes = pad.boxes;
  pad.font.then(() => boxes.forEach(padRedraw));
  quiz.phase = 'reveal';
  revealCard(q);
  $('btnPaper').hidden = true;
  $('padBar').hidden = true;
  // the record keeps what backs the verdict - each box's own result and where the whole-word
  // pass stepped in - so the kana stats can tell か from さ and な; the ink itself stays on the pad
  settle(verdict.ok, '', true, { src: 'hand', boxes: results.map(r => r.ok), rescued: verdict.rescued });
  const fb = $('qFb');
  if (verdict.ok) {
    const note = verdict.rescued.length
      ? ` · 整词核对（第 ${verdict.rescued.map(i => i + 1).join('、')} 格按「${q.k}」通过）`
      : ' · 自动核对';
    fb.querySelector('.big').textContent = '✓ 写对了' + note;
    // per-box and whole-word results shown together: on a plain all-correct
    // word, say what the word-level pass confirmed as well (a rescue already
    // names the word in the headline)
    if (pad.chars.length > 1 && !verdict.rescued.length && verdict.word && verdict.word.recognized === q.k)
      fb.insertAdjacentHTML('beforeend', `<div class="why">整词核对：<b lang="ja">${esc(q.k)}</b> ✓</div>`);
    clearTimeout(autoId); autoId = setTimeout(next, 1400);
  } else {
    const bad = results.map((r, i) => ({ r, i })).filter(x => !x.r.ok);
    const why = bad.map(({ r, i }) => {
      const at = pad.chars.length > 1 ? `第 ${i + 1} 格` : '';
      if (r.reason === 'empty') return at + '没写';
      if (r.reason === 'voice') return at + `浊点不对，像 ${r.looksLike}`;
      return at + `不像 ${pad.chars[i]}` + (r.looksLike ? `，像 ${r.looksLike}` : '');
    }).join('；');
    fb.querySelector('.big').textContent = '× 核对没过';
    fb.insertAdjacentHTML('beforeend', `<div class="why">${esc(why)}。浅色字是标准写法，看错了可以改判。</div>`);
    if (verdict.word && verdict.word.recognized && verdict.word.recognized !== q.k && pad.chars.length > 1)
      fb.insertAdjacentHTML('beforeend', `<div class="why">整词看着像 <b lang="ja">${esc(verdict.word.recognized)}</b></div>`);
  }
}
function undoLink() {
  const u = $('btnUndo');
  const prev = quiz.records[quiz.i - 1];
  if (quiz.mode === 'd' && quiz.phase === 'ask' && prev && prev.self) {
    u.hidden = false; u.textContent = prev.ok ? '上一题其实写错了？改回' : '上一题其实写对了？改回';
    u.onclick = () => flip(quiz.i - 1);
  } else if (quiz.mode === 'd' && quiz.phase === 'fb' && !quiz.records[quiz.i].ok) {
    u.hidden = false; u.textContent = '点错了？改成写对了';
    u.onclick = () => flip(quiz.i);
  } else u.hidden = true;
}
function live() {
  $('liveOk').textContent = '✓ ' + quiz.ok;
  $('liveNo').textContent = '× ' + quiz.no;
}
function renderQ() {
  const q = quiz.items[quiz.i], d = quiz.mode === 'd', m = quiz.mode === 'm';
  quiz.phase = 'ask';
  $('qTag').textContent = `第 ${quiz.i + 1} 题`;
  $('qNum').textContent = `${quiz.i + 1} / ${quiz.items.length}`;
  $('qBar').style.width = (quiz.i / quiz.items.length * 100) + '%';
  $('qFb').innerHTML = '';
  $('qCard').className = 'qcard';
  const st = $('qScript');
  if (d || m || q.kind === 'kana') { st.hidden = false; st.textContent = scriptTag(q); st.className = 'qtag right ' + (q.s === 'k' ? 'kata' : 'hira'); }
  else st.hidden = true;
  const w = $('qWord');
  w.style.fontSize = ''; w.style.wordBreak = '';
  if (m) {
    w.className = 'kword prompt';
    w.innerHTML = q.kind === 'kana'
      ? `<div class="rom">${esc(promptOf(q))}</div><div class="hint">选出对应的${q.s === 'k' ? '片假名' : '平假名'}</div>`
      : `<div class="rom mcqmean"${q.km && !q.m ? ' lang="ja"' : ''}>${esc(q.m || q.km || q.r)}</div>` +
        `<div class="hint">选出对应的假名写法</div>`;
    $('pad').hidden = true;
    quiz.mcq = mcqOptions(q);
    const row = $('rowMcq');
    row.innerHTML = quiz.mcq.map((k, i) => `<button type="button" class="opt" lang="ja"><span class="key">${i + 1}</span>${esc(k)}</button>`).join('');
    row.querySelectorAll('.opt').forEach((b, i) => { b.onclick = () => mcqPick(i); });
    setRows(['rowMcq']);
    $('btnGiveup').hidden = true;
    $('btnPaper').hidden = true;
  } else if (d) {
    w.className = 'kword prompt';
    // kanji word -> ask for the kana (real 默写); no kanji -> romaji is the dictation cue
    const head = q.km
      ? `<div class="kanji" lang="ja">${esc(q.km)}</div>`
      : `<div class="rom">${esc(promptOf(q))}</div>`;
    const meta = (q.pt || '') + (q.cat ? `［${q.cat}］` : '');
    const mean = q.m ? `<div class="mean">（${esc(q.m)}）</div>` : '';
    const peek = q.km
      ? `<button type="button" class="hintbtn" id="btnHint">提示读音</button><div class="rom peek" hidden>${esc(q.r)}</div>`
      : '';
    w.innerHTML = head + `<div class="meta">${esc(meta)}</div>` + mean + peek +
      `<div class="hint">在下面的格子里写${q.s === 'k' ? '片假名' : '平假名'}，一格一个</div>`;
    padSetup(q);
    setRows(['rowCheck']);
    $('btnGiveup').hidden = true;
    $('btnPaper').hidden = false;
  } else {
    w.className = 'kword'; w.textContent = q.k; fitWord();
    $('pad').hidden = true;
    setRows(['rowType']);
    const inp = $('qInput');
    inp.value = ''; inp.readOnly = false; inp.focus();
    const go = $('btnGo'); go.textContent = '提交'; go.className = 'go';
    $('btnGiveup').hidden = false;
    $('btnPaper').hidden = true;
  }
  undoLink();
  live();
}
function revealCard(q) {
  const w = $('qWord');
  w.className = 'kword'; w.textContent = q.k; fitWord();
  $('qFb').innerHTML = `<div><span class="romaji">${esc(q.r)}</span> <span class="mean">${meanTail(q)}</span>${spkBtn(q.k)}</div>` + formNote(q) + twinNote(q);
}
// kanji form of the word, shown once the answer is out
function formNote(q) {
  return q.km ? `<div class="kml" lang="ja">${esc(jpForm(q))}</div>` : '';
}
// wrote on paper: show the answer and grade it yourself
function reveal() {
  if (!quiz || quiz.phase !== 'ask' || quiz.mode !== 'd') return;
  quiz.phase = 'reveal';
  $('pad').hidden = true;
  $('btnPaper').hidden = true;
  revealCard(quiz.items[quiz.i]);
  setRows(['rowJudge']);
  lockUntil = Date.now() + 250;
  undoLink();
}
function judge(ok) {
  if (!quiz || quiz.phase !== 'reveal' || Date.now() < lockUntil) return;
  settle(ok, '', true, { src: 'paper' });
}
function meanTail(q) { return q.m ? `（${esc(q.m)}）` : ''; }
function rubyWord(q, miss) {
  return tokenize(q.k).map((s, i) => {
    const rt = s.e ? s.e.r : s.n ? 'n' : s.sok ? '' : s.cho ? '-' : '?';
    const t = s.t || (s.sok ? (q.s === 'k' ? 'ッ' : 'っ') : s.cho ? 'ー' : '');
    return `<ruby${i === miss ? ' class="miss"' : ''}>${esc(t)}<rt>${rt}</rt></ruby>`;
  }).join('');
}
// ev, when there is any, is what backs the verdict and is kept on the record for the kana
// stats: { src: 'hand' | 'paper' | 'mcq' | 'type' | 'giveup', ... } - see kanaOutcomes in
// check.js for what each source can say about the individual kana
function settle(ok, ans, self, ev) {
  const q = quiz.items[quiz.i];
  quiz.phase = 'fb';
  quiz.records.push({ ...q, ok, ans, self: !!self, ev });
  ok ? quiz.ok++ : quiz.no++;
  live();
  $('qBar').style.width = ((quiz.i + 1) / quiz.items.length * 100) + '%';
  $('btnGiveup').hidden = true;
  $('qCard').classList.add(ok ? 'good' : 'bad');
  const fb = $('qFb');
  if (ok) {
    fb.innerHTML = `<div class="big good">${self ? '✓ 写对了' : '✓ 正确'}</div>
      <div><span class="romaji">${esc(q.r)}</span> <span class="mean">${meanTail(q)}</span>${spkBtn(q.k)}</div>` + formNote(q);
    if (self) setRows([]); else $('qInput').readOnly = true;
    autoId = setTimeout(next, self ? 700 : 800);
  } else if (self) {
    fb.innerHTML = `<div class="big bad">× 写错了</div>
      <div><span class="romaji bad">${esc(q.r)}</span> <span class="mean">${meanTail(q)}</span>${spkBtn(q.k)}</div>` + formNote(q) +
      `<div class="yours">已记入错题本，在纸上订正一遍再走</div>`;
    setRows(['rowNext']);
  } else {
    const miss = ans ? firstMismatch(q.k, ans) : -1;
    if (ans) $('qWord').innerHTML = `<span>${rubyWord(q, miss)}</span>`;
    fb.innerHTML = `<div class="big bad">× 不对</div>
      <div>正确读音 <span class="romaji bad">${esc(q.r)}</span> <span class="mean">${meanTail(q)}</span>${spkBtn(q.k)}</div>` + formNote(q) +
      (ans ? `<div class="yours">你写的：${esc(ans)}</div>` : '');
    $('qInput').readOnly = true;
    const go = $('btnGo'); go.textContent = '下一题'; go.className = 'go next';
    go.focus();
  }
  undoLink();
}
function flip(idx) {
  const r = quiz.records[idx];
  if (!r) return;
  r.ok = !r.ok;
  r.ok ? (quiz.ok++, quiz.no--) : (quiz.ok--, quiz.no++);
  // a person overruled the pad, so its per-box flags no longer describe this verdict: drop
  // them. The kana stats then follow the final verdict alone - right means every kana of the
  // word is right, wrong means nothing says which kana was the wrong one, so none is guessed
  if (r.ev) r.ev = { src: r.ev.src };
  live();
  if (idx === quiz.i && quiz.phase === 'fb') {
    $('qCard').className = 'qcard good';
    $('qFb').querySelector('.big').outerHTML = '<div class="big good">✓ 改为写对了</div>';
    if (!$('pad').hidden) pad.boxes.forEach(st => padMark(st, true));
    setRows([]);
    $('btnUndo').hidden = true;
    autoId = setTimeout(next, 500);
  } else undoLink();
}
// multiple choice: 4 options, same-script distractors first (this round's items, then the pool)
function mcqOptions(q) {
  const cand = new Map();
  [...quiz.items, ...buildPool()].forEach(it => { if (it.k !== q.k) cand.set(it.k, it); });
  const all = [...cand.values()];
  const same = all.filter(it => it.s === q.s), rest = all.filter(it => it.s !== q.s);
  const others = shuffle(same).concat(shuffle(rest)).slice(0, 3).map(it => it.k);
  return shuffle([q.k, ...others]);
}
function mcqPick(i) {
  if (!quiz || quiz.phase !== 'ask' || quiz.mode !== 'm') return;
  const q = quiz.items[quiz.i];
  const ok = quiz.mcq[i] === q.k;
  document.querySelectorAll('#rowMcq .opt').forEach((b, j) => {
    b.disabled = true;
    if (quiz.mcq[j] === q.k) b.classList.add('right');
    else if (j === i) b.classList.add('wrong');
  });
  settle(ok, '', false, { src: 'mcq' });
  if (!ok) {
    const w = $('qWord'); w.className = 'kword'; w.textContent = q.k; fitWord();  // reveal the right kana
    setRows(['rowNext']);
  }
}
function submit() {
  if (!quiz || quiz.phase !== 'ask' || quiz.mode !== 'r') return;
  const raw = $('qInput').value;
  if (!raw.trim()) { $('qInput').focus(); return; }
  const q = quiz.items[quiz.i], ans = raw.trim(), ok = checkAnswer(q.k, ans);
  // the kana the input failed at is the one counted wrong; the same kana elsewhere in the
  // word is not implicated
  settle(ok, ans, false, { src: 'type', miss: ok ? -1 : firstMismatch(q.k, ans) });
}
function next() {
  if (!quiz || quiz.phase !== 'fb') return;
  clearTimeout(autoId);
  if (quiz.i + 1 < quiz.items.length) { quiz.i++; renderQ(); }
  else finish();
}
function exitQuiz() {
  clearInterval(timerId); clearTimeout(autoId);
  const from = quiz && quiz.from;
  quiz = null;
  if (from === 'ref') location.hash = '#ref'; else show('home');
}

/* ---------------- stats ---------------- */
const dayKey = d => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
function bumpDay(n) {
  const t = dayKey(new Date());
  if (!day || day.d !== t) {
    const y = new Date(); y.setDate(y.getDate() - 1);
    day = { d: t, n: 0, streak: day && day.d === dayKey(y) ? day.streak + 1 : 1 };
  }
  day.n += n;
}
// the kana a wrong record got wrong, by its place in the word (kanaOutcomes in check.js).
// A record without per-kana evidence - graded on paper, multiple choice, given up, or a
// verdict a person overrode - names none; nothing guesses where the mistake was
function weakLine(records) {
  const cnt = {};
  records.forEach(r => {
    const o = kanaOutcomes(r.k, r.ok, r.ev);
    if (o) o.forEach(x => { if (!x.ok) cnt[x.kana] = (cnt[x.kana] || 0) + 1; });
  });
  const top = Object.entries(cnt).sort((a, b) => b[1] - a[1]).slice(0, 4);
  return top.length ? '本组出错的假名：' + top.map(([t, n]) => `<b lang="ja">${esc(t)}</b>×${n}`).join(' ') : '';
}
async function finish() {
  if (quiz.phase === 'done') return;
  quiz.phase = 'done';
  clearInterval(timerId); clearTimeout(autoId);
  const secs = Math.floor((Date.now() - quiz.t0) / 1000);
  const total = quiz.records.length, ok = quiz.ok;
  const B = bank[quiz.mode] || (bank[quiz.mode] = {});
  let added = 0, removed = 0;
  quiz.records.forEach(r => {
    const e = B[r.k];
    if (r.ok) { if (e) { e.s++; if (e.s >= 2) { delete B[r.k]; removed++; } } }
    else { if (!e) added++; B[r.k] = { w: (e ? e.w : 0) + 1, s: 0 }; }
    const s = stat[r.k] || [0, 0]; s[0]++; if (!r.ok) s[1]++; stat[r.k] = s;
    // kana stats move only on per-kana evidence; a record without any leaves them as they are
    const ko = kanaOutcomes(r.k, r.ok, r.ev);
    if (ko) ko.forEach(x => { const s = kstat[x.kana] || [0, 0]; s[x.ok ? 0 : 1]++; kstat[x.kana] = s; });
  });
  // five keys, written one after the other: an earlier one landing says nothing about the next.
  // Each key that does not land is kept in `unsaved` with this round's final value, and the
  // retry writes that value again - the settlement above never runs twice
  save('bank', bank); save('stat', stat); save('kana', kstat);
  const last = hist.find(h => h.label === quiz.label);
  hist.unshift({ t: Date.now(), mode: quiz.mode, label: quiz.label, ok, total, s: secs });
  hist = hist.slice(0, 20);
  save('hist', hist);
  bumpDay(total);
  save('day', day);
  renderHome();

  $('resSub').textContent = quiz.label + '　' + new Date().toLocaleDateString('zh-CN');
  $('resScore').textContent = ok;
  $('resTotal').textContent = '/ ' + total;
  $('resAcc').textContent = Math.round(ok / total * 100) + '%';
  $('resTime').textContent = fmt(secs);
  $('resLast').hidden = !last;
  if (last) $('resLastVal').textContent = `${last.ok}/${last.total}`;
  $('resGrid').innerHTML = quiz.records.map((r, i) =>
    `<span class="mark ${r.ok ? 'ok' : 'no'}"><i>${r.ok ? '✓' : '×'}</i>${i + 1}</span>`).join('');
  const wrongs = quiz.records.filter(r => !r.ok);
  const weak = weakLine(wrongs);
  $('resWeak').hidden = !weak; $('resWeak').innerHTML = weak;
  $('resWrongBox').hidden = !wrongs.length;
  $('resPerfect').hidden = !!wrongs.length;
  const note = [];
  if (added) note.push(`${added} 个记入错题本`);
  if (removed) note.push(`${removed} 个连对两次已移出`);
  $('resBankNote').hidden = !note.length;
  $('resBankNote').textContent = note.join('，') + (added ? '，连对两次自动移出。' : '。');
  $('btnRedoWrong').hidden = !wrongs.length;
  $('btnHome').textContent = quiz.from === 'ref' ? '返回五十音图' : '返回设置';
  if (wrongs.length) {
    $('resWrongTitle').textContent = `错题 ${wrongs.length} 个 · 读三遍再走`;
    $('resWrongList').innerHTML = wrongs.map(r => {
      const idx = quiz.records.indexOf(r) + 1;
      return `<div class="wrong"><span class="n">${idx}</span><span class="w" lang="ja">${esc(r.k)}</span>
        <span>${r.km ? `<b class="kml">${esc(r.km)}</b> ` : ''}<span class="r">${esc(r.r)}</span> <span class="m">${meanTail(r)}</span>
        ${r.ans ? `<span class="u">${esc(r.ans)}</span>` : ''}${spkBtn(r.k)}</span></div>`;
    }).join('');
  }
  show('result');
}

/* ---------------- home ---------------- */
function bankItems(mode) {
  return Object.keys(bank[mode] || {}).map(k => {
    const w = WORD.get(k) || UserWords.words.find(u => u.k === k);
    if (w) return wordItem(w);
    const e = LOOKUP[k];
    return e ? kanaItem(e, k === e.k && e.h !== e.k ? 'k' : 'h') : null;
  }).filter(Boolean);
}
function renderBank() {
  const nr = Object.keys(bank.r).length, nd = Object.keys(bank.d).length, nm = Object.keys(bank.m || {}).length;
  const n = settings.mode === 'd' ? nd : settings.mode === 'm' ? nm : nr;
  const total = nr + nd + nm;
  $('bankCnt').textContent = total ? `认读 ${nr} · 听写 ${nd} · 选择 ${nm}` : '';
  $('bankInfo').textContent = bankMsg || (total ? '连对两次自动移出。练错题按当前题型出题。' : '错题本是空的，答错的题会自动记到这里。');
  $('btnBank').disabled = !n; $('btnBank').textContent = n ? `练错题（${Math.min(n, 40)}）` : '练错题';
  $('btnClear').disabled = !total; $('btnClear').textContent = '清空错题本';
}
let histAll = false;
function renderHome() {
  renderBank();
  const ul = $('histList');
  const rows = histAll ? hist : hist.slice(0, 3);
  ul.innerHTML = rows.length ? rows.map(h => {
    const d = new Date(h.t);
    const when = `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    const perfect = h.ok === h.total ? ' perfect' : '';
    return `<li><span class="when">${when}</span><span class="what">${esc(h.label)}</span>
      <span class="score${perfect}">${h.ok}/${h.total}</span><span class="minor">${fmt(h.s)}</span></li>`;
  }).join('') : '<li class="empty">还没有记录，先来一组吧。</li>';
  $('btnMoreHist').hidden = hist.length <= 3;
  $('btnMoreHist').textContent = histAll ? '收起 ▴' : `全部 ${hist.length} 条 ▾`;
  const t = $('today');
  if (day && day.d === dayKey(new Date())) { t.hidden = false; t.textContent = `今天 ${day.n} 题 · 连续 ${day.streak} 天`; }
  else t.hidden = true;
  saveNotice();
}

/* ---------------- kana chart ---------------- */
let refScript = load('refScript', 'h');
const REF_SCRIPT = [['h', '平假名'], ['k', '片假名'], ['b', '对照']];
const SECTIONS = [
  { id: 'sei', title: '清音', types: ['sei'], cols: 5, head: ['a', 'i', 'u', 'e', 'o'] },
  { id: 'dak', title: '浊音 · 半浊音', types: ['dak', 'han'], cols: 5, head: ['a', 'i', 'u', 'e', 'o'] },
  { id: 'yo', title: '拗音', types: ['yo'], cols: 3, head: ['ゃ', 'ゅ', 'ょ'] },
  { id: 'gai', title: '外来语音', types: ['gai'], gai: true },
];
const pickState = {};   // section id -> Set of row labels
function cellText(e) {
  if (refScript === 'b' && e.h) return `<span class="kn pair">${e.h}<i>${e.k}</i></span>`;
  return `<span class="kn">${refScript === 'k' || !e.h ? e.k : e.h}</span>`;
}
function cell(e) {
  const say = refScript === 'k' || !e.h ? e.k : e.h;
  return `<button type="button" class="cell" data-say="${say}" lang="ja">${cellText(e)}<span class="rm">${e.show}</span></button>`;
}
function rowsOf(sec) { return sec.types.flatMap(t => TABLES[t].map(r => ({ ...r, type: t }))); }
function renderSection(sec) {
  const rows = rowsOf(sec);
  const sel = pickState[sec.id] || (pickState[sec.id] = new Set(rows.map(r => r.label)));
  let grid;
  if (sec.gai) {
    grid = '<div class="gai">' + rows.map(r => `<span class="grp">${r.label} 组</span>` + r.cells.map(cell).join('')).join('') + '</div>';
  } else {
    let body = sec.head.map(h => `<span class="hd">${h}</span>`).join('');
    rows.forEach((r, i) => {
      if (r.type === 'han') body += '<span class="sep">半浊音</span>';
      if (r.label === 'ん') { body += cell(r.cells[0]) + '<span class="cell note">拨音，占一拍但不单独成音节，见下方规则</span>'; return; }
      body += r.cells.map(c => c ? cell(c) : '<span class="cell empty"></span>').join('');
    });
    grid = `<div class="grid c${sec.cols}">${body}</div>`;
  }
  const count = quizCount(sec, sel);
  const pickrow = `<div class="pickrow" id="pick-${sec.id}" hidden>
    <div class="chips">${rows.map(r => `<button type="button" data-row="${r.label}" class="${sel.has(r.label) ? 'sel' : ''}">${r.label}</button>`).join('')}
      <button type="button" data-row="*">全部</button></div>
    <button type="button" class="go" data-start="${sec.id}" ${count ? '' : 'disabled'}>开始（${count}）</button></div>`;
  return `<div class="panel refsec" id="sec-${sec.id}"><h2>${sec.title}${sec.gai ? ' <span class="cnt">只用片假名</span>' : ''}<button type="button" data-pick="${sec.id}">出题 ›</button></h2>${pickrow}${grid}</div>`;
}
function quizItemsOf(sec, sel) {
  const entries = rowsOf(sec).filter(r => sel.has(r.label)).flatMap(r => r.cells.filter(Boolean));
  return kanaItems(entries, refScript);
}
function quizCount(sec, sel) { return quizItemsOf(sec, sel).length; }
const RULES = `<div class="panel refsec" id="sec-rules"><h2>三条规则</h2><ul class="rules">
  <li><span class="sym">っ</span><div><div class="t"><b>促音</b>　停一拍，下一个辅音双写</div><div class="ex"><i>きって</i> kitte · <i>ざっし</i> zasshi · <i>サッカー</i> sakkaa · <i>まっちゃ</i> matcha</div></div></li>
  <li><span class="sym">ー</span><div><div class="t"><b>长音</b>　前一个元音拉长一拍</div><div class="ex">平假名加元音：<i>おかあさん</i> okaasan · <i>とうきょう</i> toukyou（お段 + う）· <i>おおきい</i> ookii<br>片假名一律写 ー：<i>コーヒー</i> koohii · <i>ケーキ</i> keeki</div></div></li>
  <li><span class="sym">ん</span><div><div class="t"><b>拨音</b>　鼻音占一拍，不单独成音节</div><div class="ex"><i>しんぶん</i> shinbun · <i>さんぽ</i> sanpo（b/m/p 前读 m）· 后接元音加 '：<i>きんえん</i> kin'en</div></div></li>
</ul></div>`;
function renderRef() {
  $('refBody').innerHTML = SECTIONS.map(renderSection).join('') + RULES;
  $('refAnchors').innerHTML = [...SECTIONS.map(s => [s.id, s.title.split(' ')[0]]), ['rules', '规则']]
    .map(([id, t]) => `<button type="button" data-goto="sec-${id}">${t}</button>`).join('');
}
$('refBody').addEventListener('click', e => {
  const pick = e.target.closest('[data-pick]');
  if (pick) { const p = $('pick-' + pick.dataset.pick); p.hidden = !p.hidden; return; }
  const row = e.target.closest('[data-row]');
  if (row) {
    const secEl = row.closest('.refsec'), sec = SECTIONS.find(s => 'sec-' + s.id === secEl.id), sel = pickState[sec.id];
    const all = rowsOf(sec).map(r => r.label);
    if (row.dataset.row === '*') { sel.size === all.length ? sel.clear() : all.forEach(l => sel.add(l)); }
    else sel.has(row.dataset.row) ? sel.delete(row.dataset.row) : sel.add(row.dataset.row);
    const open = !$('pick-' + sec.id).hidden;
    secEl.outerHTML = renderSection(sec);
    $('pick-' + sec.id).hidden = !open;
    return;
  }
  const start = e.target.closest('[data-start]');
  if (start) {
    const sec = SECTIONS.find(s => s.id === start.dataset.start), sel = pickState[sec.id];
    const items = shuffle(quizItemsOf(sec, sel));
    if (!items.length) return;
    const rows = rowsOf(sec).filter(r => sel.has(r.label)).map(r => r.label);
    const lab = `${modePrefix(settings.mode)}假名·${rows.length === rowsOf(sec).length ? sec.title.split(' ')[0] : rows.join('+')}·${refScript === 'b' ? '混合' : SCRIPT_LABEL[refScript]}`;
    const again = () => startQuiz(shuffle(quizItemsOf(sec, sel)), lab, { from: 'ref', again });
    again();
    return;
  }
  const c = e.target.closest('.cell[data-say]');
  if (c && tts.voice) { c.classList.add('lit'); setTimeout(() => c.classList.remove('lit'), 300); }
});
$('refAnchors').addEventListener('click', e => {
  const b = e.target.closest('[data-goto]');
  if (b) $(b.dataset.goto).scrollIntoView({ behavior: 'smooth', block: 'start' });
});

/* ---------------- wiring ---------------- */
seg($('segMode'), MODE, () => settings.mode, v => settings.mode = v);
seg($('segContent'), CONTENT, () => settings.content, v => settings.content = v);
seg($('segDiff'), DIFF, () => settings.diff, v => settings.diff = v);
chips($('chipKana'), KTYPES, settings.kanaTypes);
seg($('segKanaScript'), KSCRIPT, () => settings.kanaScript, v => settings.kanaScript = v);
// 10 / 20 / or type your own number in the third slot
function renderCount() {
  const el = $('segCount'); el.innerHTML = '';
  const sync = () => {
    el.querySelectorAll('button').forEach(b => b.classList.toggle('sel', b.dataset.v === settings.countSel));
    el.querySelector('.cntbox').classList.toggle('sel', settings.countSel === 'custom');
  };
  COUNTS.forEach(([v, text]) => {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = text; b.dataset.v = v;
    b.onclick = () => { settings.countSel = v; sync(); afterSetting(); };
    el.appendChild(b);
  });
  const box = document.createElement('label'); box.className = 'cntbox';
  const inp = document.createElement('input');
  inp.type = 'number'; inp.min = 1; inp.max = 500; inp.inputMode = 'numeric'; inp.value = settings.custom;
  inp.setAttribute('aria-label', '自定义题数');
  inp.onfocus = () => { if (settings.countSel !== 'custom') { settings.countSel = 'custom'; sync(); afterSetting(); } };
  inp.oninput = () => {
    const v = Math.min(500, Math.max(1, Math.floor(+inp.value || 0)));
    if (v) { settings.custom = v; afterSetting(); }
  };
  inp.onblur = () => { inp.value = settings.custom; };
  inp.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); startFromSettings(); } };
  box.append(inp, document.createTextNode('题'));
  el.appendChild(box);
  sync();
}
renderCount();
seg($('segRefScript'), REF_SCRIPT, () => refScript, v => { refScript = v; save('refScript', v); renderRef(); });
afterSetting();

$('btnStart').onclick = startFromSettings;
$('btnGo').onclick = () => quiz && (quiz.phase === 'ask' ? submit() : next());
$('btnCheck').onclick = padCheck;
$('btnPaper').onclick = reveal;
// 提示读音: shows the romaji of a kanji prompt on demand (tap, or press H)
$('qWord').addEventListener('click', e => {
  const b = e.target.closest('#btnHint');
  if (!b) return;
  const pk = $('qWord').querySelector('.peek');
  if (pk) pk.hidden = false;
  b.remove();
});
$('btnPadUndo').onclick = padUndo;
$('btnPadClear').onclick = padClear;
$('btnYes').onclick = () => judge(true);
$('btnNo').onclick = () => judge(false);
$('btnNext').onclick = next;
$('btnGiveup').onclick = () => quiz && quiz.phase === 'ask' && quiz.mode === 'r' && settle(false, '', false, { src: 'giveup' });
let exitArmed = 0;
$('btnExit').onclick = () => {
  const dt = Date.now() - exitArmed;
  if (dt > 400 && dt < 2500) { exitArmed = 0; $('btnExit').textContent = '×'; $('btnExit').classList.remove('armed'); exitQuiz(); return; }
  if (dt <= 400) return;
  exitArmed = Date.now();
  $('btnExit').textContent = '退出?'; $('btnExit').classList.add('armed');
  setTimeout(() => { if (exitArmed) { exitArmed = 0; $('btnExit').textContent = '×'; $('btnExit').classList.remove('armed'); } }, 2500);
};
$('btnAgain').onclick = () => quiz && quiz.again ? quiz.again() : startFromSettings();
$('btnHome').onclick = () => { if (quiz && quiz.from === 'ref') location.hash = '#ref'; else show('home'); };
$('btnRedoWrong').onclick = () => {
  const wrongs = quiz.records.filter(r => !r.ok).map(r => ({ k: r.k, r: r.r, m: r.m, s: r.s, kind: r.kind, e: r.e }));
  if (wrongs.length) startQuiz(shuffle(wrongs), `${modePrefix(quiz.mode)}错题重练`, { from: quiz.from });
};
$('btnBank').onclick = () => {
  const items = shuffle(bankItems(settings.mode)).slice(0, 40);
  const again = () => startQuiz(shuffle(bankItems(settings.mode)).slice(0, 40), `${modePrefix(settings.mode)}错题本`, { again });
  if (items.length) again();
};
let clearArmed = 0;
$('btnClear').onclick = () => {
  const dt = Date.now() - clearArmed;
  if (dt <= 400) return;
  if (dt < 2500) {
    clearArmed = 0;
    const next = { r: {}, d: {}, m: {} }, r = put('bank', next);
    // the book is cleared in the page only once that is stored, so the two cannot disagree.
    // Pressing 清空错题本 again is the retry
    bankMsg = r.ok ? '' : `没有清空错题本：${advice(r.code)}。再点一次「清空错题本」重试。`;
    if (r.ok) bank = next;
    renderHome();
    return;
  }
  clearArmed = Date.now(); $('btnClear').textContent = '再点一次确认清空';
  setTimeout(() => { if (clearArmed) { clearArmed = 0; renderHome(); } }, 2500);
};
$('btnMoreHist').onclick = () => { histAll = !histAll; renderHome(); };

/* ---------------- my word list ---------------- */
function renderUw() {
  $('uwCnt').textContent = UserWords.size ? `${UserWords.size} 词` : '';
  $('btnUwExport').disabled = !UserWords.size;
  $('btnUwClear').disabled = !UserWords.size;
  $('uwList').innerHTML = UserWords.size
    ? UserWords.words.slice(0, 8).map(w =>
        `<span class="uwi${w.nw ? ' nw' : ''}" title="${w.nw ? '含识别库外的假名，只能用于认读/选择' : ''}">` +
        (w.km ? `<span class="km">${esc(w.km)}</span>` : '') +
        `<b lang="ja">${esc(w.k)}</b>` +
        (w.pt || w.cat ? `<span class="pp">${esc((w.pt || '') + (w.cat ? `［${w.cat}］` : ''))}</span>` : '') +
        (w.m ? `<span class="mm">${esc(w.m)}</span>` : '') +
        `<button type="button" data-del="${esc(w.k)}" aria-label="删除">×</button></span>`).join('')
      + (UserWords.size > 8 ? `<span class="minor">… 共 ${UserWords.size} 条</span>` : '')
    : '';
}
// text whose import did not land, kept so the person can retry without finding it again
let retryImport = null;
function uwImport(text, from) {
  const res = UserWords.parse(text, WRITABLE);
  const msgs = [];
  let saved = true;
  if (res.added.length) {
    const r = UserWords.add(res.added);
    if (r.ok) { msgs.push(`✓ 导入 ${res.added.length} 条`); retryImport = null; }
    else {
      // nothing was added and the list is as it was; the text waits here for a retry
      retryImport = { text: String(text), from };
      saved = false;
      msgs.push(`没有保存：${advice(r.code)}。词表没有变化，${from === 'file' ? '文件内容已保留' : '你导入的内容还在'}，可以重试。` +
        `<button type="button" class="giveup" id="btnUwRetry">重试导入</button>`);
    }
  }
  if (res.dup.length) msgs.push(`${res.dup.length} 条重复已跳过`);
  if (res.notes && res.notes.length) msgs.push(`注意：${res.notes.join('、')} 不在手写识别库（共 157 个假名），这些词只能用于认读/选择题`);
  if (res.errors.length) msgs.push(res.errors.slice(0, 5).join('<br>') + (res.errors.length > 5 ? `<br>… 共 ${res.errors.length} 处问题` : ''));
  $('uwMsg').innerHTML = msgs.join('<br>') || '没有可导入的内容';
  $('uwMsg').className = 'minor' + (res.errors.length || !saved ? ' warn' : '');
  // what was typed is cleared only once it is safely in the list
  if (saved && from === 'paste') $('uwText').value = '';
  renderUw(); afterSetting();
  if (retryImport) $('btnUwRetry').onclick = () => { const t = retryImport; if (t) uwImport(t.text, t.from); };
}
$('btnUwAdd').onclick = () => uwImport($('uwText').value, 'paste');
$('btnUwFile').onclick = () => $('uwFile').click();
if ($('btnUwDemo')) $('btnUwDemo').onclick = () => uwImport(LESSONS[0].text, 'demo');
$('uwFile').onchange = async e => {
  const f = e.target.files[0];
  if (!f) return;
  e.target.value = '';
  if (/\.pdf$/i.test(f.name)) {
    $('uwMsg').innerHTML = 'PDF 里的文字网页读不出来（扫描版没有文字层）。<br>' +
      '办法：用 PDF 阅读器「选择文字 → 复制」或截图取字后粘到上面的框里；扫描件也可以先用手机自带 OCR。<br>' +
      '格式照着「1 中国（ちゅうごく）①［名］」写一行一个词就行。';
    $('uwMsg').className = 'minor warn';
    return;
  }
  try { uwImport(await f.text(), 'file'); } catch (err) { $('uwMsg').textContent = '读取失败：' + err.message; $('uwMsg').className = 'minor warn'; }
};
$('btnUwExport').onclick = () => download('我的单词表.txt', UserWords.exportText());
let uwClearArmed = 0;
$('btnUwClear').onclick = () => {
  const dt = Date.now() - uwClearArmed;
  if (dt <= 400) return;
  if (dt < 2500) {
    uwClearArmed = 0;
    const r = UserWords.clear();
    $('btnUwClear').textContent = '清空';
    // the list is cleared only once that is stored; the button is pressed again to retry
    $('uwMsg').textContent = r.ok ? '已清空' : `没有清空：${advice(r.code)}。词表没有变化；再点「清空」并确认一次即可重试。`;
    $('uwMsg').className = 'minor' + (r.ok ? '' : ' warn');
    renderUw(); afterSetting();
    return;
  }
  uwClearArmed = Date.now(); $('btnUwClear').textContent = '再点一次确认清空';
  setTimeout(() => { if (uwClearArmed) { uwClearArmed = 0; $('btnUwClear').textContent = '清空'; } }, 2500);
};
$('uwList').addEventListener('click', e => {
  const b = e.target.closest('[data-del]');
  if (!b) return;
  const r = UserWords.remove(b.dataset.del);
  if (!r.ok) { $('uwMsg').innerHTML = `没有删除「${esc(b.dataset.del)}」：${advice(r.code)}。词表没有变化，再点一次 × 重试。`; $('uwMsg').className = 'minor warn'; }
  renderUw(); afterSetting();
});
renderUw();

document.addEventListener('keydown', e => {
  if (e.isComposing || e.keyCode === 229) return;
  if (!$('quiz').classList.contains('on') || !quiz) return;
  const d = quiz.mode === 'd';
  if (quiz.mode === 'm') {
    if (e.key === 'Enter') { e.preventDefault(); if (quiz.phase === 'fb') next(); return; }
    if (quiz.phase === 'ask' && /^[1-4]$/.test(e.key)) {
      const b = document.querySelectorAll('#rowMcq .opt')[+e.key - 1];
      if (b && !b.disabled) b.click();
    }
    return;
  }
  if (e.key === 'Enter') {
    e.preventDefault();
    if (quiz.phase === 'ask') d ? (padInk() ? padCheck() : reveal()) : submit();
    else if (quiz.phase === 'fb') next();
    return;
  }
  if (!d) return;
  if ((e.key === 'h' || e.key === 'H') && quiz.phase === 'ask' && $('btnHint')) { e.preventDefault(); $('btnHint').click(); return; }
  if (e.key === ' ' && quiz.phase === 'ask') { e.preventDefault(); padInk() ? padCheck() : reveal(); }
  else if (quiz.phase === 'reveal' && e.key === 'ArrowRight') judge(true);
  else if (quiz.phase === 'reveal' && e.key === 'ArrowLeft') judge(false);
});
window.addEventListener('resize', () => { if (quiz && $('quiz').classList.contains('on') && $('qWord').classList.contains('kword') && !$('qWord').classList.contains('prompt')) fitWord(); });
// tablet: after rotate, re-fit the handwriting boxes — but only when they are empty, so ink is never wiped
let padFitT = 0;
window.addEventListener('resize', () => {
  clearTimeout(padFitT);
  padFitT = setTimeout(() => {
    if (!quiz || quiz.phase !== 'ask' || quiz.mode !== 'd' || padInk()) return;
    const q = quiz.items[quiz.i];
    if (q) padSetup(q);
  }, 250);
});

renderHome();
tts.init();
route();
