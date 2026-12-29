// A rider's pages, for a session's review and for the Riders tab. From a
// session: name, what to check, "Same person as…", this session's pictures,
// their bike and kits and, at the bottom, Remove (Not a rider in this session,
// or Forget). From the Riders tab the rider page is their profile, which is in
// js/riderProfileView.js with the page of one kit or bike. "Same person as…"
// (who this rider really is) is here for both. Hosts: js/ridersView.js (the
// review sheet) and js/ridersBookView.js (the Riders tab). DOM only; every
// rule is in js/riders.js (Node-tested).
import {
  IGNORED, renameSaved, reassignSaved, confirmSaved, moveSaved, ignoreRiderSaved, leaderIndex, unsureLeaders,
  likelyRiders, checksOf, sameGearSaved,
} from './riders.js';
import { renderProfile, renderGear, gearSections, gearChips } from './riderProfileView.js';
import { riderSeen } from './history.js';
import { dateLocale } from './i18n.js';

export const h = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const isDefaultName = (name) => /^Rider \d+$/.test(name || '');

export function lastText(t) {
  if (!t) return '';
  const d = new Date(t), now = new Date();
  const days = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()) - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 86400_000);
  return days === 0 ? 'today' : days === 1 ? 'yesterday' : d.toLocaleDateString(dateLocale(), { day: 'numeric', month: 'short' });
}

export function picture(src, alt) {
  if (!src) {
    const d = document.createElement('div');
    d.className = 'noimg';
    d.setAttribute('aria-hidden', 'true');
    return d;
  }
  const img = document.createElement('img');
  img.src = src; img.alt = alt || '';
  return img;
}

export function action(icon, title, sub, onClick) {
  const b = h('button', 'btn ract');
  b.type = 'button';
  const t = h('span', 'rtxt');
  t.append(h('b', null, title));
  if (sub) t.append(h('small', null, sub));
  b.append(h('span', 'ic', icon), t);
  b.addEventListener('click', onClick);
  return b;
}

/** Riders to pick from as picture chips; "New rider" (id null) last when `withNew`. */
export function chips(list, pick, { scroll = false, withNew = false, newLabel = 'New rider' } = {}) {
  const row = h('div', `rchips${scroll ? ' scroll' : ''}`);
  for (const r of list) {
    const b = h('button', 'rchip');
    b.type = 'button';
    b.dataset.name = r.name.toLowerCase();
    b.append(picture(r.thumb, r.name), h('small', null, r.name));
    b.addEventListener('click', () => pick(r.id));
    row.append(b);
  }
  if (withNew) {
    const b = h('button', 'rchip new');
    b.type = 'button';
    b.append(h('span', 'plus', '+'), h('small', null, newLabel));
    b.addEventListener('click', () => pick(null));
    row.append(b);
  }
  return row;
}

/** The picture of the crossing that led lap `key`. */
export function leaderThumb(R, key) {
  const i = leaderIndex(R, key);
  return i >= 0 ? R.laps[key].order[i].thumb || null : null;
}

/**
 * One session's riders as the pages need them: riders by id, laps led and
 * laps seen in, today's picture of each, the riders that matter (led a lap
 * or are kept) and the rest (seen in passing), and what is left to check.
 */
