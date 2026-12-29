// The Riders tab: the riders the app has learnt (js/riders.js RiderBook), and
// the club's kits and bikes. A rider opens their profile (js/riderProfileView.js,
// drawn through js/riderEditor.js like the pages in a session's review). DOM
// only; the rules are in riders.js and riderProfile.js.
import { store } from './recorder.js';
import { riderSeen } from './history.js';
import { syncRides, refreshPictures } from './riders.js';
import { renderEditor, backOf, picture, lastText, isDefaultName, h } from './riderEditor.js';
import { renderClubList, renderAddClub } from './riderProfileView.js';
import { clubSuggestions, gearLabel } from './riderProfile.js';

const $ = (id) => document.getElementById(id);
const els = Object.fromEntries(['rbNoApp', 'rbOn', 'rbList', 'rbForgetAll', 'rbBack', 'rbTitle', 'rbTag', 'rbBar', 'rbTabs'].map((id) => [id, $(id)]));

/**
 * ctx: book() the RiderBook; saved() after a change (keep it);
 * forgetAll(); available() true in the Android app with riders;
 * on() / setOn(v) the Recognise riders setting; arm(btn, onArm, onDisarm);
 * openSession(id, rider) a ride of theirs, Back comes back to them;
 * saveSession(s) a saved session whose riders changed.
 */
let ctx = null;
// The page: null (the list of `tab`) | { page: 'rider' | 'gear' | 'merge', id, ... } | { page: 'addclub' }
let view = null;
let tab = 'riders'; // 'riders' | 'club'
const LOOKED = 'tracktime.gearSeen'; // the note about bikes and kits was read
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
  els.rbTabs.addEventListener('click', (e) => { const b = e.target.closest('[data-t]'); if (b) { tab = b.dataset.t; go(null); } });
  els.rbBack.addEventListener('click', () => go(view && backOf(view)));
}

/** Fills the Riders page (call when it is shown). */
export async function renderRidersBook() {
  render();
  try { sessions = await store.listTimings(); followMoves(); seen = riderSeen(sessions); } catch { sessions = []; seen = new Map(); }
  render();
}

/** What follows when pictures went to someone else: the saved rides they came from, then the pictures shown for riders, kits and bikes. */
function followMoves() {
  let n = 0;
  for (const s of sessions) if (syncRides(s.riders, ctx.book(), s.id)) { ctx.saveSession(s); n++; }
  if (n) seen = riderSeen(sessions);
  if (refreshPictures(ctx.book(), sessions)) ctx.saved();
}

