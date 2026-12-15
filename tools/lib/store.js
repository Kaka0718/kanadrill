// Reading and writing the datasets/ directory, plus duplicate detection.
//
// Layout:
//   datasets/<set>/<writerId>.json   one file per writer, set is real|synthetic
//
// Every writer file carries an optional top-level "source" marker that must
// agree with its directory. A writerId may exist in exactly one set - the same
// person appearing in both real and synthetic would defeat the writer-disjoint
// split, so the store refuses it.
//
// Duplicate detection works on two levels, both computed over the WHOLE store
// (not just per writer): copying one writer's trace into another writer's file
// is caught just as reliably as importing the same file twice.
//   exact  - sha256 over canonicalised strokes + expected
//   structural - stroke count, per-stroke point counts and quantised arc
//     lengths; catches a trace copied with a few coordinates nudged

const fs = require('fs');
const path = require('path');
const { FORMAT_VERSION, SETS, sha256, validateWriterFile } = require('./schema.js');

const arcLen = s => {
  let L = 0;
  for (let i = 1; i < s.length; i++) L += Math.hypot(s[i][0] - s[i - 1][0], s[i][1] - s[i - 1][1]);
  return L;
};

// exact duplicate fingerprint - canonicalised so a re-serialised copy still hits
function exactFingerprint(rec) {
  const strokes = rec.strokes.map(s => s.map(p => p.map(v => typeof v === 'number' ? Number(v.toFixed(6)) : v)));
  return sha256(JSON.stringify({ expected: rec.expected, strokes }));
}

// structural duplicate fingerprint - the copy-with-a-few-tweaks case
function structuralFingerprint(rec) {
  const parts = rec.strokes.map(s => `${s.length}:${arcLen(s).toFixed(1)}`);
  return sha256(JSON.stringify({ expected: rec.expected, shape: parts.join('|') }));
}

/**
 * Load every writer file under datasets/<set>/. Returns
 *   { files: [{ set, path, writerId, source, records }],
 *     errors: [string],   // unreadable / invalid files, each a full message
 *     writers: Map writerId -> { set, records } }
 * Cross-set writerId collisions and duplicate exact/structural fingerprints
 * inside the store are reported as errors too.
 */
function loadStore(datasetsDir, { now = Date.now() } = {}) {
  const files = [], errors = [];
  const writers = new Map();
  const seenExact = new Map();   // fingerprint -> label of first owner
  const seenStruct = new Map();

  for (const set of SETS) {
    const dir = path.join(datasetsDir, set);
    let entries = [];
    try { entries = fs.readdirSync(dir).filter(f => f.endsWith('.json')); }
    catch { continue; }   // set not created yet - empty, not an error

    for (const f of entries.sort()) {
      const p = path.join(dir, f);
      let obj;
      try { obj = JSON.parse(fs.readFileSync(p, 'utf8')); }
      catch (e) { errors.push(`${path.relative(datasetsDir, p)}: invalid JSON (${e.message})`); continue; }

      const v = validateWriterFile(obj, { set, now });
      if (!v.ok) { errors.push(...v.errors.map(e => `${path.relative(datasetsDir, p)}: ${e}`)); continue; }

      if (writers.has(v.writerId)) {
        errors.push(`${path.relative(datasetsDir, p)}: writerId "${v.writerId}" already exists in set "${writers.get(v.writerId).set}" - a writer may only appear in one dataset`);
        continue;
      }
      writers.set(v.writerId, { set, records: v.records });
      const file = { set, path: p, rel: path.relative(datasetsDir, p), writerId: v.writerId, source: v.source, records: v.records };
      files.push(file);

      for (let i = 0; i < v.records.length; i++) {
        const rec = v.records[i];
        const label = `${file.rel} records[${i}] (${rec.writerId} ${rec.expected})`;
        const ex = exactFingerprint(rec);
        if (seenExact.has(ex)) errors.push(`${label}: exact duplicate of ${seenExact.get(ex)}`);
        else seenExact.set(ex, label);
        const st = structuralFingerprint(rec);
        if (seenStruct.has(st)) errors.push(`${label}: structural duplicate of ${seenStruct.get(st)} (same stroke count, point counts and arc lengths)`);
        else seenStruct.set(st, label);
      }
    }
  }
  return { files, errors, writers };
}

/**
 * Merge records into a writer file under datasets/<set>/<writerId>.json and
 * write it back, sorted by createdAt. source goes in as the top-level marker.
 * Returns the written path.
 */
function writeWriterFile(datasetsDir, set, writerId, incoming, source) {
  const dir = path.join(datasetsDir, set);
  fs.mkdirSync(dir, { recursive: true });
  const p = path.join(dir, `${writerId}.json`);

  let existing = [];
  if (fs.existsSync(p)) {
    const obj = JSON.parse(fs.readFileSync(p, 'utf8'));
    existing = Array.isArray(obj.records) ? obj.records : [];
  }
  const byKey = new Map();
  for (const rec of [...existing, ...incoming]) {
    byKey.set(JSON.stringify([rec.expected, rec.strokes]), rec);   // last wins, same as import order
  }
  const records = [...byKey.values()].sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''));

  const obj = { formatVersion: FORMAT_VERSION, writerId, source, records };
  fs.writeFileSync(p, JSON.stringify(obj, null, 2) + '\n');
  return p;
}

module.exports = { loadStore, writeWriterFile, exactFingerprint, structuralFingerprint, arcLen };
