// Riders after Stop (Android app): the lap leaders under the session summary,
// and the review sheet where the guesses are checked before sending to
// Pacemaker, for the session just timed or any saved one (Settings >
// Sessions > Review). Matching and corrections are in js/riders.js; this only
// draws and takes taps. The sheet has four pages: the list (riders + who led
// each lap), one rider (rename, same person as, not a rider, move some of
// their pictures to someone else), one lap (everyone who crossed, pick the
// leader or leave it blank) and "same person as…" (pick who a rider is).

import { IGNORED, correctSaved, renameSaved, unsureLeaders, reassignSaved, confirmSaved, setLeaderSaved, moveSaved, ignoreRiderSaved, leaderIndex } from './riders.js';
import { formatLap } from './detector.js';

const $ = (id) => document.getElementById(id);

export class RidersView {
  /**
   * book(): the riders kept between sessions. decimals(): lap time decimals.
   * changed(session): after a correction or a new name (save the session and
   * the book). closed(session): the sheet was closed.
   */
  constructor({ book, decimals, changed, closed = () => {}, sync = (s) => s }) {
    this.sync = sync;
    this.book = book;
    this.decimals = decimals;
    this.changed = changed;
    this.closed = closed;
    this.session = null; // the session in the sheet
    // The page: { page: 'list' } | { page: 'rider', id, ticked: Set('key:i'), drop } | { page: 'lap', key, pick: i | null } | { page: 'merge', id }
    this.view = { page: 'list' };
    this.showAll = false; // the list also shows riders seen only now and then
    this.els = {
      sum: $('sumRiders'), leaders: $('sumLeaders'), btn: $('ridersBtn'), btnLabel: $('ridersBtnLabel'),
      dlg: $('riders'), head: $('ridersHead'), sub: $('ridersSub'), back: $('ridersBack'), intro: $('ridersIntro'),
      wait: $('ridersWait'), body: $('riderBody'), bar: $('riderBar'),
    };
    this.els.btn.addEventListener('click', () => this.open(this.summarySession));
    this.els.leaders.addEventListener('click', () => this.open(this.summarySession));
    this.els.back.addEventListener('click', () => this.go(this.view.page === 'merge' ? { page: 'rider', id: this.view.id } : { page: 'list' }));
    this.els.dlg.addEventListener('close', () => {
      this.view = { page: 'list' };
      this.renderSummary(this.summarySession, this.summaryWaiting);
      this.closed(this.session);
    });
    this.summarySession = null;
    this.summaryWaiting = null;
  }

  keys(session = this.session) {
    return session ? [0, ...session.laps.map((l) => l.lap)] : [];
  }

  /** Under the summary: one picture per lap (its leader), and the button. */
  renderSummary(session, waiting = null) {
    this.summarySession = session;
    this.summaryWaiting = waiting;
    const R = session?.riders;
    const e = this.els;
    if (!session || (!R && !waiting)) { e.sum.hidden = true; return; }
    e.sum.hidden = false;
    if (!R) {
      e.leaders.replaceChildren();
      e.btnLabel.textContent = waiting;
      e.btn.disabled = true;
      return;
    }
    e.btn.disabled = false;
    const byId = new Map(R.riders.map((r) => [r.id, r]));
    const imgs = [];
    let unsure = 0;
    for (const l of session.laps) {
      const x = R.laps[l.lap];
      if (!x || !x.leader) continue;
      if (!x.sure) unsure++;
      const r = byId.get(x.leader);
      const img = document.createElement('img');
      img.alt = `Lap ${l.lap}: ${r?.name || '?'}`;
      img.src = leaderThumb(R, l.lap) || r?.thumb || '';
      if (!x.sure) img.className = 'unsure';
      imgs.push(img);
    }
    e.leaders.replaceChildren(...imgs);
    unsure += R.riders.filter((r) => r.nameSure === false).length;
    e.btnLabel.textContent = unsure ? `Check riders (${unsure} ?)` : 'Riders';
    e.btn.classList.toggle('send', unsure > 0);
  }

