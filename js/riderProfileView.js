// A rider's profile (Riders tab), the page of one kit or bike, and the Club
// gear list. Drawn into the rider editor's env (js/riderEditor.js: book,
// session, sessions, view, go, done, arm, title, body, bar), so a kit's page
// also opens from a session's review. DOM only: what they show comes from
// js/riderProfile.js, what they change is in js/riders.js (both Node-tested).
import { lookPictures, ridesOf, relabelSaved } from './riders.js';
import { gearLabel, rideHistory, gearUse, clubSuggestions, pairKey } from './riderProfile.js';
import { h, picture, chips, action, lastText, isDefaultName, removeSection } from './riderEditor.js';
import { t } from './i18n.js';

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const dayText = (at) => new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
const weekday = (at) => new Date(at).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
const rideName = (s) => s.workout?.def?.name || s.plan?.name || 'Free riding';

const button = (cls, label, run) => { const b = h('button', cls, label); b.type = 'button'; b.addEventListener('click', run); return b; };
const heading = (text, count = null) => { const e = h('h3', 'group-h pf-h', text); if (count != null) e.append(h('span', 'pf-n', String(count))); return e; };
const svg = (id) => {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), u = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  s.setAttribute('aria-hidden', 'true'); u.setAttribute('href', `#${id}`); s.append(u);
  return s;
};
/** The half of a rider's picture that shows the kit or the bike. */
const half = (src, type, cls = '') => { const p = picture(src, ''); p.classList.add('pf-half', type, ...(cls ? [cls] : [])); return p; };

/** A row that asks for a second tap before `run`. */
function twoTap(env, b, label, armed, run) {
  b.addEventListener('click', () => {
    if (env.arm(b, () => { b.classList.add('armed'); b.textContent = armed; }, () => { b.classList.remove('armed'); b.textContent = label; })) run();
  });
  return b;
}

// ---------- the profile ----------

/** The rider's page from the Riders tab: who they are, their bike and kits, their rides. */
export function renderProfile(env, r) {
  const { book, sessions } = env;
  const v = env.view, br = r.br;
  const means = book.gearMeans();
  const rides = rideHistory(book, r.id, sessions, means);
  env.title('');
  const out = [];

  const top = h('div', 'rtop pf-top');
  top.append(picture(br.thumb, ''));
  const col = h('div', 'rtxt');
  const save = (name) => { const n = name.trim(); env.done(n && n !== r.name ? (book.rename(r.id, n), true) : false, { ...v, naming: false }); };
  if (v.naming) {
    const inp = h('input', 'rname wide');
    inp.type = 'text'; inp.value = isDefaultName(r.name) ? '' : r.name; inp.maxLength = 30; inp.autocomplete = 'off'; inp.placeholder = 'Name';
    inp.setAttribute('aria-label', 'Name');
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); inp.blur(); } });
    inp.addEventListener('blur', () => save(inp.value), { once: true });
    col.append(inp);
    setTimeout(() => inp.focus());
  } else {
    const b = button('pf-name', null, () => { env.view = { ...v, naming: true }; env.redraw(); });
    b.setAttribute('aria-label', `Rename ${r.name}`);
    b.append(h('h1', null, r.name), svg('i-edit'));
    col.append(b);
    if (isDefaultName(r.name)) col.append(h('span', 'tag', 'Needs a name'));
  }
  if (rides.length) col.append(h('small', null, `Last seen ${lastText(rides[0].at)}`), h('small', null, `Riding here since ${dayText(rides.at(-1).at)}`));
  else col.append(h('small', null, 'In no saved session'));
  top.append(col);
  out.push(top);

  const stats = h('div', 'rv-stats pf-stats');
  for (const [n, k] of [[rides.length, 'Sessions'], [rides.reduce((a, x) => a + x.laps, 0), 'Laps'], [rides.reduce((a, x) => a + x.led, 0), 'Laps led']]) {
    const s = h('div', 'rv-stat');
    s.append(h('b', null, String(n)), h('span', null, k));
    stats.append(s);
  }
  const two = twoRiders(env, r.br);
  if (two) out.push(two);
  out.push(stats, ...gearSections(env, r, rides, means));

  if (rides.length) {
    out.push(heading('Rides', rides.length));
    if (rides.length > 1 && rides.some((x) => x.led)) out.push(ledChart(rides));
    const list = h('div', 'pf-rides');
    for (const x of v.all ? rides : rides.slice(0, 4)) {
      const b = button('pf-ride', null, () => env.openSession?.(x.session.id, r.id));
      const day = h('span', 'rtxt'), n = h('span', 'pf-num');
      day.append(h('b', null, weekday(x.at)), h('small', null, rideName(x.session)));
      n.append(h('b', null, `${x.led} led`), h('small', null, plural(x.laps, 'lap')));
      b.append(half(x.thumb, 'kit'), day, n, h('span', 'gt', '›'));
      list.append(b);
    }
    out.push(list);
    if (rides.length > 4 && !v.all) out.push(button('btn sm ghost', `All ${rides.length} rides`, () => { env.view = { ...v, all: true }; env.redraw(); }));
  }

  const acts = h('div', 'racts');
  if (book.riders.length > 1) acts.append(action('⇄', 'Same person as…', `Join ${r.name} with another rider, kits and rides`, () => env.go({ page: 'merge', id: r.id })));
  out.push(acts, removeSection(env, r));
  env.body.replaceChildren(...out);
}