export function sessionRiders(session, book) {
  const R = session.riders, keys = [0, ...session.laps.map((l) => l.lap)];
  const byId = new Map(R.riders.map((r) => [r.id, r]));
  const led = new Map(), seen = new Map(), today = new Map();
  for (const k of keys) {
    const x = R.laps[k];
    if (!x) continue;
    if (k > 0 && x.leader) led.set(x.leader, (led.get(x.leader) || 0) + 1);
    const li = leaderIndex(R, k);
    const inLap = new Set();
    x.order.forEach((o, i) => {
      if (o.id === IGNORED) return;
      inLap.add(o.id);
      // Today's picture of each rider (their kept picture may show another kit): one where they led, if any.
      if (o.thumb && (!today.has(o.id) || (i === li && !today.get(o.id).lead))) today.set(o.id, { src: o.thumb, lead: i === li });
    });
    for (const id of inLap) seen.set(id, (seen.get(id) || 0) + 1);
  }
  const order = [...R.riders].sort((a, b) => (led.get(b.id) || 0) - (led.get(a.id) || 0) || (seen.get(b.id) || 0) - (seen.get(a.id) || 0));
  const main = order.filter((r) => led.has(r.id) || book.byId(r.id));
  const rest = order.filter((r) => !main.includes(r));
  const pic = (id) => today.get(id)?.src || byId.get(id)?.thumb || book.byId(id)?.thumb || null;
  const lapsToCheck = keys.filter((k) => R.laps[k]?.leader && !R.laps[k].sure);
  const checks = checksOf(R, book); // new kits and bikes, guessed names, riders in club gear only
  const asks = new Map(checks.map((c) => [c.id, c.ask]));
  const unnamed = main.filter((r) => !asks.has(r.id) && isDefaultName(r.name));
  const unsure = unsureLeaders(R, keys) + checks.length;
  return { R, keys, byId, led, seen, main, rest, pic, lapsToCheck, checks, asks, unnamed, unsure };
}

const ASK_TAGS = { kit: 'New kit?', bike: 'New bike?', name: 'Check name', who: 'Who is this?' };

/** One row of a session's rider list: picture, name, laps led. */
export function riderRow(r, d, onClick) {
  const n = d.led.get(r.id) || 0, m = d.seen.get(r.id) || 0;
  const b = h('button', `rrow${d.asks.has(r.id) ? ' guess' : ''}`);
  b.type = 'button';
  b.append(picture(d.pic(r.id), r.name));
  const t = h('span', 'rtxt');
  const name = h('b', null, r.name);
  if (d.asks.has(r.id)) name.append(h('span', 'tag', ASK_TAGS[d.asks.get(r.id).kind]));
  else if (isDefaultName(r.name) && d.main.includes(r)) name.append(h('span', 'tag', 'Needs a name'));
  t.append(name, h('small', null, n ? `Led ${plural(n, 'lap')} · in ${plural(m, 'lap')}` : `In ${plural(m, 'lap')}`));
  b.append(t, h('span', 'gt', '›'));
  b.setAttribute('aria-label', `${r.name}, led ${n}, in ${m} laps. Open.`);
  b.addEventListener('click', onClick);
  return b;
}

/**
 * The rider list of a session: riders that matter, then a fold with the
 * ones seen in passing. open(id) opens a rider; state { showAll } is kept
 * by the host and redraw() draws again. withChecks false leaves out the
 * riders there is a question about (the sheet asks above the list).
 */
export function riderList(d, open, state, redraw, { withChecks = true } = {}) {
  const keep = (r) => withChecks || !d.asks.has(r.id);
  const main = d.main.filter(keep), rest = d.rest.filter(keep);
  const out = main.map((r) => riderRow(r, d, () => open(r.id)));
  if (rest.length) {
    if (state.showAll) out.push(h('h3', 'group-h', 'Seen in passing'), ...rest.map((r) => riderRow(r, d, () => open(r.id))));
    const more = h('button', 'btn sm ghost', state.showAll ? 'Hide riders seen in passing'
      : `${plural(rest.length, 'more rider', 'more riders')} seen in passing`);
    more.type = 'button';
    more.addEventListener('click', () => { state.showAll = !state.showAll; redraw(); });
    out.push(more);
  }
  return out;
}

/**
 * One question of the review, as a card: is this a new kit (or bike) of
 * theirs, is it them at all, or who is it (club gear only). Answers go
 * through env.done, which draws `back` again; "someone else" opens the
 * "same person as…" page.
 */
