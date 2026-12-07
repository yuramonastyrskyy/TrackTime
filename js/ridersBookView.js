// The Riders tab: the riders the app has learnt (js/riders.js RiderBook),
// with rename, "same person as…" (merge), forget one, forget all, and the
// recognition switch. DOM only.
import { store } from './recorder.js';
import { riderSeen } from './history.js';
import { picture } from './ridersView.js';

const $ = (id) => document.getElementById(id);
const h = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const els = Object.fromEntries(['rbNoApp', 'rbOn', 'rbList', 'rbForgetAll'].map((id) => [id, $(id)]));

/**
 * ctx: book() the RiderBook; saved() after a change (keep it);
 * forgetAll(); available() true in the Android app with riders;
 * on() / setOn(v) the Recognise riders setting; arm(btn, onArm, onDisarm).
 */
let ctx = null;
let open = null;   // id of the rider being edited
let seen = new Map();

export function initRidersBook(c) {
  ctx = c;
  els.rbOn.addEventListener('change', () => ctx.setOn(els.rbOn.checked));
  els.rbForgetAll.addEventListener('click', () => {
    const b = els.rbForgetAll;
    const second = ctx.arm(b, () => { b.classList.add('armed'); b.textContent = 'Tap again to forget every rider'; },
      () => { b.classList.remove('armed'); b.textContent = 'Forget all riders'; });
    if (!second) return;
    ctx.forgetAll();
    open = null;
    render();
  });
}

/** Fills the Riders page (call when it is shown). */
export async function renderRidersBook() {
  render();
  try { seen = riderSeen(await store.listTimings()); } catch { seen = new Map(); }
  render();
}

function lastText(t) {
  if (!t) return '';
  const d = new Date(t), now = new Date();
  const days = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()) - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 86400_000);
  return days === 0 ? 'today' : days === 1 ? 'yesterday' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

function render() {
  const book = ctx.book();
  els.rbNoApp.hidden = ctx.available();
  els.rbOn.checked = ctx.on();
  els.rbOn.closest('.card').hidden = !ctx.available();
  els.rbForgetAll.hidden = !book.riders.length;
  if (!book.riders.length) {
    const d = h('div', 'empty-state');
    d.append(h('b', null, 'No riders yet'), h('span', null, 'The app learns each rider in their first lap of a session and keeps them for the next one.'));
    els.rbList.replaceChildren(d);
    return;
  }
  els.rbList.replaceChildren(...book.riders.map((r) => riderRow(book, r)));
}

function riderRow(book, r) {
  const box = h('div', `card rb-row${open === r.id ? ' open' : ''}`);
  const top = h('button', 'rb-top');
  top.type = 'button';
  top.setAttribute('aria-expanded', String(open === r.id));
  if (r.thumb) top.append(picture(r.thumb, '')); else top.append(h('span', 'rb-nopic'));
  const txt = h('span', 'rb-txt');
  const sn = seen.get(r.id);
  const named = !/^Rider \d+$/.test(r.name);
  const name = h('b', null, r.name);
  txt.append(name);
  if (!named) txt.append(h('span', 'pill warn', 'needs a name'));
  txt.append(h('small', null, `${sn ? `Seen in ${sn.sessions} ${sn.sessions === 1 ? 'session' : 'sessions'} · last ${lastText(sn.last)}` : 'In no saved session'} · ${r.looks.length} ${r.looks.length === 1 ? 'look' : 'looks'} (kit + bike)`));
  top.append(txt, h('span', 'rb-edit', open === r.id ? 'Close' : 'Edit'));
  top.addEventListener('click', () => { open = open === r.id ? null : r.id; render(); });
  box.append(top);
  if (open !== r.id) return box;

  // Rename
  const ed = h('div', 'rb-ed');
  const lbl = h('label', 'rb-field');
  const inp = h('input', 'wk-input');
  inp.value = r.name; inp.maxLength = 30; inp.autocomplete = 'off';
  lbl.append(h('span', null, 'Name'), inp);
  const save = h('button', 'btn sm', 'Save name');
  save.type = 'button';
  save.addEventListener('click', () => {
    const v = inp.value.trim();
    if (!v) return;
    book.rename(r.id, v);
    ctx.saved();
    render();
  });
  ed.append(lbl, save);
  box.append(ed);

  // Same person as…
  const others = book.riders.filter((x) => x.id !== r.id);
  if (others.length) {
    const m = h('div', 'rb-ed');
    const ml = h('label', 'rb-field');
    const sel = h('select', 'wk-input');
    sel.append(new Option('Pick a rider…', ''));
    for (const o of others) sel.append(new Option(o.name, o.id));
    ml.append(h('span', null, 'Same person as'), sel);
    const mb = h('button', 'btn sm ghost', 'Merge');
    mb.type = 'button';
    mb.addEventListener('click', () => {
      if (!sel.value) return;
      // The one with a real name stays.
      const other = book.byId(sel.value);
      const keepOther = /^Rider \d+$/.test(r.name) && !/^Rider \d+$/.test(other.name);
      const [keep, drop] = keepOther ? [other.id, r.id] : [r.id, other.id];
      if (book.merge(keep, drop)) { open = keep; ctx.saved(); render(); }
    });
    m.append(ml, mb);
    box.append(m);
  }

  // Forget
  const f = h('button', 'btn sm ghost danger', `Forget ${r.name}`);
  f.type = 'button';
  f.addEventListener('click', () => {
    const second = ctx.arm(f, () => { f.classList.add('armed'); f.textContent = 'Tap again to forget'; },
      () => { f.classList.remove('armed'); f.textContent = `Forget ${r.name}`; });
    if (!second) return;
    book.forget(r.id);
    open = null;
    ctx.saved();
    render();
  });
  box.append(h('p', 'meta', 'Saved sessions keep their names; the app just stops recognising this rider.'), f);
  return box;
}