  /** The sheet for a session (the one just timed, or a saved one); key: open on that lap. */
  open(session, key = null) {
    if (!session) return;
    this.sync(session);
    this.session = session;
    this.view = key != null && session.riders?.laps?.[key] ? { page: 'lap', key, pick: null, solo: true } : { page: 'list' };
    this.render();
    if (!this.els.dlg.open) this.els.dlg.showModal();
  }

  go(view) {
    this.view = view;
    this.render();
    this.els.body.closest('.sheet-body')?.scrollTo?.(0, 0);
  }

  /** After a correction: save, and draw again. */
  done(changed, view = this.view) {
    if (changed) this.changed(this.session);
    this.view = view;
    this.render();
  }

  render() {
    const e = this.els;
    const R = this.session?.riders;
    e.bar.hidden = true;
    e.bar.replaceChildren();
    if (!R) {
      e.head.textContent = 'Riders'; e.sub.textContent = ''; e.back.hidden = true; e.intro.textContent = '';
      e.body.replaceChildren();
      e.wait.hidden = false; e.wait.textContent = 'Still looking at the last laps…';
      return;
    }
    e.wait.hidden = true;
    const d = this.data();
    // A rider or lap that went away (merged, not a rider): back to the list.
    if ((this.view.page === 'rider' || this.view.page === 'merge') && !d.byId.has(this.view.id)) this.view = { page: 'list' };
    if (this.view.page === 'lap' && !R.laps[this.view.key]) this.view = { page: 'list' };
    e.back.hidden = this.view.page === 'list' || !!this.view.solo;
    if (this.view.page === 'rider') this.renderRider(d);
    else if (this.view.page === 'lap') this.renderLap(d);
    else if (this.view.page === 'merge') this.renderMerge(d);
    else this.renderList(d);
  }

  /** What every page needs: riders by id, laps led, laps seen in, today's pictures. */
  data() {
    const R = this.session.riders, keys = this.keys(), book = this.book();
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
    const unsure = unsureLeaders(R, keys) + R.riders.filter((r) => r.nameSure === false).length;
    // Riders seen only now and then (half-seen, passers-by) go under "seen now and then" unless they led a lap or are kept.
    const order = [...R.riders].sort((a, b) => (led.get(b.id) || 0) - (led.get(a.id) || 0) || (seen.get(b.id) || 0) - (seen.get(a.id) || 0));
    const main = order.filter((r) => led.has(r.id) || book.byId(r.id));
    const rest = order.filter((r) => !main.includes(r));
    const pic = (id) => today.get(id)?.src || byId.get(id)?.thumb || book.byId(id)?.thumb || null;
    return { R, keys, book, byId, led, seen, unsure, main, rest, pic };
  }

  title(text, sub = '') {
    this.els.head.textContent = text;
    this.els.sub.textContent = sub;
  }

  // ---------- page: the list ----------

  renderList(d) {
    const { R, keys, byId, led, seen, unsure, main, rest, pic } = d;
    this.title('Riders', unsure ? ` · ${unsure} to check` : ' · all checked');
    this.els.intro.textContent = 'Tap a rider to rename, join or split them. Tap a lap to see everyone who crossed and fix who led.';
    const row = (r) => {
      const n = led.get(r.id) || 0, m = seen.get(r.id) || 0;
      const b = h('button', `rrow${r.nameSure === false ? ' guess' : ''}`);
      b.type = 'button';
      b.append(picture(pic(r.id), r.name));
      const t = h('span', 'rtxt');
      const name = h('b', null, r.name);
      if (r.nameSure === false) name.append(h('span', 'tag', 'Check name'));
      t.append(name, h('small', null, `led ${n} · in ${m} ${m === 1 ? 'lap' : 'laps'}`));
      b.append(t, h('span', 'gt', '›'));
      b.addEventListener('click', () => this.go({ page: 'rider', id: r.id, ticked: new Set() }));
      return b;
    };
    const out = [h('h3', 'group-h', 'Riders today'), ...main.map(row)];
    if (rest.length) {
      if (this.showAll) out.push(h('h3', 'group-h', 'Seen now and then'), ...rest.map(row));
      const more = h('button', 'btn sm ghost', this.showAll ? 'Hide riders seen now and then' : `Seen now and then (${rest.length})`);
      more.type = 'button';
      more.addEventListener('click', () => { this.showAll = !this.showAll; this.render(); });
      out.push(more);
    }
    out.push(h('h3', 'group-h', 'Who led each lap'));
    const lapMs = new Map(this.session.laps.map((l) => [l.lap, l.ms]));
    const list = h('div', 'rlaps');
    for (const k of keys) {
      const x = R.laps[k];
      if (!x?.order.length) continue;
      const b = h('button', `rlap${x.leader && !x.sure ? ' unsure' : ''}`);
      b.type = 'button';
      const kk = h('span', 'k');
      kk.append(h('b', null, k === 0 ? 'Start' : `Lap ${k}`), k === 0 ? '' : formatLap(lapMs.get(k), this.decimals()));
      const who = x.leader ? byId.get(x.leader)?.name || '?' : (x.leadAt === -1 ? "Don't know" : 'Nobody named');
      b.append(kk, picture(x.leader ? leaderThumb(R, k) : null, who), h('span', 'n', `${who}${x.leader && !x.sure ? ' ?' : ''}`), h('span', 'gt', '›'));
      b.setAttribute('aria-label', `${k === 0 ? 'Start' : `Lap ${k}`}: ${who}${x.leader && !x.sure ? ', a guess' : ''}`);
      b.addEventListener('click', () => this.go({ page: 'lap', key: k, pick: null }));
      list.append(b);
    }
    out.push(list);
    this.els.body.replaceChildren(...out);
  }

