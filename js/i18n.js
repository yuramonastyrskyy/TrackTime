// The app's language: English (as written) or Ukrainian. Rules and the
// dictionary: js/i18n/core.js, js/i18n/uk.js.
//
// The page is translated where it is shown: every text and label in the
// document (aria-label, placeholder, title, alt) is looked up in the
// dictionary when it appears or changes, so the app's code keeps writing
// English. New text needs only a line in js/i18n/uk.js
// (test/i18n.test.mjs lists what index.html still lacks). Text that never
// reaches the page (spoken words, canvas labels, copied text) goes through t().
// An element with translate="no" (and all inside it) is left alone.
//
// The choice is kept in localStorage 'tracktime.lang': 'en', 'uk', or none
// (follow Telegram's language, else the phone's).

import { compile, translate, pickLang } from './i18n/core.js';
import UK from './i18n/uk.js';

export const LANGS = { en: 'English', uk: 'Українська' };
const KEY = 'tracktime.lang';
const ATTRS = ['aria-label', 'placeholder', 'title', 'alt'];
const SKIP = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'svg', 'CODE']);
const DICTS = { uk: UK };
const compiled = {};

let lang = 'en';
let dict = null;
const listeners = new Set();

/** 'auto', 'en' or 'uk': what Settings shows. */
export function langSetting() {
  try { return localStorage.getItem(KEY) || 'auto'; } catch { return 'auto'; }
}
/** The language in use: 'en' or 'uk'. */
export function currentLang() { return lang; }
/** BCP 47 tag for speech: 'en-US' or 'uk-UA'. */
export function speechLang() { return lang === 'uk' ? 'uk-UA' : 'en-US'; }

function preferred() {
  const tg = globalThis.Telegram?.WebApp?.initDataUnsafe?.user?.language_code;
  return [tg, ...(globalThis.navigator?.languages || [globalThis.navigator?.language])];
}

/** For dates: the app's language, whatever the phone's is (English keeps the phone's own kind of English). */
export function dateLocale() {
  if (lang === 'uk') return 'uk-UA';
  return /^en/i.test(globalThis.navigator?.language || '') ? undefined : 'en-GB';
}

/** The English text in the language in use. */
export function t(text) {
  if (!dict) return text;
  return translate(dict, text) ?? text;
}
/** What setText-style helpers compare against: the text as it will show. */
export const shown = t;

/** Calls fn(lang) after each change of language. */
export function onLangChange(fn) { listeners.add(fn); }

// ----- the page -----
const textSrc = new WeakMap();  // Text node -> [English, shown]
const attrSrc = new WeakMap();  // Element -> { attr: [English, shown] }

function skip(el) {
  for (let e = el; e; e = e.parentElement) {
    if (SKIP.has(e.nodeName) || e.getAttribute?.('translate') === 'no') return true;
  }
  return false;
}
function doText(node) {
  const cur = node.data;
  const rec = textSrc.get(node);
  if (rec && rec[1] === cur) return; // already ours
  if (!dict) { textSrc.delete(node); return; }
  const out = translate(dict, cur);
  if (out === null || out === cur) { textSrc.delete(node); return; }
  textSrc.set(node, [cur, out]);
  node.data = out;
}
function doAttr(el, name) {
  const cur = el.getAttribute(name);
  if (cur === null) return;
  const recs = attrSrc.get(el) || {};
  if (recs[name]?.[1] === cur) return;
  const out = dict ? translate(dict, cur) : null;
  if (out === null || out === cur) { delete recs[name]; return; }
  recs[name] = [cur, out];
  attrSrc.set(el, recs);
  el.setAttribute(name, out);
}
function walk(root) {
  if (root.nodeType === 3) { if (!skip(root.parentElement)) doText(root); return; }
  if (root.nodeType !== 1 || skip(root)) return;
  const sel = ATTRS.map((a) => `[${a}]`).join(',');
  const els = [root, ...root.querySelectorAll(sel)];
  for (const el of els) if (!skip(el)) for (const a of ATTRS) if (el.hasAttribute(a)) doAttr(el, a);
  const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (skip(n.parentElement) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  for (let n = tw.nextNode(); n; n = tw.nextNode()) doText(n);
}
/** Puts the English back everywhere we translated. */
function restore(root) {
  const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = tw.nextNode(); n; n = tw.nextNode()) {
    const rec = textSrc.get(n);
    if (rec && rec[1] === n.data) n.data = rec[0];
    textSrc.delete(n);
  }
  for (const el of root.querySelectorAll(ATTRS.map((a) => `[${a}]`).join(','))) {
    const recs = attrSrc.get(el);
    if (!recs) continue;
    for (const [a, [src, out]] of Object.entries(recs)) if (el.getAttribute(a) === out) el.setAttribute(a, src);
    attrSrc.delete(el);
  }
}

let observer = null;
function observe() {
  if (observer || typeof MutationObserver !== 'function') return;
  observer = new MutationObserver((records) => {
    if (!dict) return;
    for (const r of records) {
      if (r.type === 'characterData') { if (!skip(r.target.parentElement)) doText(r.target); }
      else if (r.type === 'attributes') { if (!skip(r.target)) doAttr(r.target, r.attributeName); }
      else for (const n of r.addedNodes) walk(n);
    }
  });
  observer.observe(document.documentElement, {
    subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS,
  });
}

function apply(next) {
  const changed = next !== lang;
  lang = next;
  dict = DICTS[lang] ? (compiled[lang] ??= compile(DICTS[lang])) : null;
  if (typeof document === 'undefined') return;
  document.documentElement.lang = lang;
  if (dict) walk(document.body); else restore(document.body);
  observe();
  document.documentElement.classList.remove('i18n-wait');
  if (changed) for (const fn of listeners) { try { fn(lang); } catch { /* ignored */ } }
}

/** Saves the choice ('auto', 'en' or 'uk') and switches the page at once. */
export function setLangSetting(value) {
  try {
    if (value === 'auto') localStorage.removeItem(KEY); else localStorage.setItem(KEY, value);
  } catch { /* private mode */ }
  apply(pickLang(value, preferred()));
}

/** Starts translating the page; call once, as early as possible. */
export function initI18n() {
  apply(pickLang(langSetting(), preferred()));
  // Telegram's script loads on its own; its language may come after ours.
  if (typeof window !== 'undefined') {
    window.addEventListener('load', () => { if (langSetting() === 'auto') apply(pickLang('auto', preferred())); });
  }
}