/** The question when a bike's pictures show two kinds of wheel: two people in like kit taken for one, or null. */
function twoRiders(env, r) {
  const { book, sessions } = env, mixed = book.mixedWheels(r.id);
  if (!mixed) return null;
  const { bike, picks } = mixed, keys = new Set(picks.map((p) => `${p.look}:${p.sample}`));
  const on = new Set(book.looksOn(r.id, bike));
  const pics = lookPictures(book, r.id, sessions).flatMap((p, look) => (on.has(look) ? p.pics.map((x) => ({ ...x, other: keys.has(`${look}:${x.sample}`) })) : []));
  const stay = pics.find((x) => !x.other)?.thumb || null, go = pics.find((x) => x.other)?.thumb || null;
  const gave = [...new Set(picks.map((p) => p.look))].map((i) => r.looks[i]);
  const move = (to) => {
    const rides = 'rider' in to ? ridesOf(book, r.id, picks) : [];
    const id = book.movePictures(r.id, picks, to, go);
    if (id == null) return env.done(false);
    // Pictures of the other one don't stay behind.
    if (stay) {
      const wrong = new Set(pics.filter((x) => x.other).map((x) => x.thumb));
      for (const l of gave) if (wrong.has(l.thumb)) l.thumb = stay;
      if (id !== r.id && wrong.has(r.thumb)) r.thumb = stay;
    }
    for (const s of sessions) if (rides.includes(s.id) && relabelSaved(s.riders, r.id, book.byId(id))) env.saveSession?.(s);
    return env.done(true, { page: 'rider', id });
  };
  const card = h('section', 'card rcheck pf-maybe'), top = h('div', 'pf-pair'), txt = h('div', 'rtxt'), acts = h('div', 'rcheck-acts');
  top.append(picture(stay, ''), picture(go, ''), txt);
  txt.append(h('h3', null, 'Two riders here?'), h('p', null, `The bike has other wheels on ${plural(picks.length, 'picture')}`));
  acts.append(button('btn sm primary', 'Yes, two riders', () => move({ rider: null })),
    button('btn sm ghost', 'One rider, two bikes', () => move({ gear: null, type: 'bike' })),
    button('btn sm ghost', 'One bike, wheels changed', () => env.done(book.setAnyWheels(bike))));
  card.append(top, acts);
  return card;
}

/** Laps led in the last sessions, oldest first, the latest one light. */
function ledChart(rides) {
  const last = rides.slice(0, 14).reverse(), max = Math.max(...last.map((x) => x.led));
  const card = h('div', 'card pf-chart');
  const bars = h('div', 'pf-bars');
  const best = last.findIndex((x) => x.led === max);
  last.forEach((x, i) => {
    const b = h('span', i === last.length - 1 ? 'now' : null);
    if (i === best || i === last.length - 1) b.append(h('i', null, String(x.led)));
    const bar = h('em');
    bar.style.height = `${Math.max(3, Math.round(64 * x.led / max))}px`;
    b.append(bar);
    bars.append(b);
  });
  bars.setAttribute('role', 'img');
  bars.setAttribute('aria-label', `Laps led per session: ${last.map((x) => x.led).join(', ')}`);
  const ends = h('div', 'pf-ends');
  ends.append(h('small', null, dayText(last[0].at)), h('small', null, dayText(last.at(-1).at)));
  card.append(h('small', null, 'Laps led per session'), bars, ends);
  return card;
}

