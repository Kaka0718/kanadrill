// handwriting check for one kana: ink binned into a small grid of orientation channels and
// blurred, then matched against the KanjiVG stroke templates in strokes.js.
// prepareInk() is the shared preprocessing half of verify() and is exported alongside it.
// rankKana() ranks candidates without knowing the expected answer.
// verify() is a thin proxy over verifyKana(), whose decision runs on rankPrepared().
(function () {

const T = typeof STROKES !== 'undefined' ? STROKES : require('./strokes.js');

const CFG = {
  GRID: 10,         // cells per side of the feature map
  DIRS: 4,          // unsigned orientation channels
  SIGMA: 0.85,      // splat width in cells, this is what absorbs deformation
  STEP: 0.22,       // sub-segment length, in cells
  FILL: 0.86,       // how much of the map the long side spans
  STRETCH: 2.2,     // cap on the aspect-ratio-adaptive stretch
  POW: 0.5,         // variance stabilising transform on the cell energies
  ROT: 0.14,        // the query is also matched rotated by +-this (rad)
  SHEAR: 0.16,      // ... sheared by +-this
  ASPECT: 1.12,     // ... and stretched by this factor either way
  FGRID: 16,        // finer map, used only to tell a dakuten from a handakuten
  FSIGMA: 1.1,
  ABS: 0.46,        // distance past which nothing is the expected kana
  SHOW: 0.46,       // past this distance the nearest rival is noise, so do not name it
  TURN: 30,         // turning budget: past this the ink is a scribble, not a glyph
  TURND: 0.24,      // ... but only refuse on that when the shape is a poor match too
  TURNEPS: 0.03,    // simplification tolerance, as a fraction of the glyph size
  SMOOTH: 3.0,      // ink is smoothed over this many tremor widths before it is binned, otherwise
                    // a shaky hand fills the orientation channels with noise. clean ink is untouched
  SMOOTHMAX: 0.07,  // ... but never over more than this much of the glyph size
  RATIO: 1.30,      // how much worse than the best candidate the target may be
  SLACK: 0.02,      // additive slack on the ratio gate
  TWIN: 0.10,       // pair-discriminant margin for voiced/unvoiced twins
  RIVAL: 0.25,      // pair-discriminant margin for everything else
};

const PI = Math.PI;

// small affine pre-warps; matching keeps the best one, which absorbs tilt, slant and squash
const FRAMES = (() => {
  const out = [];
  for (const r of [-CFG.ROT, 0, CFG.ROT]) for (const k of [-CFG.SHEAR, 0, CFG.SHEAR]) for (const a of [1 / CFG.ASPECT, 1, CFG.ASPECT]) {
    const c = Math.cos(r), s = Math.sin(r);
    out.push(r || k || a !== 1 ? [c * a, (c * k - s) / a, s * a, (s * k + c) / a] : null);
  }
  return out;
})();

// how far a sample sits off the line through its neighbours. a mouse gives a unit or two
function tremor(s) {
  const d = [];
  for (let i = 1; i < s.length - 1; i++) {
    const [ax, ay] = s[i - 1], [bx, by] = s[i + 1], [px, py] = s[i];
    const dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy);
    d.push(L < 1e-9 ? Math.hypot(px - ax, py - ay) : Math.abs(dy * (px - ax) - dx * (py - ay)) / L);
  }
  if (!d.length) return 0;
  d.sort((a, b) => a - b);
  return d[d.length >> 1];
}
// gaussian smoothing along the stroke, by as much as the tremor asks for and no more
function smooth(strokes, cap) {
  return strokes.map(s => {
    const r = Math.min(cap, CFG.SMOOTH * tremor(s));
    if (!(r > 0)) return s;
    const inv = -1 / (2 * r * r);
    if (s.length < 4) return s;
    const arc = [0];
    for (let i = 1; i < s.length; i++) arc.push(arc[i - 1] + Math.hypot(s[i][0] - s[i - 1][0], s[i][1] - s[i - 1][1]));
    if (arc[arc.length - 1] < r) return s;
    return s.map((p, i) => {
      let x = 0, y = 0, w = 0;
      for (let j = i; j >= 0 && arc[i] - arc[j] <= 2 * r; j--) {
        const g = Math.exp(inv * (arc[i] - arc[j]) ** 2);
        x += g * s[j][0]; y += g * s[j][1]; w += g;
      }
      for (let j = i + 1; j < s.length && arc[j] - arc[i] <= 2 * r; j++) {
        const g = Math.exp(inv * (arc[j] - arc[i]) ** 2);
        x += g * s[j][0]; y += g * s[j][1]; w += g;
      }
      return [x / w, y / w];
    });
  });
}
function inkSize(strokes) {
  let mnx = Infinity, mxx = -Infinity, mny = Infinity, mxy = -Infinity;
  for (const s of strokes) for (const p of s) {
    if (p[0] < mnx) mnx = p[0];
    if (p[0] > mxx) mxx = p[0];
    if (p[1] < mny) mny = p[1];
    if (p[1] > mxy) mxy = p[1];
  }
  return Math.max(mxx - mnx, mxy - mny);
}

function featurizer(G, SIG) {
  const D = CFG.DIRS, DIM = G * G * D;
  const RAD = Math.ceil(2.6 * SIG), INV = -1 / (2 * SIG * SIG);
  const wx = new Float64Array(2 * RAD + 1), wy = new Float64Array(2 * RAD + 1);

  // gaussian splat: rasterise and blur in one step
  function splat(f, x, y, b0, b1, w0, w1) {
    const lo = Math.floor(x) - RAD, hi = lo + 2 * RAD, jlo = Math.floor(y) - RAD, jhi = jlo + 2 * RAD;
    if (hi < 0 || lo >= G || jhi < 0 || jlo >= G) return;
    for (let i = lo; i <= hi; i++) { const t = i + 0.5 - x; wx[i - lo] = Math.exp(INV * t * t); }
    for (let j = jlo; j <= jhi; j++) { const t = j + 0.5 - y; wy[j - jlo] = Math.exp(INV * t * t); }
    const i0 = Math.max(0, lo), i1 = Math.min(G - 1, hi);
    for (let j = Math.max(0, jlo), je = Math.min(G - 1, jhi); j <= je; j++) {
      const cy = wy[j - jlo], row = j * G;
      for (let i = i0; i <= i1; i++) {
        const c = cy * wx[i - lo], base = (row + i) * D;
        f[base + b0] += c * w0;
        if (w1) f[base + b1] += c * w1;
      }
    }
  }

  // the long side fills the map, the short side keeps a damped ratio, so a flat kana stays flat
  function of(strokes, m) {
    let mnx = Infinity, mxx = -Infinity, mny = Infinity, mxy = -Infinity, n = 0;
    const pts = [];
    for (const s of strokes) {
      if (!s || !s.length) continue;
      const q = [];
      for (const p of s) {
        const x = m ? m[0] * p[0] + m[1] * p[1] : p[0];
        const y = m ? m[2] * p[0] + m[3] * p[1] : p[1];
        if (x < mnx) mnx = x;
        if (x > mxx) mxx = x;
        if (y < mny) mny = y;
        if (y > mxy) mxy = y;
        q.push(x, y); n++;
      }
      pts.push(q);
    }
    if (n < 2) return null;
    const W = mxx - mnx, H = mxy - mny;
    const L = Math.max(W, H) || 1, R = Math.min(W, H) / L;
    const k = R > 1e-4 ? Math.min(CFG.STRETCH, Math.sqrt(Math.sin(PI / 2 * R)) / R) : CFG.STRETCH;
    const u = CFG.FILL * G / L;
    const sx = W >= H ? u : u * k, sy = W >= H ? u * k : u;
    const ox = G / 2 - (mnx + mxx) / 2 * sx, oy = G / 2 - (mny + mxy) / 2 * sy;

    const f = new Float64Array(DIM);
    for (const q of pts) {
      if (q.length === 2) { for (let d = 0; d < D; d++) splat(f, q[0] * sx + ox, q[1] * sy + oy, d, 0, 0.12, 0); continue; }
      for (let i = 2; i < q.length; i += 2) {
        const ax = q[i - 2] * sx + ox, ay = q[i - 1] * sy + oy;
        const dx = q[i] * sx + ox - ax, dy = q[i + 1] * sy + oy - ay;
        const len = Math.hypot(dx, dy);
        if (len < 1e-9) continue;
        let a = Math.atan2(dy, dx);
        if (a < 0) a += PI;
        if (a >= PI) a -= PI;
        const bin = a / PI * D;
        let b0 = Math.floor(bin);
        const fr = bin - b0;
        b0 %= D;
        const b1 = (b0 + 1) % D;
        const cnt = Math.max(1, Math.ceil(len / CFG.STEP)), w = len / cnt;
        for (let t = 0; t < cnt; t++) {
          const v = (t + 0.5) / cnt;
          splat(f, ax + dx * v, ay + dy * v, b0, b1, w * (1 - fr), w * fr);
        }
      }
    }
    // mean removal before the norm: without it a solid scribble correlates with every dense kana
    let tot = 0;
    for (let i = 0; i < DIM; i++) { f[i] = Math.pow(f[i], CFG.POW); tot += f[i]; }
    if (!(tot > 0)) return null;
    const mu = tot / DIM;
    let e = 0;
    for (let i = 0; i < DIM; i++) { f[i] -= mu; e += f[i] * f[i]; }
    e = Math.sqrt(e) || 1;
    for (let i = 0; i < DIM; i++) f[i] /= e;
    return f;
  }

  const cache = {};
  return {
    of,
    all: strokes => { const o = []; for (const m of FRAMES) { const f = of(strokes, m); if (f) o.push(f); } return o.length ? o : null; },
    tmpl: c => cache[c] || (cache[c] = of(smooth(T[c], CFG.SMOOTHMAX * inkSize(T[c])), null)),
  };
}

const F = featurizer(CFG.GRID, CFG.SIGMA);
const FF = featurizer(CFG.FGRID, CFG.FSIGMA);

// douglas-peucker
function simplify(pts, eps) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = pts[a], [bx, by] = pts[b];
    const dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy);
    let far = -1, fd = eps;
    for (let i = a + 1; i < b; i++) {
      const d = L < 1e-9 ? Math.hypot(pts[i][0] - ax, pts[i][1] - ay)
        : Math.abs(dy * (pts[i][0] - ax) - dx * (pts[i][1] - ay)) / L;
      if (d > fd) { fd = d; far = i; }
    }
    if (far > 0) { keep[far] = 1; stack.push([a, far], [far, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}
// total turning, simplified first so sample rate and tremor do not inflate it
function turning(strokes) {
  const eps = CFG.TURNEPS * inkSize(strokes);
  if (!(eps > 0)) return 0;
  let tot = 0;
  for (const s of strokes) {
    if (!s || s.length < 3) continue;
    const p = simplify(s, eps);
    for (let i = 2; i < p.length; i++) {
      let d = Math.atan2(p[i][1] - p[i - 1][1], p[i][0] - p[i - 1][0]) -
        Math.atan2(p[i - 1][1] - p[i - 2][1], p[i - 1][0] - p[i - 2][0]);
      while (d > PI) d -= 2 * PI;
      while (d < -PI) d += 2 * PI;
      tot += Math.abs(d);
    }
  }
  return tot;
}

const POOL = Object.keys(T);

// voiced / unvoiced pairs that must not be confused
const VOICE = {};
[['かきくけこさしすせそたちつてとはひふへほ', 'がぎぐげござじずぜぞだぢづでどばびぶべぼ'],
 ['はひふへほ', 'ぱぴぷぺぽ'], ['ばびぶべぼ', 'ぱぴぷぺぽ'],
 ['カキクケコサシスセソタチツテトハヒフヘホ', 'ガギグゲゴザジズゼゾダヂヅデドバビブベボ'],
 ['ハヒフヘホ', 'パピプペポ'], ['バビブベボ', 'パピプペポ'], ['ウ', 'ヴ']]
  .forEach(([a, b]) => [...a].forEach((c, i) => {
    (VOICE[c] = VOICE[c] || []).push(b[i]); (VOICE[b[i]] = VOICE[b[i]] || []).push(c);
  }));

// small kana are the same shape as the big one
const BIG = { 'ぁ': 'あ', 'ぃ': 'い', 'ぅ': 'う', 'ぇ': 'え', 'ぉ': 'お', 'っ': 'つ', 'ゃ': 'や', 'ゅ': 'ゆ', 'ょ': 'よ',
  'ァ': 'ア', 'ィ': 'イ', 'ゥ': 'ウ', 'ェ': 'エ', 'ォ': 'オ', 'ッ': 'ツ', 'ャ': 'ヤ', 'ュ': 'ユ', 'ョ': 'ヨ' };
const same = (a, b) => a === b || BIG[a] === b || BIG[b] === a || (BIG[a] && BIG[a] === BIG[b]);

// character metadata, built once from explicit membership lists instead of Unicode
// range tests, so dakuten, handakuten, small kana (of yoon compounds) and the
// long-vowel mark are classified exactly: script, shapeGroup (the kana whose shape
// this one shares, per BIG) and sizeClass. the mark is common to both scripts.
// anything not listed gets an explicit 'unknown', never a silent guess.
const HIRA_CHARS = 'あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもやゆよらりるれろわをん'
  + 'がぎぐげござじずぜぞだぢづでどばびぶべぼぱぴぷぺぽ'
  + 'ゔぁぃぅぇぉっゃゅょ';
const KATA_CHARS = 'アイウエオカキクケコサシスセソタチツテトナニヌネノハヒフヘホマミムメモヤユヨラリルレロワヲン'
  + 'ガギグゲゴザジズゼゾダヂヅデドバビブベボパピプペポヴ'
  + 'ァィゥェォッャュョ';
const META = {};
for (const c of HIRA_CHARS) META[c] = { script: 'hiragana', shapeGroup: BIG[c] || c, sizeClass: BIG[c] ? 'small' : 'normal' };
for (const c of KATA_CHARS) META[c] = { script: 'katakana', shapeGroup: BIG[c] || c, sizeClass: BIG[c] ? 'small' : 'normal' };
META['ー'] = { script: 'common', shapeGroup: 'ー', sizeClass: 'normal' };
const metaOf = c => META[c] || { script: 'unknown', shapeGroup: c, sizeClass: 'unknown' };

// public view of an internal ranked candidate - no feature vectors or templates leak
const publicCandidate = s => {
  const m = metaOf(s.char);
  return { char: s.char, distance: s.distance, shapeGroup: m.shapeGroup, script: m.script };
};

function dist(a, b) {
  const n = a.length;
  let s = 0;
  for (let i = 0; i < n; i++) s += a[i] * b[i];
  return s >= 1 ? 0 : 1 - s;
}
// closest pre-warp of the query for one template
function match(qs, t) {
  let best = Infinity, bf = qs[0];
  for (let i = 0; i < qs.length; i++) { const d = dist(qs[i], t); if (d < best) { best = d; bf = qs[i]; } }
  return { d: best, f: bf };
}
// weighted by where the two templates disagree, so a small local difference still shows.
// > 0 means the ink leans towards B
function lean(qa, A, qb, B) {
  const n = A.length;
  let da = 0, db = 0;
  for (let i = 0; i < n; i++) {
    const w = Math.abs(A[i] - B[i]);
    if (w < 1e-6) continue;
    const x = qa[i] - A[i], y = qb[i] - B[i];
    da += w * x * x; db += w * y * y;
  }
  return (da - db) / (da + db + 1e-12);
}
// the same test on the fine map, which resolves two dakuten ticks from one handakuten ring
function voiceLean(fs, a, b) {
  const A = FF.tmpl(a), B = FF.tmpl(b);
  return lean(match(fs, A).f, A, match(fs, B).f, B);
}

// a lookalike is only worth showing when the rival is a plausible reading of the ink
function refuse(reason, d, other) {
  const r = { ok: false, reason };
  if (d != null) r.d = d;
  if (other && other.distance <= CFG.SHOW) r.looksLike = other.char;
  return r;
}

// every point of every stroke must be a finite [x, y] pair. a stray NaN, Infinity or
// non-numeric coordinate would otherwise be coerced silently into a shape by the
// featurizer's arithmetic, so ink carrying one is invalid outright - no partial cleaning
function plausible(strokes) {
  for (const s of strokes) {
    if (!Array.isArray(s)) return false;
    for (const p of s) {
      if (!Array.isArray(p) || p.length < 2) return false;
      if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) return false;
    }
  }
  return true;
}

/**
 * Validate and preprocess one handwriting query - the shared front half of verify().
 *
 * Pipeline: input check -> drop empty strokes -> coordinate validation -> inkSize ->
 * smooth -> turning -> coarse features (F.all). The fine features (FF.all, used to
 * tell a dakuten from a handakuten) are computed lazily, on first access of
 * `features.fine`, and cached.
 *
 * Returns null when the ink is not a plausible trace: non-array input, nothing left
 * after filtering empty strokes, any illegal coordinate, or fewer than two usable
 * points. Callers should handle null the way verify handles its 'empty' case.
 *
 * options is reserved for future tuning; it has no defined keys in this stage and
 * unknown options are ignored.
 *
 * Returns:
 *   {
 *     strokes,           // smoothed ink - the geometry every later stage consumes
 *     inkSize,           // long side of the raw (pre-smooth) ink bounding box
 *     turning,           // total turning of the smoothed ink
 *     features: {
 *       coarse,          // F.all() of the smoothed ink, one map per pre-warp frame
 *       fine,            // FF.all() of the smoothed ink, lazy + cached
 *     },
 *   }
 */
function prepareInk(raw, options = {}) {
  if (!Array.isArray(raw)) return null;
  const ink = raw.filter(s => s && s.length);
  if (!plausible(ink)) return null;
  const size = inkSize(ink);
  const strokes = smooth(ink, CFG.SMOOTHMAX * size);
  const coarse = F.all(strokes);
  if (!coarse) return null;
  let fine = null;
  return {
    strokes,
    inkSize: size,
    turning: turning(strokes),
    features: { coarse, get fine() { return fine || (fine = FF.all(strokes)); } },
  };
}

// the four refusal gates of the old verify, walked over the full ranking that
// rankPrepared produced. thresholds and order untouched: ABS / TURND+TURN, then
// VOICE/voiceLean on the fine map, then lean() against every rival ranked ahead of
// the expected shape, then RATIO/SLACK. expected is located in the full ranking, so
// it is found even when it ranks far below any reported top-K
function judge(ranked, prepared, expected) {
  const mine = ranked.find(s => same(s.char, expected));
  const other = ranked.find(s => !same(s.char, expected));
  if (!mine) return refuse('shape', null, other);
  const dExp = mine.distance, exp = F.tmpl(mine.char);

  if (dExp > CFG.ABS || (dExp > CFG.TURND && prepared.turning > CFG.TURN))
    return refuse('shape', dExp, other);

  const twins = (VOICE[expected] || []).filter(c => T[c]);
  if (twins.length) {
    const fs = prepared.features.fine;
    for (const t of twins) {
      if (voiceLean(fs, mine.char, t) > CFG.TWIN) return { ok: false, reason: 'voice', d: dExp, looksLike: t };
    }
  }
  for (const s of ranked) {
    if (s.distance >= dExp) break;
    if (same(s.char, expected)) continue;
    if (lean(mine.feature, exp, s.feature, F.tmpl(s.char)) > CFG.RIVAL)
      return { ok: false, reason: 'shape', d: dExp, looksLike: s.char };
  }
  if (dExp > ranked[0].distance * CFG.RATIO + CFG.SLACK) return refuse('shape', dExp, other);
  return { ok: true, d: dExp };
}

/**
 * Check already-prepared ink against an expected kana. The decision runs over the
 * FULL rankPrepared ranking - options may carry { script } to restrict the pool,
 * but no topK is honoured here: the gates always see the complete ranking. Returns
 * the classic verify verdict: { ok, d?, reason?, looksLike? }.
 */
function verifyPrepared(prepared, expected, options = {}) {
  return judge(rankPrepared(prepared, { script: options.script }), prepared, expected);
}

/**
 * verifyKana(raw, expected, options = {}) - check one kana box against the expected
 * character and report what the ink actually looked like, without needing the old
 * verify's private scoring path.
 *
 * options: { topK = 5, script = 'all' }. topK (when given) must be a positive integer
 * and script one of 'all' | 'hiragana' | 'katakana'; anything else throws a
 * RangeError. The decision always uses the FULL ranking - expected is located in it
 * even when it ranks far below topK - topK only trims the reported candidates.
 *
 * Returns a superset of the classic verify result (ok / d / reason / looksLike work
 * exactly as before):
 *   {
 *     ok,          // the same verdict the old verify gave
 *     expected,    // the expected character, echoed back
 *     recognized,  // the top-ranked candidate, null when the ink is empty
 *     d,           // distance to the expected shape, null when there is none
 *     margin,      // gap between the first two reported candidates
 *     looksLike,   // the rival the ink resembles, null when none is shown
 *     reason,      // 'empty' | 'shape' | 'voice', null on success
 *     candidates,  // [{char, distance, shapeGroup, script}], topK entries long
 *   }
 */
function verifyKana(raw, expected, options = {}) {
  if (options.topK != null && (!Number.isInteger(options.topK) || options.topK < 1))
    throw new RangeError(`topK must be a positive integer, got ${options.topK}`);
  const prepared = prepareInk(raw);
  if (!prepared) {
    return { ok: false, expected, recognized: null, d: null, margin: null, looksLike: null, reason: 'empty', candidates: [] };
  }
  const ranked = rankPrepared(prepared, { script: options.script });
  const base = judge(ranked, prepared, expected);
  const topK = options.topK == null ? 5 : options.topK;
  const candidates = ranked.slice(0, topK).map(publicCandidate);
  return {
    ok: base.ok,
    expected,
    recognized: ranked[0].char,
    d: base.d != null ? base.d : null,
    margin: candidates.length >= 2 ? candidates[1].distance - candidates[0].distance : null,
    looksLike: base.looksLike != null ? base.looksLike : null,
    reason: base.reason != null ? base.reason : null,
    candidates,
  };
}

// classic verify, kept as a thin proxy over verifyKana so every existing caller -
// app.js included - keeps working unchanged
function verify(raw, expected) {
  return verifyKana(raw, expected);
}

// score one candidate template against prepared ink: the same coarse-map match verify
// uses, keeping the best frame's feature vector. the feature/template fields are for
// internal use - rankKana rebuilds its output without them
function scoreCandidate(prepared, char) {
  const template = F.tmpl(char);
  const m = match(prepared.features.coarse, template);
  return { char, distance: m.d, feature: m.f, template };
}

// candidate pools per script. 'all' is the recognition pool itself; hiragana and
// katakana both keep the long-vowel mark because either script may write it. pools
// are built once from the cached meta and memoised
const POOLS = {};
function getCandidatePool(script = 'all') {
  if (script === 'all') return POOL;
  let pool = POOLS[script];
  if (!pool) {
    if (script !== 'hiragana' && script !== 'katakana')
      throw new RangeError(`unknown script "${script}" (expected all, hiragana or katakana)`);
    pool = POOL.filter(c => { const s = metaOf(c).script; return s === script || s === 'common'; });
    POOLS[script] = pool;
  }
  return pool;
}

// full ranking over one pool: every candidate is scored - no early cut - ties keep
// the pool's fixed order, and only the result is sliced to topK
function rankPrepared(prepared, options = {}) {
  const pool = getCandidatePool(options.script == null ? 'all' : options.script);
  const ranked = pool
    .map((c, i) => { const s = scoreCandidate(prepared, c); s.order = i; return s; })
    .sort((a, b) => a.distance - b.distance || a.order - b.order);
  const topK = options.topK == null ? ranked.length : options.topK;
  return ranked.slice(0, topK);
}

/**
 * Recognise one handwriting query without knowing the expected answer. The ink is
 * prepared once (prepareInk), every candidate in the script pool is scored against
 * the cached templates, and the ranked list is cut to topK only at the end.
 *
 * options: { topK = 5, script = 'all' }. topK must be a positive integer and script
 * one of 'all' | 'hiragana' | 'katakana'; anything else throws a RangeError. Small
 * kana and their big counterparts stay separate candidates - each template keeps its
 * own identity, nothing is merged or deduplicated.
 *
 * Returns:
 *   { ok: true,  recognized, candidates: [{ char, distance, shapeGroup, script }],
 *     margin, reason: null }
 *   { ok: false, recognized: null, candidates: [], margin: null, reason: 'empty' }
 *
 * candidates carry the raw template distance - no probability or confidence is
 * derived from it. margin is the distance gap between the first two returned
 * candidates, null when fewer than two are returned.
 */
function rankKana(raw, { topK = 5, script = 'all' } = {}) {
  if (!Number.isInteger(topK) || topK < 1)
    throw new RangeError(`topK must be a positive integer, got ${topK}`);
  const prepared = prepareInk(raw);
  if (!prepared) return { ok: false, recognized: null, candidates: [], margin: null, reason: 'empty' };
  const ranked = rankPrepared(prepared, { topK, script });
  return {
    ok: true,
    recognized: ranked[0].char,
    candidates: ranked.map(publicCandidate),
    margin: ranked.length >= 2 ? ranked[1].distance - ranked[0].distance : null,
    reason: null,
  };
}

// Stage-3 A/B support: expose the existing internal building blocks as an
// ADDITIVE export. Nothing above this line changes - verify(), verifyKana()
// and rankKana() keep their exact signatures and return shapes. The new
// multi-feature module reuses these primitives so both algorithms share the
// same preprocessing, templates and verdict gates; only the ranking score
// differs, which makes an A/B comparison meaningful.
const internals = {
  scoreCandidate, rankPrepared, getCandidatePool,
  match, lean, voiceLean, dist, judge, metaOf,
  F, FF, CFG, BIG, same,
};

const api = { verify, verifyKana, verifyPrepared, prepareInk, rankKana, VOICE, internals };
if (typeof module !== 'undefined') module.exports = api;
else window.KanaRecog = api;

})();