  // ---------- page: one rider ----------

  renderRider(d) {
    const { R, keys, book, byId, led, seen, pic } = d;
    if (!this.view.ticked) this.view.ticked = new Set();
    const v = this.view, r = byId.get(v.id);
    this.title(r.name);
    this.els.intro.textContent = '';
    const out = [];
    // Picture, name, counts.
    const top = h('div', 'rtop');
    top.append(picture(pic(r.id), r.name));
    const col = h('div', 'rtxt');
    const name = document.createElement('input');
    name.type = 'text'; name.value = r.name; name.maxLength = 30; name.className = 'rname';
    name.setAttribute('aria-label', 'Name');
    name.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); name.blur(); } });
    name.addEventListener('change', () => this.done(renameSaved(R, book, r.id, name.value)));
    const n = led.get(r.id) || 0, m = seen.get(r.id) || 0;
    col.append(name, h('small', null, `Led ${n} ${n === 1 ? 'lap' : 'laps'} · seen in ${m} ${m === 1 ? 'lap' : 'laps'}`));
    top.append(col);
    out.push(top);
    // A name taken from a kept rider who only looked a bit alike: ask once for the whole session.
    if (r.nameSure === false) {
      const ask = h('div', 'rask');
      const kept = book.byId(r.id)?.thumb;
      if (kept) ask.append(picture(kept, `${r.name} before`));
      const q = h('div', 'rtxt');
      q.append(h('b', null, `Same ${r.name} as before?`), h('small', null, 'The name is a guess: they only looked a bit alike.'));
      const yes = h('button', 'btn sm', 'Yes'); yes.type = 'button';
      yes.addEventListener('click', () => this.done(confirmSaved(R, r.id)));
      const no = h('button', 'btn sm ghost', 'Someone else'); no.type = 'button';
      no.addEventListener('click', () => this.go({ page: 'merge', id: r.id }));
      const btns = h('div', 'pick-actions'); btns.append(yes, no);
      q.append(btns);
      ask.append(q);
      out.push(ask);
    }
    // Same person as… / Not a rider.
    const acts = h('div', 'racts');
    acts.append(action('⇄', 'Same person as…', `Join ${r.name} with another rider`, () => this.go({ page: 'merge', id: r.id })));
    const drop = action('⊘', v.drop ? `Tap again: drop ${r.name} from every lap` : 'Not a rider', 'A coach, a passer-by or half a rider. Laps they led go to the next rider across.', () => {
      if (!v.drop) { this.view = { ...v, drop: true }; this.render(); return; }
      this.done(ignoreRiderSaved(R, book, r.id, this.session.id ?? null), { page: 'list' });
    });
    drop.classList.add('danger');
    acts.append(drop);
    out.push(acts);
    // Their pictures in this session: tick the wrong ones and move them.
    out.push(h('h3', 'group-h', `${r.name} in this session · tick the wrong ones`));
    const grid = h('div', 'rgrid');
    for (const k of keys) {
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
          this.view = { ...v, ticked: t, drop: false };
          this.render();
        });
        grid.append(c);
      });
    }
    out.push(grid);
    this.els.body.replaceChildren(...out);
    // The bar: who the ticked pictures are.
    if (v.ticked.size) {
      const picks = [...v.ticked].map((s) => { const [k, i] = s.split(':').map(Number); return { key: k, i }; });
      this.bar(`${picks.length} ${picks.length === 1 ? 'picture' : 'pictures'} ticked: ${picks.length === 1 ? 'this is' : 'they are'}…`, d, r.id, (to) => {
        const id = moveSaved(R, book, picks, to);
        this.done(id != null, { ...v, ticked: new Set(), drop: false });
      }, () => { this.view = { ...v, ticked: new Set() }; this.render(); });
    }
  }

  // ---------- page: one lap ----------

  renderLap(d) {
    const { R, keys, book, byId } = d;
    const v = this.view, k = v.key, x = R.laps[k];
    const ms = this.session.laps.find((l) => l.lap === k)?.ms;
    this.title(k === 0 ? 'Start' : `Lap ${k}`, k === 0 ? '' : ` · ${formatLap(ms, this.decimals())}`);
    this.els.intro.textContent = 'Everyone who crossed the line, in order; the first team rider across leads the lap. Tap a picture to fix the name or pick who led.';
    const li = leaderIndex(R, k);
    const grid = h('div', 'rgrid');
    x.order.forEach((o, i) => {
      const ign = o.id === IGNORED;
      const who = ign ? 'not a rider' : byId.get(o.id)?.name || '?';
      const c = h('button', `cell${i === li ? ' ld' : ''}${ign ? ' ignored' : ''}${!o.sure && !ign ? ' unsure' : ''}${v.pick === i ? ' on' : ''}`);
      c.type = 'button';
      c.append(picture(o.thumb, ''));
      if (i === li) c.append(h('span', 'first', x.sure ? '1st' : '1st ?'));
      const cap = h('small', null, who);
      cap.append(h('span', 'dt', `${o.t >= 0 ? '+' : ''}${(o.t / 1000).toFixed(2)} s`));
      c.append(cap);
      c.setAttribute('aria-label', `${who}, ${(o.t / 1000).toFixed(2)} s${i === li ? ', led' : ''}`);
      c.addEventListener('click', () => { this.view = { ...v, pick: v.pick === i ? null : i }; this.render(); });
      grid.append(c);
    });
    const out = [grid];
    const acts = h('div', 'racts');
    if (x.leader && !x.sure && li >= 0) {
      acts.append(action('✓', `Right: ${byId.get(x.leader)?.name || '?'} led`, '', () => {
        const ch = correctSaved(R, book, k, li, x.order[li].id);
        this.done(setLeaderSaved(R, k, li) || ch, { ...v, pick: null });
      }));
    }
    if (x.leadAt !== -1) acts.append(action('?', "Don't know who led", 'This lap goes without a name.', () => this.done(setLeaderSaved(R, k, null))));
    else out.push(h('p', 'note left', "Marked: don't know who led. Tap a picture and Led this lap to name someone."));
    out.push(acts);
    // The next lap still to check.
    const next = keys.find((q) => q > k && R.laps[q]?.leader && !R.laps[q].sure);
    if (next != null) {
      const b = h('button', 'btn sm ghost', `Next lap to check: ${next === 0 ? 'start' : `lap ${next}`} ›`);
      b.type = 'button';
      b.addEventListener('click', () => this.go({ ...v, key: next, pick: null }));
      out.push(b);
    }
    this.els.body.replaceChildren(...out);
    if (v.pick != null && x.order[v.pick]) {
      const o = x.order[v.pick], i = v.pick;
      const extra = [];
      if (o.id !== IGNORED && i !== li) {
        const lead = h('button', 'btn sm', 'Led this lap');
        lead.type = 'button';
        lead.addEventListener('click', () => this.done(setLeaderSaved(R, k, i), { ...v, pick: null }));
        extra.push(lead);
      }
      this.bar(`${o.id === IGNORED ? 'Not a rider' : byId.get(o.id)?.name || '?'} (${(o.t / 1000).toFixed(2)} s) is…`, d, o.id, (to) => {
        this.done(correctSaved(R, book, k, i, to), { ...v, pick: null });
      }, () => { this.view = { ...v, pick: null }; this.render(); }, extra);
    }
  }

  // ---------- page: same person as… ----------

  renderMerge(d) {
    const { R, book, byId, seen, pic } = d;
    const v = this.view, r = byId.get(v.id);
    this.title(`${r.name} is…`);
    const m = seen.get(r.id) || 0;
    this.els.intro.textContent = `Pick who this really is. ${r.name}'s ${m} ${m === 1 ? 'lap' : 'laps'} today move to that rider, and the app learns this look for them.`;
    const choose = (to) => {
      const id = reassignSaved(R, book, r.id, to, this.session.id ?? null);
      this.done(!!id, id ? { page: 'rider', id, ticked: new Set() } : { page: 'list' });
    };
    const top = h('div', 'rtop');
    top.append(picture(pic(r.id), r.name));
    const { today, known } = this.choices(d, r.id);
    const out = [top, h('h3', 'group-h', 'Riders today'), chips(today, choose)];
    out.push(h('h3', 'group-h', 'Known from other days'));
    const kn = chips(known, choose);
    kn.append(newChip(() => choose(null)));
    out.push(kn);
    this.els.body.replaceChildren(...out);
  }

  /** Riders to pick from: today's (the list's order) and the kept ones not seen today; not `except`. */
  choices(d, except) {
    const { book, byId, main, rest, pic } = d;
    const today = main.concat(rest).filter((r) => r.id !== except).map((r) => ({ id: r.id, name: r.name, thumb: pic(r.id) }));
    const known = book.riders.filter((r) => !byId.has(r.id) && r.id !== except).map((r) => ({ id: r.id, name: r.name, thumb: r.thumb }));
    return { today, known };
  }

  /** The bar at the bottom of the sheet: pick who (today, known, new, not a rider). */
  bar(text, d, except, pick, cancel, extra = []) {
    const e = this.els;
    const { today, known } = this.choices(d, except);
    const row = chips(today.concat(known), pick, true);
    row.append(newChip(() => pick(null)));
    const acts = h('div', 'pick-actions');
    acts.append(...extra);
    if (except !== IGNORED) {
      const ign = h('button', 'btn sm ghost', 'Not a rider'); ign.type = 'button';
      ign.addEventListener('click', () => pick(IGNORED));
      acts.append(ign);
    }
    const no = h('button', 'btn sm ghost', 'Cancel'); no.type = 'button';
    no.addEventListener('click', cancel);
    acts.append(no);
    e.bar.replaceChildren(h('p', 'pick-title', text), row, acts);
    e.bar.hidden = false;
    e.bar.scrollIntoView?.({ block: 'nearest' });
  }
}

