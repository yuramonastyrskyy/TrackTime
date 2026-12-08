// The Riders tab: the riders the app has learnt (js/riders.js RiderBook).
// A list of riders; each opens the one rider editor (js/riderEditor.js, the
// same page as from a session's review): name, same person as…, looks (kit +
// bike) and their pictures, Remove. DOM only; the rules are in riders.js.
import { store } from './recorder.js';
import { riderSeen } from './history.js';
import { renderEditor, backOf, picture, lastText, isDefaultName, h } from './riderEditor.js';

const $ = (id) => document.getElementById(id);
const els = Object.fromEntries(['rbNoApp', 'rbOn', 'rbList', 'rbForgetAll', 'rbBack', 'rbTitle', 'rbTag', 'rbBar'].map((id) => [id, $(id)]));

/**
 * ctx: book() the RiderBook; saved() after a change (keep it);
 * forgetAll(); available() true in the Android app with riders;
 * on() / setOn(v) the Recognise riders setting; arm(btn, onArm, onDisarm).
 */
let ctx = null;
// The page: null (the list) | an editor page { page: 'rider' | 'look' | 'merge', id, ... }
let view = null;
let seen = new Map();
let sessions = [];

export function initRidersBook(c) {
  ctx = c;
  els.rbOn.addEventListener('change', () => ctx.setOn(els.rbOn.checked));
  els.rbForgetAll.addEventListener('click', () => {
    const b = els.rbForgetAll;
    const second = ctx.arm(b, () => { b.classList.add('armed'); b.textContent = 'Tap again to forget every rider'; },
      () => { b.classList.remove('armed'); b.textContent = 'Forget all riders'; });
    if (!second) return;
    ctx.forgetAll();
    view = null;
    render();
  });
  els.rbBack.addEventListener('click', () => go(view && backOf(view)));
}

/** Fills the Riders page (call when it is shown). */
export async function renderRidersBook() {
  render();
  try { sessions = await store.listTimings(); seen = riderSeen(sessions); } catch { sessions = []; seen = new Map(); }
  render();
}

function go(v) {
  view = v && v.page !== 'gone' ? v : null;
  render();
  els.rbList.closest('.page')?.scrollTo?.(0, 0);
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Opens a rider's page (from elsewhere in the app). */
export function openRiderPage(id) { go({ page: 'rider', id }); }

function render() {
  const book = ctx.book();
  if (view && !book.byId(view.id)) view = null; // forgotten or merged away
  const inList = !view;
  els.rbBack.hidden = inList;
  els.rbBack.lastChild.textContent = view && backOf(view) ? book.byId(view.id).name : 'Riders';
  els.rbTag.hidden = !inList;
  els.rbNoApp.hidden = !inList || ctx.available();
  els.rbOn.checked = ctx.on();
  els.rbOn.closest('.card').hidden = !inList || !ctx.available();
  els.rbForgetAll.hidden = !inList || !book.riders.length;
  els.rbBar.hidden = true;
  els.rbBar.replaceChildren();
  if (!view) return renderList(book);
  const env = {
    book, session: null, sessions,
    get view() { return view; },
    set view(v) { view = v; },
    go, redraw: render,
    done: (changed, v = view) => { if (changed) ctx.saved(); go(v); },
    arm: ctx.arm,
    title: (t) => { els.rbTitle.textContent = t; },
    body: els.rbList, bar: els.rbBar,
  };
  if (!renderEditor(env)) { view = null; render(); }
}

// ---------- the list ----------

function renderList(book) {
  els.rbTitle.textContent = 'Known riders';
  if (!book.riders.length) {
    const d = h('div', 'empty-state');
    d.append(h('b', null, 'No riders yet'), h('span', null, 'The app learns each rider in their first lap of a session and keeps them for the next one.'));
    els.rbList.replaceChildren(d);
    return;
  }
  els.rbList.replaceChildren(...book.riders.map((r) => {
    const top = h('button', 'card rb-top');
    top.type = 'button';
    top.append(r.thumb ? picture(r.thumb, '') : h('span', 'rb-nopic'));
    const txt = h('span', 'rb-txt');
    const sn = seen.get(r.id);
    txt.append(h('b', null, r.name));
    if (isDefaultName(r.name)) txt.append(h('span', 'pill warn', 'Needs a name'));
    txt.append(h('small', null, `${sn ? `Seen in ${plural(sn.sessions, 'session')} · last ${lastText(sn.last)}` : 'In no saved session'}${r.looks.length > 1 ? ` · ${r.looks.length} looks` : ''}`));
    const alike = book.similarLooks(r.id).length;
    if (alike) txt.append(h('span', 'pill warn', alike === 1 ? '2 looks alike' : `${alike} pairs alike`));
    top.append(txt, h('span', 'gt', '›'));
    top.addEventListener('click', () => go({ page: 'rider', id: r.id }));
    return top;
  }));
}