/** The bike and the kits of a rider, each opening its own page. */
export function gearSections(env, r, rides = null, means = env.book.gearMeans()) {
  const { book } = env;
  rides ||= rideHistory(book, r.id, env.sessions, means);
  const worn = (id, type) => {
    const on = rides.filter((x) => x[type] === id);
    return on.length ? `${plural(on.length, 'session')}, last ${lastText(on[0].at)}` : 'Not in a saved session';
  };
  const open = (id) => env.go({ page: 'gear', id: r.id, gear: id, from: env.view.page === 'rider' ? { ...env.view, naming: false } : null });
  const bikes = book.gearOf(r.br, 'bike'), kits = book.gearOf(r.br, 'kit');
  const out = [heading(bikes.length > 1 ? 'Bikes' : 'Bike', bikes.length > 1 ? bikes.length : null)];
  for (const id of bikes) out.push(gearRow(book, id, r.id, worn(id, 'bike'), () => open(id), means));
  out.push(heading('Kits', kits.length));
  const grid = h('div', 'pf-kits');
  for (const id of kits) {
    const g = book.gear[id];
    const b = button(`card pf-kit${g.ok ? '' : ' ask'}`, null, () => open(id));
    b.append(half(book.gearThumb(id, r.id), 'kit'));
    if (g.club) b.append(h('span', 'pf-club', 'Club kit'));
    const txt = h('span', 'rtxt');
    if (!g.ok) txt.append(h('i', null, 'New kit?'));
    txt.append(h('b', null, gearLabel(book, id, r.id, means)), h('small', null, worn(id, 'kit')));
    b.append(txt);
    grid.append(b);
  }
  out.push(grid);
  return out;
}

function gearRow(book, id, riderId, sub, onClick, means) {
  const g = book.gear[id];
  const b = button(`card pf-gear${g.ok ? '' : ' ask'}`, null, onClick);
  const txt = h('span', 'rtxt');
  if (!g.ok) txt.append(h('i', null, g.type === 'kit' ? 'New kit?' : 'New bike?'));
  txt.append(h('b', null, gearLabel(book, id, riderId, means)), h('small', null, sub));
  b.append(half(book.gearThumb(id, riderId), g.type), txt, h('span', 'gt', '›'));
  return b;
}

// ---------- one kit or bike ----------

/**
 * The page of kit or bike view.gear: of rider view.id, or (club gear opened
 * from its list, no id) of everyone who uses it.
 */