export function checkCard(env, d, { id, ask }, back = env.view) {
  const { book, session } = env;
  const R = session.riders, r = d.byId.get(id), kept = book.byId(id);
  const card = h('section', 'card rcheck');
  const top = h('div', 'rcheck-top');
  const pic = d.pic(id);
  const txt = h('div', 'rtxt');
  top.append(picture(pic, ''), txt);
  card.append(top);
  const acts = h('div', 'rcheck-acts');
  const btn = (cls, label, run) => { const b = h('button', `btn sm ${cls}`, label); b.type = 'button'; b.addEventListener('click', run); return b; };
  const other = (label) => btn('ghost', label, () => env.go({ page: 'merge', id, from: back }));
  const yes = (label) => btn('primary', label, () => env.done(confirmSaved(R, id, book), back));

  if (ask.kind === 'who') {
    const kit = book.gear[ask.kit]?.name || 'Club kit', bike = book.gear[ask.bike]?.name || 'a club bike';
    txt.append(h('h3', null, 'Who is this?'), h('p', null, `${kit} on ${bike}, in ${plural(d.seen.get(id) || 0, 'lap')}`));
    const who = (to) => { const now = reassignSaved(R, book, id, to, session.id ?? null); env.done(!!now, back); };
    const row = chips(ask.maybe.slice(0, 3).map((x) => book.byId(x)), who);
    if (ask.maybe.length) acts.append(h('p', 'note left', 'They used this bike before:'));
    const more = h('button', 'rchip new');
    more.type = 'button';
    more.append(h('span', 'plus', '+'), h('small', null, 'Other…'));
    more.addEventListener('click', () => env.go({ page: 'merge', id, from: back }));
    row.append(more);
    acts.append(row);
  } else {
    if (ask.kind === 'name') {
      txt.append(h('h3', null, `Is this ${r.name}?`), h('p', null, "They look alike, but the app isn't sure."));
      acts.append(yes(`Yes, ${r.name}`));
    } else {
      const kit = ask.kind === 'kit';
      txt.append(h('h3', null, kit ? `New kit for ${r.name}?` : `New bike for ${r.name}?`),
        h('p', null, kit ? `The bike is ${r.name}'s, the kit is new.` : `The kit is ${r.name}'s, the bike is new.`));
      acts.append(yes(kit ? 'Yes, new kit' : 'Yes, new bike'));
    }
    // How they looked before, to compare with.
    const old = kept && (kept.looks.find((l) => l.thumb && l.kit !== ask.gear && l.bike !== ask.gear)?.thumb || kept.thumb);
    if (old && old !== pic) {
      const was = h('div', 'rcheck-was');
      was.append(picture(old, ''), h('small', null, 'Before'));
      txt.append(was);
    }
    const row = h('div', 'rcheck-row');
    const mine = ask.gear ? book.gearOf(kept, ask.kind).filter((g) => g !== ask.gear) : [];
    if (mine.length) {
      const on = env.view.same === id;
      const b = btn('ghost', ask.kind === 'kit' ? 'Same as a kit…' : 'Same as a bike…', () => { env.view = { ...env.view, same: on ? null : id }; env.redraw(); });
      b.setAttribute('aria-expanded', String(on));
      row.append(b);
    }
    row.append(other(ask.kind === 'name' ? 'Someone else' : `Not ${r.name}`));
    acts.append(row);
    if (mine.length && env.view.same === id) acts.append(gearChips(book, id, mine, (to) => env.done(sameGearSaved(R, book, id, to), { ...back, same: null })));
  }
  card.append(acts);
  return card;
}

/**
 * Draws the editor page env.view into env.body / env.bar.
 * env: { book, session (or null from the Riders tab), sessions (saved, for
 * pictures and rides), view ({ page: 'rider' | 'gear' | 'merge', id, ... }),
 * go(view), redraw(), done(changed, view) (save, then draw view),
 * arm(btn, onArm, onDisarm), title(text, sub), openSession(id, rider) (Riders
 * tab), body, bar }.
 * Returns false when the rider is gone (the host shows its list).
 */
export function renderEditor(env) {
  const { book, session } = env;
  // A kit or bike that is gone (joined to another, removed): back to its rider.
  if (env.view.page === 'gear' && !book.gear[env.view.gear]) env.view = { page: 'rider', id: env.view.id };
  if (env.view.page === 'gear' && !env.view.id) { startPage(env); renderGear(env); return true; }
  const { view } = env;
  const d = session?.riders ? sessionRiders(session, book) : null;
  const sr = d?.byId.get(view.id) || null;
  const br = book.byId(view.id);
  if (!sr && !br) return false;
  if (view.page === 'gear' && !br) env.view = { page: 'rider', id: view.id };
  startPage(env);
  const r = { id: view.id, name: sr?.name || br.name, sr, br };
  if (env.view.page === 'merge') renderMerge(env, d, r);
  else if (env.view.page === 'gear') renderGear(env);
  else if (!d) renderProfile(env, r);
  else renderRider(env, d, r);
  return true;
}