function go(v) {
  show(v);
  render();
  els.rbList.closest('.page')?.scrollTo?.(0, 0);
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function show(v) {
  if (v?.page === 'club') tab = 'club';
  view = v && v.page !== 'gone' && v.page !== 'club' ? v : null;
}

/** Opens a rider's page (from elsewhere in the app). */
export function openRiderPage(id) { go({ page: 'rider', id }); }

function render() {
  const book = ctx.book();
  if (view && view.id && !book.byId(view.id)) view = null; // forgotten or merged away
  if (view?.page === 'gear' && !view.id && !book.gear[view.gear]) view = null;
  const inList = !view;
  els.rbBack.hidden = inList;
  const to = view && backOf(view);
  els.rbBack.lastChild.textContent = !to ? 'Riders' : to.page === 'club' ? 'Club gear' : to.page === 'gear' ? gearLabel(book, to.gear) : book.byId(to.id)?.name || 'Riders';
  els.rbTag.hidden = !inList;
  els.rbTabs.hidden = !inList || !book.riders.length;
  if (!book.riders.length) tab = 'riders';
  for (const b of els.rbTabs.children) b.setAttribute('aria-selected', String(b.dataset.t === tab));
  els.rbNoApp.hidden = !inList || ctx.available();
  els.rbOn.checked = ctx.on();
  els.rbOn.closest('.card').hidden = !inList || tab !== 'riders' || !ctx.available();
  els.rbForgetAll.hidden = !inList || tab !== 'riders' || !book.riders.length;
  els.rbBar.hidden = true;
  els.rbBar.replaceChildren();
  const env = {
    book, session: null, sessions,
    get view() { return view; },
    set view(v) { view = v; },
    go, redraw: render,
    // Drawn in place: a switch or a tick must not jump to the top.
    done: (changed, v = view) => { if (changed) { ctx.saved(); if (sessions.length) followMoves(); } const same = v === view || (v?.page === view?.page && v?.id === view?.id && v?.gear === view?.gear); if (same) { show(v); render(); } else go(v); },
    arm: ctx.arm,
    title: (t) => { els.rbTitle.textContent = t; els.rbTitle.closest('.page-head').hidden = !t; },
    openSession: ctx.openSession,
    saveSession: (s) => { ctx.saveSession(s); seen = riderSeen(sessions); },
    body: els.rbList, bar: els.rbBar,
  };
  env.title('Riders');
  if (!view && tab === 'club') renderClubList(env);
  else if (!view) renderList(book);
  else if (view.page === 'addclub') renderAddClub(env);
  else if (!renderEditor(env)) { view = null; render(); }
}

// ---------- the list ----------

function renderList(book) {
  if (!book.riders.length) {
    const d = h('div', 'empty-state');
    d.append(h('b', null, 'No riders yet'), h('span', null, 'The app learns each rider in their first lap of a session and keeps them for the next one.'));
    els.rbList.replaceChildren(d);
    return;
  }
  const means = book.gearMeans();
  const club = clubSuggestions(book, sessions, { means }).length;
  els.rbTabs.lastElementChild.classList.toggle('dot', club > 0);
  const news = [];
  if (!localStorage.getItem(LOOKED)) {
    const c = h('section', 'card rcheck'), txt = h('div', 'rtxt pf-ask'), acts = h('div', 'rcheck-acts');
    txt.append(h('h3', null, 'Bikes and kits are kept apart now'), h('p', null, 'The app sorted what it knew about each rider and named it by colour. Open each rider once and fix what is wrong.'));
    const ok = h('button', 'btn sm ghost', 'Got it');
    ok.type = 'button';
    ok.addEventListener('click', () => { localStorage.setItem(LOOKED, '1'); render(); });
    acts.append(ok);
    c.append(txt, acts);
    news.push(c);
  }
  els.rbList.replaceChildren(...news, ...book.riders.map((r) => {
    const top = h('button', 'card rb-top');
    top.type = 'button';
    top.append(r.thumb ? picture(r.thumb, '') : h('span', 'rb-nopic'));
    const txt = h('span', 'rb-txt');
    const sn = seen.get(r.id);
    txt.append(h('b', null, r.name));
    if (isDefaultName(r.name)) txt.append(h('span', 'pill warn', 'Needs a name'));
    txt.append(h('small', null, `${sn ? `Seen in ${plural(sn.sessions, 'session')} · last ${lastText(sn.last)}` : 'In no saved session'}`));
    const kits = book.gearOf(r, 'kit'), bikes = book.gearOf(r, 'bike');
    txt.append(h('small', null, [kits.length > 1 ? plural(kits.length, 'kit') : gearLabel(book, kits[0], null, means), bikes.length > 1 ? plural(bikes.length, 'bike') : gearLabel(book, bikes[0], null, means)].join(' · ')));
    if (book.mixedWheels(r.id)) txt.append(h('span', 'pill warn', 'Two riders?'));
    else if ([...kits, ...bikes].some((id) => !book.gear[id].ok)) txt.append(h('span', 'pill warn', 'To check'));
    top.append(txt, h('span', 'gt', '›'));
    top.addEventListener('click', () => go({ page: 'rider', id: r.id }));
    return top;
  }));
}