export function renderGear(env) {
  const { book, sessions } = env;
  const v = env.view, g = book.gear[v.gear], kit = g.type === 'kit', word = kit ? 'kit' : 'bike';
  const r = v.id ? book.byId(v.id) : null;
  const means = book.gearMeans(), label = gearLabel(book, g.id, r?.id, means);
  const use = gearUse(book, g.id, sessions, means);
  const set = (x) => { env.view = { ...v, ...x }; env.redraw(); };
  const back = v.from || (r ? { page: 'rider', id: r.id } : { page: 'club' });
  const ticked = v.ticked || new Set();
  env.title(r ? `${r.name}: ${word}` : `Club ${word}`);
  const out = [half(book.gearThumb(g.id, r?.id), g.type, 'big')];

  const inp = h('input', 'rname wide');
  inp.type = 'text'; inp.value = g.name || t(label); inp.maxLength = 30; inp.autocomplete = 'off';
  inp.setAttribute('aria-label', kit ? 'Name of this kit' : 'Name of this bike');
  inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); inp.blur(); } });
  inp.addEventListener('change', () => env.done(inp.value.trim() !== t(label) && book.nameGear(g.id, inp.value)));
  out.push(inp);
  const mine = r ? use.find((u) => u.id === r.id) : null;
  const n = r ? mine?.sessions || 0 : Math.max(0, ...use.map((u) => u.sessions));
  if (r) out.push(h('p', 'note left rb-note', n ? `${kit ? 'Worn' : 'Used'} in ${plural(n, 'session')}, last ${lastText(mine.last)}` : 'Not in a saved session'));

  // Nobody has said yet that it is theirs.
  if (!g.ok) {
    const card = h('section', 'card rcheck');
    const txt = h('div', 'rtxt pf-ask');
    txt.append(h('h3', null, kit ? `New kit for ${r?.name || ''}?` : `New bike for ${r?.name || ''}?`), h('p', null, 'Kept once you say so. Else it goes after a few sessions unseen.'));
    const acts = h('div', 'rcheck-acts');
    acts.append(button('btn sm primary', kit ? 'Yes, new kit' : 'Yes, new bike', () => env.done(book.confirmGear(g.id))));
    card.append(txt, acts);
    out.push(card);
  }

  // The club's?
  const row = h('label', 'row'), lbl = h('span', 'lbl'), sw = h('input', 'sw');
  sw.type = 'checkbox'; sw.checked = !!g.club;
  lbl.append(h('b', null, kit ? 'Club kit' : 'Club bike'), h('small', null, kit ? 'Other riders wear this one too. The app then tells them apart by bike.' : 'Other riders use this one too. The app then tells them apart by kit.'));
  sw.addEventListener('change', () => env.done(book.setClub(g.id, sw.checked), !sw.checked && !r ? { page: 'club' } : env.view));
  row.append(lbl, sw);
  const club = h('div', 'card');
  club.append(row);
  out.push(club);

  if (g.club) {
    out.push(heading(kit ? 'Who wore it' : 'Who rode it', use.length));
    const list = h('div', 'pf-rides');
    for (const u of use) {
      const b = button('pf-ride', null, () => env.go({ page: 'rider', id: u.id, ...(env.session ? {} : { from: { ...v } }) }));
      const txt = h('span', 'rtxt');
      txt.append(h('b', null, u.name), h('small', null, u.sessions ? plural(u.sessions, 'session') : 'Not in a saved session'));
      b.append(half(book.byId(u.id).thumb, 'kit'), txt, h('span', 'pf-num', u.last ? dayText(u.last) : ''), h('span', 'gt', '›'));
      list.append(b);
    }
    if (use.length) out.push(list);
    else out.push(h('p', 'note left rb-note', 'Nobody yet'));
  }

  // Pictures: of this rider they can be ticked and moved, of everybody only seen.
  const pics = (r ? [r.id] : use.map((u) => u.id)).flatMap((id) => {
    const looks = lookPictures(book, id, sessions), on = new Set(book.looksOn(id, g.id));
    return looks.flatMap((p, look) => (on.has(look) ? p.pics.map((x) => ({ ...x, look })) : []));
  }).sort((a, b) => b.at - a.at);
  out.push(heading('Pictures', pics.length));
  if (!pics.length) out.push(h('p', 'note left rb-note', 'None kept: the sessions they came from were deleted or saved before pictures were kept.'));
  else {
    if (r) out.push(h('p', 'note left rb-note', kit ? 'Tick any that show another kit or rider' : 'Tick any that show another bike or rider'));
    const grid = h('div', 'rgrid');
    for (const x of pics) {
      const key = `${x.look}:${x.sample}`, on = ticked.has(key);
      const c = h(r ? 'button' : 'div', `cell${on ? ' on' : ''}`);
      c.append(picture(x.thumb, ''));
      if (r) {
        c.type = 'button';
        c.setAttribute('aria-pressed', String(on));
        c.append(h('span', 'ck'));
        c.addEventListener('click', () => { const s = new Set(ticked); if (on) s.delete(key); else s.add(key); set({ ticked: s, pick: null }); });
      }
      c.append(h('small', null, dayText(x.at)));
      grid.append(c);
    }
    out.push(grid);
  }

  const acts = h('div', 'pf-acts');
  const picker = (text, el) => { const box = h('div', 'rider-pick'); box.append(h('p', 'pick-title', text), el); acts.append(box); };
  if (r) {
    const others = book.gearOf(book.byId(r.id), g.type).filter((x) => x !== g.id);
    if (others.length) {
      acts.append(button('btn sm ghost', kit ? 'Same as another kit…' : 'Same as another bike…', () => set({ pick: v.pick === 'same' ? null : 'same', ticked: null })));
      if (v.pick === 'same') picker(kit ? 'It is really this kit:' : 'It is really this bike:', gearChips(book, r.id, others, (to) => env.done(book.joinGear(r.id, g.id, to), { page: 'gear', id: r.id, gear: to, from: v.from }), means));
    }
    if (!g.club) {
      acts.append(button('btn sm ghost', 'Belongs to another rider…', () => set({ pick: v.pick === 'other' ? null : 'other', ticked: null })));
      if (v.pick === 'other') {
        picker('It was really…', chips(book.riders.filter((x) => x !== r), (to) => {
          const moved = book.moveLooks(r.id, book.looksOn(r.id, g.id), to);
          book.tidyGear();
          env.done(!!moved, { page: 'rider', id: book.byId(r.id) ? r.id : moved?.id || r.id });
        }, { withNew: others.length > 0 }));
      }
    }
    const main = ticked.size === 1 ? pics.find((x) => ticked.has(`${x.look}:${x.sample}`))?.thumb : book.gearThumb(g.id, r.id);
    if (main && main !== r.thumb) acts.append(button('btn sm ghost', ticked.size === 1 ? 'Use the ticked picture as main picture' : 'Use as main picture', () => env.done(book.setPicture(r.id, main))));
    if (others.length) {
      const text = kit ? 'Remove this kit' : 'Remove this bike';
      acts.append(twoTap(env, h('button', 'btn sm ghost danger-text', text), text, 'Tap again to remove', () => env.done(book.removeGear(r.id, g.id), back)));
    }
  } else {
    if (use.length) {
      acts.append(button('btn sm ghost', 'Now belongs to one rider…', () => set({ pick: v.pick === 'own' ? null : 'own' })));
      if (v.pick === 'own') picker(kit ? 'Only they wear it now:' : 'Only they ride it now:', chips(use.map((u) => book.byId(u.id)), (to) => env.done(book.giveClub(g.id, to), { page: 'gear', id: to, gear: g.id, from: { page: 'club' } })));
    } else {
      const text = kit ? 'Remove this kit' : 'Remove this bike';
      acts.append(twoTap(env, h('button', 'btn sm ghost danger-text', text), text, 'Tap again to remove', () => env.done(book.setClub(g.id, false), { page: 'club' })));
    }
  }
  if (acts.childElementCount) out.push(acts);
  env.body.replaceChildren(...out);
  if (r && ticked.size) tickBar(env, r, g, ticked, pics, means);
}

