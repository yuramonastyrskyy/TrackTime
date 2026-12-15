// Translation by English source text, gettext style: the app is written in
// English and a dictionary (js/i18n/uk.js) maps each English text to its
// translation. No browser APIs (tested in Node); js/i18n.js applies it to the
// page.
//
// A dictionary entry is one of:
//   'Pause': 'Пауза'                        exact text
//   'Lap {} · best {}': 'Коло {} · найкраще {}'
//                                            a pattern: each {} matches any text,
//                                            filled in order ({1}, {2} pick one)
//   '{} laps': (n) => …                     a function of the raw {} texts,
//                                            for plurals and word order
// Texts are matched trimmed, with runs of spaces as one space, so markup
// line breaks and the spaces around a fragment don't matter. A text made of
// parts joined by " · " is translated part by part when it has no entry as a
// whole. What has no entry stays in English.

/** Ukrainian plural form: 1 коло, 2 кола, 5 кіл; 1.5 кола. */
export function plural(n, one, few, many) {
  const x = Number(String(n).replace(',', '.'));
  if (!Number.isFinite(x)) return many;
  if (!Number.isInteger(x)) return few;
  const a = Math.abs(x) % 100, b = a % 10;
  if (b === 1 && a !== 11) return one;
  if (b >= 2 && b <= 4 && (a < 12 || a > 14)) return few;
  return many;
}

const SEP = ' · ';
const norm = (s) => s.replace(/[\s\u00a0]+/g, ' ').trim();
const escRe = (s) => s.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/[{}]/g, (c) => `\\${c}`);

/** Compiles a dictionary for translate(). */
export function compile(dict) {
  const exact = new Map(), patterns = [];
  for (const [key, value] of Object.entries(dict)) {
    const k = norm(key);
    if (!k.includes('{}')) { exact.set(k, value); continue; }
    const re = new RegExp(`^${k.split('{}').map(escRe).join('(.+?)')}$`, 's');
    // The longest fixed text first, so "Lap {} of {}" wins over "Lap {}".
    patterns.push({ re, value, fixed: k.replace(/\{\}/g, '').length, sep: k.includes(SEP) });
  }
  patterns.sort((a, b) => b.fixed - a.fixed);
  return { exact, patterns, cache: new Map() };
}

function fill(value, args, tr) {
  // A function may return null: "not this one" (say, {} was not a number).
  if (typeof value === 'function') return value(...args);
  let i = 0;
  return value.replace(/\{(\d*)\}/g, (_, n) => {
    const a = args[n ? Number(n) - 1 : i++] ?? '';
    return tr(a) ?? a;
  });
}

function whole(c, text) {
  if (c.exact.has(text)) { const v = c.exact.get(text); return typeof v === 'function' ? v() : v; }
  for (const p of c.patterns) {
    const m = p.re.exec(text);
    if (!m) continue;
    // "A · B" is two texts: a pattern meant for one must not swallow both.
    if (!p.sep && m.slice(1).some((a) => a.includes(SEP))) continue;
    // Each {} is translated too ("Next: Rest · 2 min").
    const out = fill(p.value, m.slice(1), (a) => translate(c, a));
    if (out !== null && out !== undefined) return out;
  }
  return null;
}

/**
 * The translation of one text, or null when it has none (or no letters to
 * translate). Leading and trailing spaces are kept.
 */
export function translate(c, text) {
  if (!c || typeof text !== 'string' || !/[A-Za-z]/.test(text)) return null;
  if (c.cache.has(text)) return c.cache.get(text);
  const t = norm(text);
  let out = whole(c, t);
  // No entry for the whole: its parts, joined by " · ", then sentence by sentence.
  const byParts = (parts, sep) => {
    let changed = false;
    const res = parts.map((part) => { const x = whole(c, part) ?? (sep === SEP ? null : bySep(part)); if (x !== null) changed = true; return x ?? part; }).join(sep);
    return changed ? res : null;
  };
  const bySep = (s) => (s.includes(SEP) ? byParts(s.split(SEP), SEP) : null);
  if (out === null) out = bySep(t);
  if (out === null) {
    const sentences = t.split(/(?<=[.!?…])\s+(?=\S)/);
    if (sentences.length > 1) out = byParts(sentences, ' ');
  }
  if (out !== null) out = (text.match(/^[\s\u00a0]*/)[0] ? ' ' : '') + out + (text.match(/[\s\u00a0]*$/)[0] ? ' ' : '');
  if (c.cache.size > 3000) c.cache.clear();
  c.cache.set(text, out);
  return out;
}

/**
 * The language to use: a saved choice ('en' / 'uk'), else the first of the
 * preferred languages (Telegram's, then the phone's) the app has, else English.
 */
export function pickLang(saved, preferred = [], have = ['en', 'uk']) {
  if (have.includes(saved)) return saved;
  for (const p of preferred) {
    const two = String(p || '').toLowerCase().slice(0, 2);
    if (have.includes(two)) return two;
  }
  return 'en';
}
