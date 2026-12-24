// storage.js - the only code that touches localStorage, for the word list (words.js) and the
// learning records (app.js) alike. Nothing here fails silently:
//   - a read says what it found: ok, missing, damaged or blocked
//   - a stored value that is not what its key should hold stays exactly as it is until a person
//     confirms replacing it; the raw text can be handed back for export
//   - a write says whether it landed and, if not, why
//   - node tests have no localStorage: they attach an explicit in-memory storage (memory())
(function () {

// why an operation did not work. Each one gets its own advice in the page.
//   quota     out of room (QuotaExceededError): what is already stored is intact
//   blocked   the page may not use storage at all (SecurityError)
//   gone      no storage attached: a node script that never attached one
//   damaged   the key holds a value that does not parse or does not hold its shape
//   io        anything else
function why(e) {
  if (e && (e.name === 'QuotaExceededError' || e.code === 22 || e.code === 1014)) return 'quota';
  if (e && e.name === 'SecurityError') return 'blocked';
  return e ? 'io' : 'gone';
}

// an in-memory storage with the localStorage interface, for node tests. dump() is a test
// helper, not part of the interface
function memory(init = {}) {
  const m = new Map(Object.entries(init));
  return {
    getItem: k => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: k => { m.delete(k); },
    dump: () => Object.fromEntries(m),
  };
}

// the page's own localStorage: the property can be missing (node), and every access to it can
// throw when the browser forbids storage for this page
function detect() {
  try {
    if (typeof localStorage === 'undefined') return { backend: null, state: 'gone' };
    localStorage.getItem('__kanadrill__');
    return { backend: localStorage, state: 'ok' };
  } catch (e) { return { backend: null, state: why(e) }; }
}

// one storage area. backend: anything with getItem / setItem; state: 'ok' | 'gone' | 'blocked'
function open(backend, state) {
  if (state === undefined) state = backend ? 'ok' : 'gone';
  const damaged = new Map();          // key -> the raw text that did not hold, kept for export
  const area = {
    get state() { return state; },
    // read(key, check, fallback): check(value) says whether the parsed value is what the key
    // should hold. A value that does not hold is remembered: the result carries the parsed
    // value when there is one (for the caller to salvage what it can) and the raw text.
    read(key, check, fallback) {
      let raw;
      try { raw = backend ? backend.getItem(key) : null; }
      catch (e) { return { state: why(e), value: fallback, raw: null }; }
      if (raw == null) return { state: 'missing', value: fallback, raw: null };
      let value;
      try { value = JSON.parse(raw); } catch (e) { /* not JSON at all */ }
      if (value === undefined || !check(value)) {
        damaged.set(key, raw);
        return { state: 'damaged', value: value === undefined ? fallback : value, raw };
      }
      return { state: 'ok', value, raw: null };
    },
    write(key, value) {
      if (damaged.has(key)) return { ok: false, code: 'damaged' };   // never over what nobody confirmed
      if (!backend) return { ok: false, code: state };
      try {
        const text = JSON.stringify(value);
        if (text === undefined) return { ok: false, code: 'io' };
        backend.setItem(key, text);
        return { ok: true };
      } catch (e) { return { ok: false, code: why(e) }; }
    },
    // several keys, one after the other. Not atomic: each lands or fails on its own, and the
    // ones that did not land come back with their reason
    writeAll(values) {
      const failed = {};
      for (const k of Object.keys(values)) { const r = area.write(k, values[k]); if (!r.ok) failed[k] = r.code; }
      return failed;
    },
    raw: key => (damaged.has(key) ? damaged.get(key) : null),
    isDamaged: key => damaged.has(key),
    // a person has looked at the damaged value and agreed to replace it
    confirm(key) { return damaged.delete(key); },
  };
  return area;
}

const api = { memory, detect, open, why };
if (typeof module !== 'undefined') module.exports = api;
else window.KanaStorage = api;

})();