/** What the ticked pictures of a kit or bike really show. */
function tickBar(env, r, g, ticked, pics, means) {
  const { book, bar } = env;
  const v = env.view, kit = g.type === 'kit';
  const picks = [...ticked].map((s) => { const [look, sample] = s.split(':').map(Number); return { look, sample }; });
  const thumb = pics.find((x) => ticked.has(`${x.look}:${x.sample}`))?.thumb || null;
  const after = () => (book.gear[g.id] && book.looksOn(r.id, g.id).length ? { ...v, ticked: null, pick: null } : { page: 'rider', id: r.id });
  const all = picks.length >= book.byId(r.id).looks.reduce((n, l) => n + l.samples.length, 0);
  const acts = h('div', 'pick-actions');
  if (all) bar.append(h('p', 'pick-title', 'A rider keeps one picture at least'));
  else {
    bar.append(h('p', 'pick-title', `${plural(picks.length, 'picture')} ticked: ${picks.length === 1 ? 'this is' : 'they are'}…`));
    const others = book.gearOf(r, g.type).filter((x) => x !== g.id);
    const move = (to) => { const id = book.movePictures(r.id, picks, to, thumb); env.done(id != null, after()); };
    bar.append(gearChips(book, r.id, others, (to) => move({ gear: to }), means, { label: kit ? 'New kit' : 'New bike', pick: () => move({ gear: null, type: g.type }) }));
    if (v.pick === 'who') bar.append(chips(book.riders.filter((x) => x.id !== r.id), (to) => move({ rider: to }), { scroll: true, withNew: true }));
    else acts.append(button('btn sm ghost', 'Someone else…', () => { env.view = { ...v, pick: 'who' }; env.redraw(); }));
    acts.append(button('btn sm ghost danger-text', `Remove ${plural(picks.length, 'picture')}`, () => env.done(book.removePictures(r.id, picks), after())));
  }
  acts.append(button('btn sm ghost', 'Clear', () => { env.view = { ...v, ticked: null, pick: null }; env.redraw(); }));
  bar.append(acts);
  bar.hidden = false;
}