function startPage(env) {
  env.bar.hidden = true;
  env.bar.replaceChildren();
}

// ---------- page: the rider in a session ----------

function renderRider(env, d, r) {
  const { book, session, sessions } = env;
  const v = env.view;
  v.ticked ||= new Set();  // this session's pictures, 'key:i'
  const R = session.riders;
  env.title(r.name);
  const out = [];

  // Picture, name, counts.
  const top = h('div', 'rtop');
  top.append(picture(d.pic(r.id), r.name));
  const col = h('div', 'rtxt');
  const inp = h('input', 'rname');
  inp.type = 'text'; inp.value = r.name; inp.maxLength = 30; inp.autocomplete = 'off';
  inp.setAttribute('aria-label', 'Name');
  if (isDefaultName(r.name)) inp.placeholder = 'Name';
  inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); inp.blur(); } });
  inp.addEventListener('change', () => {
    const name = inp.value.trim();
    if (!name || name === r.name) return;
    env.done(renameSaved(R, book, r.id, name) || !!r.br);
  });
  const lines = [];
  if (r.sr) {
    const n = d.led.get(r.id) || 0, m = d.seen.get(r.id) || 0;
    lines.push(`This session: ${n ? `led ${plural(n, 'lap')}, ` : ''}in ${plural(m, 'lap')}`);
  }
  if (r.br) {
    const sn = riderSeen(sessions).get(r.id);
    lines.push(sn ? `Seen in ${plural(sn.sessions, 'session')} · last ${lastText(sn.last)}` : 'In no saved session');
  } else lines.push('Seen only in this session');
  col.append(inp, ...lines.map((x) => h('small', null, x)));
  top.append(col);
  out.push(top);

  // What the app isn't sure about: the same question as on the list.
  const ask = d.asks.get(r.id);
  if (ask) out.push(checkCard(env, d, { id: r.id, ask }));

  // Same person as…
  const acts = h('div', 'racts');
  acts.append(action('⇄', 'Same person as…', `${r.name} is really someone else`, () => env.go({ page: 'merge', id: r.id })));
  out.push(acts);

  // This session's pictures: tick the wrong ones and say who they are.
  if (r.sr) {
    out.push(h('h3', 'group-h', 'In this session · tick any that aren\'t them'));
    const grid = h('div', 'rgrid');
    for (const k of d.keys) {
      const x = R.laps[k];
      if (!x) continue;
      const li = leaderIndex(R, k);
      x.order.forEach((o, i) => {
        if (o.id !== r.id) return;
        const id = `${k}:${i}`, on = v.ticked.has(id);
        const c = h('button', `cell${on ? ' on' : ''}${i === li ? ' ld' : ''}${!o.sure ? ' unsure' : ''}`);
        c.type = 'button';
        c.setAttribute('aria-pressed', String(on));
        c.append(picture(o.thumb, ''), h('span', 'ck'));
        if (i === li) c.append(h('span', 'first', x.sure ? '1st' : '1st ?'));
        c.append(h('small', null, k === 0 ? 'Start' : `Lap ${k}`));
        c.setAttribute('aria-label', `${k === 0 ? 'Start' : `Lap ${k}`}${i === li ? ', led' : ''}${on ? ', ticked' : ''}`);
        c.addEventListener('click', () => {
          const t = new Set(v.ticked);
          if (on) t.delete(id); else t.add(id);
          env.view = { ...v, ticked: t, remove: false };
          env.redraw();
        });
        grid.append(c);
      });
    }
    out.push(grid);
  }

  // The bike and kits the app keeps for them.
  if (r.br) out.push(...gearSections(env, r));

  // The next rider in this session who still needs a name.
  const next = [...d.checks.map((c) => d.byId.get(c.id)), ...d.unnamed].find((x) => x.id !== r.id);
  if (next) {
    const b = h('button', 'btn sm ghost', `Next rider to name: ${next.name} ›`);
    b.type = 'button';
    b.addEventListener('click', () => env.go({ page: 'rider', id: next.id }));
    out.push(b);
  }

  // Remove, at the bottom.
  out.push(removeSection(env, r));
  env.body.replaceChildren(...out);

  // The bar: who the ticked pictures are.
  if (v.ticked.size) {
    const picks = [...v.ticked].map((s) => { const [k, i] = s.split(':').map(Number); return { key: k, i }; });
    pickBar(env, d, r.id, `${plural(picks.length, 'picture')} ticked: ${picks.length === 1 ? 'this is' : 'they are'}…`, (to) => {
      const id = moveSaved(R, book, picks, to);
      env.done(id != null, { ...v, ticked: new Set() });
    }, () => { env.view = { ...v, ticked: new Set() }; env.redraw(); });
  }
}