function h(tag, cls, text) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text != null) el.textContent = text;
  return el;
}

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

function chips(list, pick, scroll = false) {
  const row = h('div', `rchips${scroll ? ' scroll' : ''}`);
  for (const r of list) {
    const b = h('button', 'rchip');
    b.type = 'button';
    b.append(picture(r.thumb, r.name), h('small', null, r.name));
    b.addEventListener('click', () => pick(r.id));
    row.append(b);
  }
  return row;
}

function newChip(onClick) {
  const b = h('button', 'rchip new');
  b.type = 'button';
  b.append(h('span', 'plus', '+'), h('small', null, 'New rider'));
  b.addEventListener('click', onClick);
  return b;
}

/** The picture of the crossing that led lap `key`. */
function leaderThumb(R, key) {
  const i = leaderIndex(R, key);
  return i >= 0 ? R.laps[key].order[i].thumb || null : null;
}

function picture(src, alt) {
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

/** Who led crossing `key` of a session: { name, thumb, sure }, or null. */
export function leaderOf(session, key) {
  const R = session?.riders;
  const x = R?.laps?.[key];
  if (!x || !x.leader) return null;
  const r = R.riders.find((q) => q.id === x.leader);
  return { name: r?.name || '?', thumb: leaderThumb(R, key) || r?.thumb || null, sure: !!x.sure };
}
export { picture };