/** Kits or bikes of a rider to pick from; `fresh` { label, pick } adds a new one. */
export function gearChips(book, riderId, ids, pick, means = book.gearMeans(), fresh = null) {
  const row = h('div', 'rchips');
  for (const id of ids) {
    const b = button('rchip pf-chip', null, () => pick(id));
    b.append(half(book.gearThumb(id, riderId), book.gear[id].type), h('small', null, gearLabel(book, id, riderId, means)));
    row.append(b);
  }
  if (fresh) {
    const b = button('rchip new', null, fresh.pick);
    b.append(h('span', 'plus', '+'), h('small', null, fresh.label));
    row.append(b);
  }
  return row;
}

// ---------- club gear ----------

/** The Club gear side of the Riders tab: what may be the club's, its kits, its bikes. */
export function renderClubList(env) {
  const { book, sessions } = env;
  const means = book.gearMeans();
  const out = [h('p', 'note left rb-note', 'Kits and bikes that more than one rider uses')];
  const maybe = clubSuggestions(book, sessions, { means })[0]; // one question at a time
  if (maybe) {
    const kit = maybe.type === 'kit', known = book.gear[maybe.a].club;
    const names = [maybe.a, maybe.b].map((id) => book.byId(book.ridersOf(id)[0])?.name).filter(Boolean);
    const card = h('section', 'card rcheck pf-maybe'), top = h('div', 'pf-pair'), txt = h('div', 'rtxt');
    top.append(half(book.gearThumb(maybe.a), maybe.type), half(book.gearThumb(maybe.b), maybe.type), txt);
    const label = gearLabel(book, maybe.a, null, means);
    txt.append(h('h3', null, known ? `Is this ${label} too?` : kit ? 'Is this a club kit?' : 'Is this a club bike?'),
      h('p', null, names.length < 2 ? '' : kit ? `${names[0]} and ${names[1]} wear the same one` : `${names[0]} and ${names[1]} use the same one`));
    const acts = h('div', 'rcheck-row pf-yesno');
    acts.append(button('btn sm primary', kit ? 'Yes, club kit' : 'Yes, club bike', () => env.done(book.joinClub(maybe.a, maybe.b), known ? env.view : { page: 'gear', gear: maybe.a, from: { page: 'club' } })),
      button('btn sm ghost', 'No', () => env.done(book.keepApart(pairKey(maybe.a, maybe.b)))));
    card.append(top, acts);
    out.push(card);
  }
  for (const [type, title, none] of [['kit', 'Club kits', 'No club kits yet'], ['bike', 'Club bikes', 'No club bikes yet']]) {
    const ids = book.clubGear(type);
    out.push(heading(title, ids.length || null));
    if (!ids.length) out.push(h('p', 'note left rb-note', none));
    for (const id of ids) {
      const use = gearUse(book, id, sessions, means), last = use[0]?.last;
      const sub = `${plural(use.length, 'rider')}${last ? `, last ${type === 'kit' ? 'worn' : 'used'} ${lastText(last)}` : ''}`;
      out.push(gearRow(book, id, null, sub, () => env.go({ page: 'gear', gear: id, from: { page: 'club' } }), means));
    }
  }
  if (book.riders.length) out.push(button('btn sm ghost', "Add from a rider's bike or kit", () => env.go({ page: 'addclub' })));
  env.body.replaceChildren(...out);
}

/** Pick a rider's kit or bike to make it the club's. */
export function renderAddClub(env) {
  const { book } = env;
  const means = book.gearMeans();
  env.title('Add club gear');
  const out = [h('p', 'note left rb-note', 'Tap the kit or bike that the club shares')];
  for (const r of book.riders) {
    const ids = ['kit', 'bike'].flatMap((type) => book.gearOf(r, type)).filter((id) => !book.gear[id].club);
    if (!ids.length) continue;
    out.push(heading(r.name), gearChips(book, r.id, ids, (id) => env.done(book.setClub(id, true), { page: 'gear', gear: id, from: { page: 'club' } }), means));
  }
  env.body.replaceChildren(...out);
}
