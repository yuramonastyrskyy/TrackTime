// The Riders tab: the riders the app has learnt (js/riders.js RiderBook).
// A list of riders; each opens a profile (rename, same person as…, forget,
// and every look: kit + bike) where looks can be merged, moved to another
// rider or forgotten; a look opens its own page (its pictures, remove wrong
// ones, name it, make it the main picture). Pictures of a look come from
// the saved sessions (lookPictures). DOM only; the rules are in riders.js.
import { store } from './recorder.js';
import { riderSeen } from './history.js';
import { lookPictures, IGNORED } from './riders.js';
import { picture } from './ridersView.js';

const $ = (id) => document.getElementById(id);
const h = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const els = Object.fromEntries(['rbNoApp', 'rbOn', 'rbList', 'rbForgetAll', 'rbBack', 'rbTitle', 'rbTag', 'rbBar'].map((id) => [id, $(id)]));

/**
 * ctx: book() the RiderBook; saved() after a change (keep it);
 * forgetAll(); available() true in the Android app with riders;
 * on() / setOn(v) the Recognise riders setting; arm(btn, onArm, onDisarm).
 */
let ctx = null;
// The page: null (the list) | { id, ticked: Set(look index), moving } (a profile) | { id, look, ticked: Set(sample index), moving } (one look)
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
  els.rbBack.addEventListener('click', () => go(view && view.look != null ? { id: view.id } : null));
}

/** Fills the Riders page (call when it is shown). */
export async function renderRidersBook() {
  render();
  try { sessions = await store.listTimings(); seen = riderSeen(sessions); } catch { sessions = []; seen = new Map(); }
  render();
}

function go(v) {
  view = v && { ticked: new Set(), ...v };
  render();
  els.rbList.closest('.page')?.scrollTo?.(0, 0);
}

function changed() {
  ctx.saved();
  render();
}

function lastText(t) {
  if (!t) return '';
  const d = new Date(t), now = new Date();
  const days = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()) - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 86400_000);
  return days === 0 ? 'today' : days === 1 ? 'yesterday' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}
const dayText = (t) => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const lookTitle = (look, i) => `Look ${i + 1}${look.name ? ` · ${look.name}` : ''}`;

function render() {
  const book = ctx.book();
  if (view && !book.byId(view.id)) view = null; // forgotten or merged away
  if (view && view.look != null && !book.byId(view.id).looks[view.look]) view = { id: view.id, ticked: new Set() };
  const inList = !view;
  els.rbBack.hidden = inList;
  els.rbBack.lastChild.textContent = view && view.look != null ? book.byId(view.id).name : 'Riders';
  els.rbTag.hidden = !inList;
  els.rbNoApp.hidden = !inList || ctx.available();
  els.rbOn.checked = ctx.on();
  els.rbOn.closest('.card').hidden = !inList || !ctx.available();
  els.rbForgetAll.hidden = !inList || !book.riders.length;
  els.rbBar.hidden = true;
  els.rbBar.replaceChildren();
  if (!view) return renderList(book);
  if (view.look != null) return renderLook(book, book.byId(view.id), view.look);
  return renderProfile(book, book.byId(view.id));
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
    if (/^Rider \d+$/.test(r.name)) txt.append(h('span', 'pill warn', 'needs a name'));
    txt.append(h('small', null, sn ? `Seen in ${plural(sn.sessions, 'session')} · last ${lastText(sn.last)}` : 'In no saved session'));
    txt.append(h('span', 'pill', plural(r.looks.length, 'look')));
    const alike = book.similarLooks(r.id).length;
    if (alike) txt.append(h('span', 'pill warn', alike === 1 ? '2 looks alike' : `${alike} pairs alike`));
    top.append(txt, h('span', 'gt', '›'));
    top.addEventListener('click', () => go({ id: r.id }));
    return top;
  }));
}

// ---------- one rider ----------

/** Laps rider id led in the saved sessions (names merged since count as theirs). */
function lapsLed(book, id) {
  const al = book.aliases || {};
  const to = (x) => { let n = 0; while (al[x] && n++ < 20) x = al[x]; return x; };
  let n = 0;
  for (const s of sessions) for (const [k, l] of Object.entries(s.riders?.laps || {})) if (+k > 0 && l.leader && l.leader !== IGNORED && to(l.leader) === id) n++;
  return n;
}

