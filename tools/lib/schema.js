// Dataset schema for handwritten kana records - the shared validation layer for
// the round-2 data tooling (import, evaluation). Every record MUST carry the six
// mandatory fields: anonymous writerId, expected, script, strokes, device,
// createdAt. Nothing here touches recog.js; it only decides what may enter
// datasets/ and what gets refused.
//
// Privacy rules baked into the schema:
//   - writerId must match w-<hex>, so a name, account or e-mail can never pass
//   - no field requires or encourages personal information; device payloads are
//     limited to hardware/browser traits on an explicit whitelist

const crypto = require('crypto');
const STROKES = require('../../strokes.js');

const FORMAT_VERSION = 1;
const SETS = ['real', 'synthetic'];

// character classes, kept in sync with the membership lists in recog.js
// (HIRA_CHARS / KATA_CHARS there). expected must be a template character and
// must belong to the record's script, so 'all' is not a valid record script.
const HIRA_CHARS = 'あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもやゆよらりるれろわをん'
  + 'がぎぐげござじずぜぞだぢづでどばびぶべぼぱぴぷぺぽ'
  + 'ゔぁぃぅぇぉっゃゅょ';
const KATA_CHARS = 'アイウエオカキクケコサシスセソタチツテトナニヌネノハヒフヘホマミムメモヤユヨラリルレロワヲン'
  + 'ガギグゲゴザジズゼゾダヂヅデドバビブベボパピプペポヴ'
  + 'ァィゥェォッャュョ';
// the long-vowel mark is common to both scripts, same as recog.js classifies it
const COMMON_CHARS = 'ー';

const HIRA = new Set([...HIRA_CHARS]);
const KATA = new Set([...KATA_CHARS]);
const COMMON = new Set([...COMMON_CHARS]);

// device whitelist for the string form; a free-form object is allowed as long
// as its .type is one of these. anything hardware/browser-shaped but non-PII
// may ride along in the object form (os, browser, screenSize, ...)
const DEVICES = ['finger', 'stylus', 'mouse', 'touchpad', 'trackpad', 'other'];

// anonymous by construction: w- + 8..64 lowercase hex. a real name, account,
// e-mail or serial number can never match, which is the point.
const WRITER_ID_RE = /^w-[0-9a-f]{8,64}$/;

// ISO 8601 timestamps only (date, or date+time with zone)
const ISO_RE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

// coordinates are accepted in any local frame (recog.js rescales by bounding
// box), but they must be finite numbers of sane magnitude
const COORD_LIMIT = 1e5;
// no timestamp from before datasets existed, none from the future (24h slack
// for clock skew between devices)
const MIN_YEAR = 2020;
const FUTURE_SLACK_MS = 24 * 3600 * 1000;

// "same shape" rule, mirroring recog.js and the existing tests: a small kana is
// written with its big counterpart's shape, so the two are not different kana
const BIG = { 'ぁ': 'あ', 'ぃ': 'い', 'ぅ': 'う', 'ぇ': 'え', 'ぉ': 'お', 'っ': 'つ', 'ゃ': 'や', 'ゅ': 'ゆ', 'ょ': 'よ',
  'ァ': 'ア', 'ィ': 'イ', 'ゥ': 'ウ', 'ェ': 'エ', 'ォ': 'オ', 'ッ': 'ツ', 'ャ': 'ヤ', 'ュ': 'ユ', 'ョ': 'ヨ' };
const sameShape = (a, b) => Boolean(a === b || BIG[a] === b || BIG[b] === a || (BIG[a] && BIG[a] === BIG[b]));

const scriptOf = ch => HIRA.has(ch) ? 'hiragana' : KATA.has(ch) ? 'katakana' : COMMON.has(ch) ? 'common' : 'unknown';

const sha256 = s => crypto.createHash('sha256').update(s).digest('hex');

// generate an anonymous writer id, e.g. w-3f9a2c1d7b
const newWriterId = () => 'w-' + crypto.randomBytes(4).toString('hex');

const isPlainObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * Validate one stroke-trace array. Returns a list of problems (empty = valid).
 * Rules: >=1 stroke, each stroke an array, each point [x, y] or [x, y, t] with
 * finite numbers, |coord| <= COORD_LIMIT, and >=2 points overall (fewer can
 * never be featurised by prepareInk).
 */
function checkStrokes(strokes) {
  const errs = [];
  if (!Array.isArray(strokes)) return ['strokes must be an array of strokes'];
  if (!strokes.length) return ['strokes must contain at least one stroke'];
  let total = 0;
  strokes.forEach((s, si) => {
    if (!Array.isArray(s)) { errs.push(`strokes[${si}] must be an array of points`); return; }
    s.forEach((p, pi) => {
      if (!Array.isArray(p)) { errs.push(`strokes[${si}][${pi}] must be an [x, y] point`); return; }
      if (p.length !== 2 && p.length !== 3) { errs.push(`strokes[${si}][${pi}] must have 2 (x, y) or 3 (x, y, t) numbers, got ${p.length}`); return; }
      for (let k = 0; k < p.length; k++) {
        if (typeof p[k] !== 'number' || !Number.isFinite(p[k])) { errs.push(`strokes[${si}][${pi}][${k}] must be a finite number`); return; }
        if (k < 2 && Math.abs(p[k]) > COORD_LIMIT) { errs.push(`strokes[${si}][${pi}][${k}] is out of range (|value| > ${COORD_LIMIT})`); return; }
      }
      total++;
    });
  });
  if (total < 2) errs.push('strokes must carry at least 2 points in total');
  return errs;
}