/** Remove: Not a rider (this session) and Forget (the app stops recognising them), each tap-again. */
export function removeSection(env, r) {
  const { book, session } = env;
  const v = env.view;
  const box = h('div', 'rremove');
  if (!v.remove) {
    const b = h('button', 'btn ghost full danger-text', `Remove ${r.name}…`);
    b.type = 'button';
    b.addEventListener('click', () => { env.view = { ...v, remove: true, ticked: new Set() }; env.redraw(); });
    box.append(b);
    return box;
  }
  box.append(h('p', 'pick-title', `Remove ${r.name}`));
  const acts = h('div', 'racts');
  const twoStep = (btn, label, armed, run) => {
    btn.classList.add('danger');
    btn.addEventListener('click', () => {
      const t = btn.querySelector('b');
      const second = env.arm(btn, () => { btn.classList.add('armed'); t.textContent = armed; }, () => { btn.classList.remove('armed'); t.textContent = label; });
      if (second) run();
    }, { capture: false });
  };
  if (session?.riders && r.sr) {
    const nr = action('⊘', 'Not a rider', 'A coach, a passer-by or half a rider. Drops them from this session; laps they led go to the next rider across.', () => {});
    twoStep(nr, 'Not a rider', 'Tap again: not a rider', () => env.done(ignoreRiderSaved(session.riders, book, r.id, session.id ?? null), { page: 'gone' }));
    acts.append(nr);
  }
  if (r.br) {
    const label = `Forget ${r.name}`;
    const fg = action('✕', label, session ? 'The app stops recognising them. This session and other saved ones keep the name.' : 'The app stops recognising them. Saved sessions keep the name.', () => {});
    twoStep(fg, label, 'Tap again to forget', () => {
      book.forget(r.id);
      env.done(true, session && r.sr ? { page: 'rider', id: r.id } : { page: 'gone' });
    });
    acts.append(fg);
  }
  const no = h('button', 'btn sm ghost', 'Cancel');
  no.type = 'button';
  no.addEventListener('click', () => { env.view = { ...v, remove: false }; env.redraw(); });
  box.append(acts, no);
  return box;
}

/**
 * The bar at the bottom: pick who (likeliest first, today's riders, kept
 * riders, new, not a rider). extra: more buttons (e.g. Led this lap).
 */
export function pickBar(env, d, except, text, pick, cancel, extra = []) {
  const list = choices(env.book, d, except);
  const row = chips(list.today.concat(list.known), pick, { scroll: true, withNew: true });
  const acts = h('div', 'pick-actions');
  acts.append(...extra);
  if (except !== IGNORED && d) {
    const ign = h('button', 'btn sm ghost', 'Not a rider'); ign.type = 'button';
    ign.addEventListener('click', () => pick(IGNORED));
    acts.append(ign);
  }
  const no = h('button', 'btn sm ghost', 'Cancel'); no.type = 'button';
  no.addEventListener('click', cancel);
  acts.append(no);
  env.bar.replaceChildren(h('p', 'pick-title', text), row, acts);
  env.bar.hidden = false;
  env.bar.scrollIntoView?.({ block: 'nearest' });
}

