// user word list: parse / persist / export. shared by page and node tests.
// accepts textbook word lists too: "1 中国（ちゅうごく）① [名]" or "学校 がっこう 学校"
const UserWords = (() => {
  const KEY = 'kanadrill:v1:userWords';
  const Storage = typeof module !== 'undefined' ? require('./storage.js') : window.KanaStorage;
  // hiragana / katakana blocks (incl. ー). kanji or latin letters are not kana
  const KANA_RE = /^[぀-ゟ゠-ヿ]+$/;
  const KANJI_RE = /^[\u3400-\u9fff々〆]+$/;
  const PITCH_RE = /[\u2460-\u2473\u24EA]/g;          // ①-⑳ ⓪
  const POS_RE = /[\[［〔]\s*([^\[\]［］〔〕]{1,3})\s*[\]］〕]/g;
  let words = [];
  // the shape an entry has had since the first version: k and m are strings
  const entry = w => !!w && typeof w === 'object' && typeof w.k === 'string' && typeof w.m === 'string';
  // where the list lives. In the page that is localStorage; node has none, so a node test
  // attaches one with use() - and until then no change pretends to be saved
  const found = Storage.detect();
  let store = Storage.open(found.backend, found.state);
  // entries that do not hold the shape are not loaded. The stored text they came from is kept
  // as it is (stored().damaged) and no write goes over it until a person confirms
  function load() {
    const r = store.read(KEY, v => Array.isArray(v) && v.every(entry), []);
    words = Array.isArray(r.value) ? r.value.filter(entry) : [];
  }
  // every change takes the same route: build the whole list as it would be, store it, and only
  // when that has landed let it replace the list in memory. A write that fails leaves the list
  // as it was and says why - nothing is reported as done before it is saved.
  function commit(next) {
    const r = store.write(KEY, next);
    if (r.ok) words = next;
    return r;
  }
  load();

  // drop sequence numbers, bullets and stray punctuation before a word
  function clean(raw) {
    let s = String(raw).replace(/[\u3000\u00a0\u2002\u2003]/g, ' ').trim();
    s = s.replace(/^[\s(（]*[\d０-９]+\s*[.、．,，:：)）]?\s*/, '');  // "1 " "1." "1、" "(1)" "５ "
    s = s.replace(/^[-*·•‧]\s*/, '');                            // bullets
    return s.trim();
  }
  // "中国（ちゅうごく）" -> kanji + ruby
  const PAIR = /([^\s（(,，\t]+)\s*[（(]\s*([぀-ゟ゠-ヿ]+)\s*[）)]/;

  // one entry per line. forms understood:
  //   かばん,书包            汉字（假名）① [词性]          学校 がっこう 学校
  //   kanji + tab + kana     (any of , ， TAB | ｜ 、 ; full-width space, spaces)
  // writable: optional Set of kana the handwriting recogniser knows
  function parse(text, writable) {
    const added = [], dup = [], errors = [], notes = [];
    const seen = new Set(words.map(w => w.k));
    String(text).split(/\r?\n/).forEach((raw, i) => {
      let line = clean(raw);
      if (!line || line.startsWith('#')) return;
      const n = i + 1;
      let pt = '', cat = '';
      const pitch = line.match(PITCH_RE);
      if (pitch) { pt = pitch[0]; line = line.replace(PITCH_RE, ' '); }
      line = line.replace(POS_RE, (m, body) => { if (!cat) cat = body; return ' '; });

      let km = '', k = '', m = '';
      const pair = line.match(PAIR);
      if (pair) {
        k = pair[2];
        km = pair[1] === k ? '' : pair[1];
        m = line.replace(pair[0], ' ');
      } else {
        const toks = line.split(/[\t,，|｜;；/]+|\s+/).map(s => s.trim()).filter(Boolean);
        const isKana = t => KANA_RE.test(t);
        let ki = -1, ji = -1;
        toks.forEach((t, idx) => {
          if (ki < 0 && isKana(t)) ki = idx;
          else if (ki < 0 && ji < 0 && KANJI_RE.test(t)) ji = idx;
        });
        if (ki < 0) {
          errors.push(`第 ${n} 行：「${line.trim()}」里找不到假名读音（含汉字的词请写成 汉字（假名），如 中国（ちゅうごく））`);
          return;
        }
        k = toks[ki];
        if (ji >= 0) km = toks[ji];
        m = toks.filter((_, idx) => idx !== ki && idx !== ji).join(' ');
      }

      // leftover text after the japanese part is the meaning; strip decorative bits
      m = String(m).replace(/[（(]\s*[）)]/g, ' ')
        .replace(/^[\s:：=－-]+|[\s:：=]+$/g, '')
        .replace(/\s{2,}/g, ' ')
        .trim();
      k = k.trim();
      if (!k) { errors.push(`第 ${n} 行：没读到假名`); return; }
      if ([...k].length > 20) { errors.push(`第 ${n} 行：假名过长（${[...k].length} 个）`); return; }
      if (seen.has(k)) { dup.push(k); return; }
      const bad = writable ? [...new Set([...k].filter(c => !writable.has(c)))] : [];
      if (bad.length) notes.push(`${bad.join('')}`);
      seen.add(k);
      // any hiragana present -> practise as hiragana
      const rec = { k, m, s: /[ぁ-ゟ]/.test(k) ? 'h' : 'k' };
      if (km) rec.km = km;
      if (pt) rec.pt = pt;
      if (cat) rec.cat = cat;
      if (bad.length) rec.nw = bad;
      added.push(rec);
    });
    const uniqNotes = [...new Set(notes.filter(Boolean))];
    return { added, dup, errors, notes: uniqNotes };
  }
  // round-trips through parse(): keep the textbook shape so kanji/pitch/pos survive a backup
  function line(w) {
    const jp = (w.km ? `${w.km}（${w.k}）` : w.k) + (w.pt || '') + (w.cat ? `［${w.cat}］` : '');
    return w.m ? `${jp}\t${w.m}` : jp;
  }
  return {
    parse,
    add(list) {
      const have = new Set(words.map(w => w.k));
      const fresh = list.filter(w => !have.has(w.k));     // a word is in the list once, however often it is added
      return Object.assign(commit(words.concat(fresh)), { added: fresh.length });
    },
    remove(k) { return commit(words.filter(w => w.k !== k)); },
    clear() { return commit([]); },
    exportText() { return words.map(line).join('\n'); },
    get words() { return words; },
    get size() { return words.length; },
    // node has no localStorage: say where the list should live (KanaStorage.memory(), or any
    // getItem / setItem object); the list is read back from it
    use(storage) { store = Storage.open(storage); load(); },
    // what is known about the stored list: the state of the storage, and the raw text when the
    // stored list could not be understood (kept untouched until confirmed)
    get stored() { return { state: store.state, damaged: store.raw(KEY) }; },
    // a person has looked at that text and agreed to replace it with what could be read
    confirmDamaged() { store.confirm(KEY); return commit(words); },
  };
})();
if (typeof module !== 'undefined') module.exports = UserWords;
else window.UserWords = UserWords;