/**
 * Validate one record. `index` is only used for error messages, `now` lets
 * tests pin the future-timestamp check. Returns { ok, errors, record } where
 * record echoes the input on success.
 */
function validateRecord(rec, { index = 0, now = Date.now() } = {}) {
  const errs = [];
  const at = `records[${index}]`;
  if (!isPlainObject(rec)) return { ok: false, errors: [`${at}: must be a JSON object`], record: null };

  // writerId - the anonymity contract
  if (typeof rec.writerId !== 'string') errs.push(`${at}: writerId is required and must be a string`);
  else if (!WRITER_ID_RE.test(rec.writerId))
    errs.push(`${at}: writerId "${rec.writerId}" must be anonymous and match w-<hex>, e.g. w-3f9a2c1d (no names, accounts or e-mails)`);

  // expected - exactly one template character
  if (typeof rec.expected !== 'string') errs.push(`${at}: expected is required and must be a string`);
  else if ([...rec.expected].length !== 1) errs.push(`${at}: expected must be exactly one kana, got "${rec.expected}"`);
  else if (!STROKES[rec.expected]) errs.push(`${at}: expected "${rec.expected}" is not in the template pool (strokes.js)`);

  // script - hiragana or katakana, matching the expected character
  if (rec.script !== 'hiragana' && rec.script !== 'katakana')
    errs.push(`${at}: script must be "hiragana" or "katakana" (got ${JSON.stringify(rec.script)})`);
  else if (typeof rec.expected === 'string' && [...rec.expected].length === 1 && STROKES[rec.expected]) {
    const cls = scriptOf(rec.expected);
    if (cls !== 'common' && cls !== rec.script)
      errs.push(`${at}: expected "${rec.expected}" is ${cls}, but script says ${rec.script}`);
  }

  // strokes
  if (rec.strokes === undefined) errs.push(`${at}: strokes is required`);
  else errs.push(...checkStrokes(rec.strokes).map(e => `${at}: ${e}`));

  // device - whitelist string or a plain object with a whitelisted .type
  if (typeof rec.device === 'string') {
    if (!DEVICES.includes(rec.device)) errs.push(`${at}: device "${rec.device}" must be one of: ${DEVICES.join(', ')}`);
  } else if (isPlainObject(rec.device)) {
    if (typeof rec.device.type !== 'string' || !DEVICES.includes(rec.device.type))
      errs.push(`${at}: device.type "${rec.device.type}" must be one of: ${DEVICES.join(', ')}`);
  } else {
    errs.push(`${at}: device is required - a string (${DEVICES.join(', ')}) or an object with a .type from that list`);
  }

  // createdAt - ISO 8601, not before MIN_YEAR, not in the future
  if (typeof rec.createdAt !== 'string') errs.push(`${at}: createdAt is required and must be an ISO 8601 string`);
  else if (!ISO_RE.test(rec.createdAt)) errs.push(`${at}: createdAt "${rec.createdAt}" is not ISO 8601 (e.g. 2026-12-14T21:00:00Z)`);
  else {
    const t = Date.parse(rec.createdAt);
    if (Number.isNaN(t)) errs.push(`${at}: createdAt "${rec.createdAt}" cannot be parsed as a date`);
    else if (t < Date.UTC(MIN_YEAR, 0, 1)) errs.push(`${at}: createdAt is before ${MIN_YEAR}`);
    else if (t > now + FUTURE_SLACK_MS) errs.push(`${at}: createdAt is in the future`);
  }

  // recordId is optional, but if present it must be a non-empty string
  if (rec.recordId !== undefined && (typeof rec.recordId !== 'string' || !rec.recordId.length))
    errs.push(`${at}: recordId, when present, must be a non-empty string`);

  return { ok: errs.length === 0, errors: errs, record: errs.length === 0 ? rec : null };
}

/**
 * Validate a whole writer file ({ formatVersion, writerId, records: [...] }).
 * All records must belong to the file's writerId. `set` optionally checks the
 * optional top-level source marker against the directory the file lives in.
 */
function validateWriterFile(obj, { set = null, now = Date.now() } = {}) {
  const errs = [];
  if (!isPlainObject(obj)) return { ok: false, errors: ['writer file must be a JSON object'], records: [] };

  if (obj.formatVersion !== FORMAT_VERSION)
    errs.push(`formatVersion must be ${FORMAT_VERSION}, got ${JSON.stringify(obj.formatVersion)}`);
  if (!Array.isArray(obj.records)) errs.push('records must be an array');

  if (obj.source !== undefined && obj.source !== set) {
    // the marker is optional; when present it must agree with the directory,
    // so synthetic data can never quietly masquerade as real data
    errs.push(`source marker "${obj.source}" does not match the dataset directory "${set}"`);
  }

  let records = [];
  if (Array.isArray(obj.records)) {
    obj.records.forEach((rec, i) => {
      const r = validateRecord(rec, { index: i, now });
      errs.push(...r.errors);
      if (r.ok) {
        if (rec.writerId !== obj.writerId)
          errs.push(`records[${i}]: writerId "${rec.writerId}" does not match the file's writerId "${obj.writerId}"`);
        else records.push(rec);
      }
    });
  }

  return { ok: errs.length === 0, errors: errs, records, writerId: obj.writerId, source: obj.source };
}

module.exports = {
  FORMAT_VERSION, SETS, DEVICES, WRITER_ID_RE,
  HIRA, KATA, COMMON, BIG,
  sameShape, scriptOf, sha256, newWriterId,
  validateRecord, validateWriterFile, checkStrokes,
};