/** Riders to pick from: today's (the list's order) and the kept ones not seen today; not `except`. */
function choices(book, d, except) {
  const today = d ? d.main.concat(d.rest).filter((r) => r.id !== except).map((r) => ({ id: r.id, name: r.name, thumb: d.pic(r.id) })) : [];
  const known = book.riders.filter((r) => !d?.byId.has(r.id) && r.id !== except).map((r) => ({ id: r.id, name: r.name, thumb: r.thumb }));
  return { today, known };
}

// ---------- page: same person as… ----------

function renderMerge(env, d, r) {
  const { book, session } = env;
  const R = session?.riders;
  env.title(`${r.name} is…`);
  const m = d?.seen.get(r.id) || 0;
  const out = [];
  const top = h('div', 'rtop');
  top.append(picture(d ? d.pic(r.id) : r.br.thumb, r.name));
  top.append(h('p', 'note left', R && r.sr
    ? `Pick who this really is. ${r.name}'s ${plural(m, 'lap')} in this session move to them, and the app learns this look for them.`
    : `Pick who this really is. ${r.name}'s kits and rides join that rider.`));
  out.push(top);
  const choose = (to) => {
    if (R && r.sr) {
      const id = reassignSaved(R, book, r.id, to, session.id ?? null);
      const from = env.view.from?.page === 'list' ? env.view.from : null; // asked on the list: back to the next question
      env.done(!!id, from || (id ? { page: 'rider', id } : { page: 'gone' }));
      return;
    }
    // From the Riders tab: the one with a real name stays.
    const other = book.byId(to);
    if (!other) return;
    const keepOther = isDefaultName(r.name) && !isDefaultName(other.name);
    const [keep, drop] = keepOther ? [other.id, r.id] : [r.id, other.id];
    env.done(book.merge(keep, drop), { page: 'rider', id: keep });
  };
  const { today, known } = choices(book, d, r.id);
  const all = today.concat(known);
  // Search first: the lists can be long.
  const search = h('input', 'rname wide rsearch');
  search.type = 'search'; search.placeholder = 'Search riders'; search.autocomplete = 'off';
  search.setAttribute('aria-label', 'Search riders');
  out.push(search);
  // The likeliest match, from how they look.
  const likely = likelyRiders(book, r.id, R && r.sr ? R : null, { min: 0.3, max: 2 })
    .map((x) => all.find((c) => c.id === x.id)).filter(Boolean);
  const groups = [];
  if (likely.length) groups.push(['Most alike', chips(likely, choose)]);
  if (R) groups.push(['In this session', chips(today, choose)]);
  groups.push([R ? 'Known from other days' : 'Known riders', chips(known, choose, { withNew: !!(R && r.sr) })]);
  for (const [title, row] of groups) {
    if (!row.childElementCount) continue;
    const sec = h('div', 'rsec');
    sec.append(h('h3', 'group-h', title), row);
    out.push(sec);
  }
  const none = h('p', 'note left', 'No rider by that name.');
  none.hidden = true;
  out.push(none);
  search.addEventListener('input', () => {
    const q = search.value.trim().toLowerCase();
    let any = false;
    for (const sec of env.body.querySelectorAll('.rsec')) {
      let n = 0;
      for (const c of sec.querySelectorAll('.rchip')) {
        const show = !q || c.classList.contains('new') || (c.dataset.name || '').includes(q);
        c.hidden = !show;
        if (show && !c.classList.contains('new')) n++;
      }
      sec.hidden = !!q && !n;
      any ||= n > 0;
    }
    none.hidden = !q || any;
  });
  env.body.replaceChildren(...out);
}

/** Where Back goes from an editor page (null: the host's list). */
export function backOf(view) {
  if (view.page === 'merge' && view.from) return view.from;
  if (view.page === 'merge') return { page: 'rider', id: view.id };
  if (view.page === 'gear') return view.from || (view.id ? { page: 'rider', id: view.id } : { page: 'club' });
  if (view.page === 'addclub') return { page: 'club' };
  return view.from || null;
}