function renderProfile(book, r) {
  els.rbTitle.textContent = r.name;
  const pics = lookPictures(book, r.id, sessions);
  const out = [];
  // Picture, name, counts.
  const top = h('div', 'rtop');
  top.append(picture(r.thumb, r.name));
  const col = h('div', 'rtxt');
  const inp = h('input', 'rname');
  inp.value = r.name; inp.maxLength = 30; inp.autocomplete = 'off';
  inp.setAttribute('aria-label', 'Name');
  inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); inp.blur(); } });
  inp.addEventListener('change', () => { const v = inp.value.trim(); if (v && v !== r.name) { book.rename(r.id, v); changed(); } });
  const sn = seen.get(r.id), led = lapsLed(book, r.id);
  col.append(inp, h('small', null, `${sn ? `Seen in ${plural(sn.sessions, 'session')} · last ${lastText(sn.last)}` : 'In no saved session'}${led ? ` · led ${plural(led, 'lap')}` : ''}`));
  top.append(col);
  out.push(top);

  // Same person as… / Forget.
  const acts = h('div', 'racts');
  const others = book.riders.filter((x) => x.id !== r.id);
  if (others.length) {
    acts.append(action('⇄', 'Same person as…', `Join ${r.name} with another rider, looks and all`, () => { view = { ...view, moving: view.moving === 'rider' ? null : 'rider', ticked: new Set() }; render(); }));
  }
  const f = action('⊘', `Forget ${r.name}`, 'Saved sessions keep the name; the app stops recognising this rider.', () => {
    const t = f.querySelector('b');
    const second = ctx.arm(f, () => { f.classList.add('armed'); t.textContent = 'Tap again to forget'; }, () => { f.classList.remove('armed'); t.textContent = `Forget ${r.name}`; });
    if (!second) return;
    book.forget(r.id);
    view = null;
    changed();
  });
  f.classList.add('danger');
  acts.append(f);
  out.push(acts);
  if (view.moving === 'rider') {
    const box = h('div', 'rider-pick');
    box.append(h('p', 'pick-title', `${r.name} is the same person as…`), riderChips(others, (id) => {
      // The one with a real name stays.
      const other = book.byId(id);
      const keepOther = /^Rider \d+$/.test(r.name) && !/^Rider \d+$/.test(other.name);
      const [keep, drop] = keepOther ? [other.id, r.id] : [r.id, other.id];
      if (book.merge(keep, drop)) { view = { id: keep, ticked: new Set() }; changed(); }
    }, false));
    out.push(box);
  }

  // Looks.
  const alike = book.similarLooks(r.id);
  const head = h('h3', 'group-h', `Looks (kit + bike) · ${r.looks.length}`);
  out.push(head, h('p', 'note left rb-note', 'Tap a look to see its pictures. Tick looks to merge, move or forget them.'));
  r.looks.forEach((look, i) => {
    const p = pics[i] || { pics: [], days: [], missing: look.samples.length };
    const on = view.ticked.has(i);
    const card = h('div', `card look${on ? ' on' : ''}`);
    const open = h('button', 'look-open');
    open.type = 'button';
    const lh = h('span', 'lh');
    lh.append(h('b', null, lookTitle(look, i)));
    const main = r.thumb && (look.thumb === r.thumb || p.pics.some((x) => x.thumb === r.thumb));
    if (main) lh.append(h('span', 'pill good', 'main picture'));
    open.append(lh, h('small', null, `${plural(look.samples.length, 'picture')}${p.days.length ? ` · ${p.days.map(dayText).join(', ')}` : ''}`));
    const row = h('span', 'pics');
    const thumbs = p.pics.map((x) => x.thumb);
    if (!thumbs.length && look.thumb) thumbs.push(look.thumb);
    thumbs.slice(0, 5).forEach((t) => row.append(picture(t, '')));
    if (thumbs.length > 5) row.append(h('span', 'more', `+${thumbs.length - 5}`));
    if (!thumbs.length) row.append(h('span', 'nopics', 'No pictures kept for this look'));
    open.append(row);
    open.addEventListener('click', () => go({ id: r.id, look: i }));
    const ck = h('button', 'look-ck');
    ck.type = 'button';
    ck.setAttribute('aria-pressed', String(on));
    ck.setAttribute('aria-label', `Tick ${lookTitle(look, i)}`);
    ck.addEventListener('click', () => {
      const t = new Set(view.ticked);
      if (on) t.delete(i); else t.add(i);
      view = { ...view, ticked: t, moving: view.moving === 'looks' && t.size ? 'looks' : null };
      render();
    });
    card.append(open, ck);
    // A look that repeats an earlier one: merge in one tap.
    const twin = alike.find((x) => x.b === i);
    if (twin) {
      const hint = h('div', 'look-hint');
      hint.append(h('span', null, `Looks like Look ${twin.a + 1} (${Math.round(twin.sim * 100)}%)`));
      const mb = h('button', 'btn sm', 'Merge');
      mb.type = 'button';
      mb.addEventListener('click', () => { if (book.mergeLooks(r.id, [twin.a, i])) { view = { id: r.id, ticked: new Set() }; changed(); } });
      hint.append(mb);
      card.append(hint);
    }
    out.push(card);
  });
  els.rbList.replaceChildren(...out);

  // The bar: what to do with the ticked looks.
  if (view.ticked.size) {
    const idx = [...view.ticked].sort((a, b) => a - b);
    const bar = els.rbBar;
    bar.append(h('p', 'pick-title', `${plural(idx.length, 'look')} ticked`));
    const acts2 = h('div', 'pick-actions');
    if (idx.length > 1) {
      const m = h('button', 'btn sm', 'Merge into one look');
      m.type = 'button';
      m.addEventListener('click', () => { if (book.mergeLooks(r.id, idx)) { view = { id: r.id, ticked: new Set() }; changed(); } });
      acts2.append(m);
    }
    const mv = h('button', 'btn sm ghost', 'Move to rider…');
    mv.type = 'button';
    mv.addEventListener('click', () => { view = { ...view, moving: view.moving === 'looks' ? null : 'looks' }; render(); });
    acts2.append(mv);
    const all = idx.length >= r.looks.length;
    const fg = h('button', 'btn sm ghost danger', all ? 'Forget (use Forget rider)' : 'Forget');
    fg.type = 'button';
    fg.disabled = all;
    fg.addEventListener('click', () => {
      const second = ctx.arm(fg, () => { fg.classList.add('armed'); fg.textContent = 'Tap again to forget'; }, () => { fg.classList.remove('armed'); fg.textContent = 'Forget'; });
      if (!second) return;
      if (book.forgetLooks(r.id, idx)) { view = { id: r.id, ticked: new Set() }; changed(); }
    });
    acts2.append(fg);
    const cl = h('button', 'btn sm ghost', 'Clear');
    cl.type = 'button';
    cl.addEventListener('click', () => { view = { id: r.id, ticked: new Set() }; render(); });
    acts2.append(cl);
    bar.append(acts2);
    if (view.moving === 'looks') {
      bar.append(h('p', 'pick-title', 'They are…'), riderChips(others, (id) => moveTo(book, r, idx, id), true));
    }
    bar.hidden = false;
  }
}

function moveTo(book, r, idx, toId) {
  const to = book.moveLooks(r.id, idx, toId);
  if (!to) return;
  view = book.byId(r.id) ? { id: r.id, ticked: new Set() } : { id: to.id, ticked: new Set() };
  changed();
}

// ---------- one look ----------

function renderLook(book, r, li) {
  const look = r.looks[li];
  els.rbTitle.textContent = lookTitle(look, li);
  const allPics = lookPictures(book, r.id, sessions);
  const p = allPics[li] || { pics: [], days: [], missing: look.samples.length };
  const out = [];
  const inp = h('input', 'rname wide');
  inp.value = look.name || ''; inp.maxLength = 30; inp.placeholder = 'Name this look (optional), e.g. yellow bike';
  inp.setAttribute('aria-label', 'Name of this look');
  inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); inp.blur(); } });
  inp.addEventListener('change', () => { if (book.nameLook(r.id, li, inp.value)) changed(); });
  out.push(inp);
  out.push(h('p', 'note left rb-note', p.pics.length
    ? `The pictures the app learnt this look from${p.days.length ? ` (${p.days.map(dayText).join(', ')})` : ''}. Tick any that don't belong: move them to another look or rider, or remove them.`
    : 'No pictures kept for this look: the sessions it was learnt from were deleted or saved before pictures were kept.'));
  if (p.pics.length) {
    const grid = h('div', 'rgrid');
    for (const x of p.pics) {
      const on = view.ticked.has(x.sample);
      const c = h('button', `cell${on ? ' on' : ''}${x.thumb === r.thumb ? ' ld' : ''}`);
      c.type = 'button';
      c.setAttribute('aria-pressed', String(on));
      c.append(picture(x.thumb, ''), h('span', 'ck'));
      if (x.thumb === r.thumb) c.append(h('span', 'first', 'main'));
      c.append(h('small', null, dayText(x.at)));
      c.addEventListener('click', () => {
        const t = new Set(view.ticked);
        if (on) t.delete(x.sample); else t.add(x.sample);
        view = { ...view, ticked: t };
        render();
      });
      grid.append(c);
    }
    out.push(grid);
  }
  if (p.missing && p.pics.length) out.push(h('p', 'note left rb-note', `${plural(p.missing, 'more picture')} not found in saved sessions.`));

  const acts = h('div', 'racts');
  const ticked = p.pics.filter((x) => view.ticked.has(x.sample));
  const mainPic = ticked.length === 1 ? ticked[0].thumb : look.thumb || p.pics[0]?.thumb;
  if (mainPic && mainPic !== r.thumb) {
    acts.append(action('★', ticked.length === 1 ? 'Use the ticked picture as main picture' : 'Use as main picture', `Shows for ${r.name} in the list and the review`, () => { if (book.setPicture(r.id, mainPic)) changed(); }));
  }
  const others = book.riders.filter((x) => x.id !== r.id);
  acts.append(action('→', 'Move this look to another rider', 'It was someone else all along', () => { view = { ...view, moving: view.moving ? null : 'look' }; render(); }));
  if (r.looks.length > 1) {
    const fg = action('⊘', 'Forget this look', `${r.name} keeps the other looks`, () => {
      const t = fg.querySelector('b');
      const second = ctx.arm(fg, () => { fg.classList.add('armed'); t.textContent = 'Tap again to forget this look'; }, () => { fg.classList.remove('armed'); t.textContent = 'Forget this look'; });
      if (!second) return;
      if (book.forgetLooks(r.id, [li])) { view = { id: r.id, ticked: new Set() }; changed(); }
    });
    fg.classList.add('danger');
    acts.append(fg);
  }
  out.push(acts);
  if (view.moving === 'look') {
    const box = h('div', 'rider-pick');
    box.append(h('p', 'pick-title', 'This look is…'), riderChips(others, (id) => moveTo(book, r, [li], id)));
    out.push(box);
  }
  els.rbList.replaceChildren(...out);

  if (view.ticked.size) {
    const bar = els.rbBar;
    const left = look.samples.length - view.ticked.size;
    const rm = h('button', 'btn sm danger', left > 0 ? `Remove ${plural(view.ticked.size, 'picture')}` : 'A look keeps one picture at least');
    rm.type = 'button';
    rm.disabled = left <= 0;
    rm.addEventListener('click', () => { if (book.removeSamples(r.id, li, [...view.ticked])) { view = { ...view, ticked: new Set() }; changed(); } });
    const cl = h('button', 'btn sm ghost', 'Clear');
    cl.type = 'button';
    cl.addEventListener('click', () => { view = { ...view, ticked: new Set() }; render(); });
    const mv = h('button', 'btn sm', 'Move to…');
    mv.type = 'button';
    mv.disabled = left <= 0;
    mv.addEventListener('click', () => { view = { ...view, moving: view.moving === 'pics' ? null : 'pics' }; render(); });
    const a = h('div', 'pick-actions');
    a.append(mv, rm, cl);
    bar.append(h('p', 'pick-title', `${plural(view.ticked.size, 'picture')} ticked`), a);
    if (view.moving === 'pics' && left > 0) {
      const idx = [...view.ticked];
      const thumb = p.pics.find((x) => view.ticked.has(x.sample))?.thumb || null;
      const move = (to) => {
        const res = book.moveSamples(r.id, li, idx, to, thumb);
        if (!res) return;
        view = { id: r.id, look: li, ticked: new Set() };
        changed();
      };
      // Another look of this rider, or a new one.
      const looks = h('div', 'rchips');
      r.looks.forEach((l, i) => {
        if (i === li) return;
        const b = h('button', 'rchip');
        b.type = 'button';
        b.append(picture(l.thumb || allPics[i]?.pics[0]?.thumb || null, ''), h('small', null, lookTitle(l, i)));
        b.addEventListener('click', () => move({ look: i }));
        looks.append(b);
      });
      const nl = h('button', 'rchip new');
      nl.type = 'button';
      nl.append(h('span', 'plus', '+'), h('small', null, 'New look'));
      nl.addEventListener('click', () => move(null));
      looks.append(nl);
      bar.append(h('p', 'pick-title', `Another look of ${r.name}`), looks);
      // Or someone else.
      bar.append(h('p', 'pick-title', 'Someone else'), riderChips(book.riders.filter((x) => x.id !== r.id), (id) => move({ rider: id })));
    }
    bar.hidden = false;
  }
}

// ---------- bits ----------

function action(icon, title, sub, onClick) {
  const b = h('button', 'btn ract');
  b.type = 'button';
  const t = h('span', 'rtxt');
  t.append(h('b', null, title));
  if (sub) t.append(h('small', null, sub));
  b.append(h('span', 'ic', icon), t);
  b.addEventListener('click', onClick);
  return b;
}

/** Riders to pick from, plus "New rider" (id null) when `withNew`. */
function riderChips(list, pick, withNew = true) {
  const row = h('div', 'rchips');
  for (const r of list) {
    const b = h('button', 'rchip');
    b.type = 'button';
    b.append(picture(r.thumb, r.name), h('small', null, r.name));
    b.addEventListener('click', () => pick(r.id));
    row.append(b);
  }
  if (withNew) {
    const b = h('button', 'rchip new');
    b.type = 'button';
    b.append(h('span', 'plus', '+'), h('small', null, 'New rider'));
    b.addEventListener('click', () => pick(null));
    row.append(b);
  }
  return row;
}
