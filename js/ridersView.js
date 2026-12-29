// Riders after Stop (Android app): the lap leaders under the session summary,
// and the riders sheet where the guesses are checked before sending to
// Pacemaker, for the session just timed or any saved one (Sessions > review).
// Matching and corrections are in js/riders.js; this only draws and takes
// taps. The sheet's own pages: the list (riders + who led each lap) and one
// lap (everyone who crossed, pick the leader or leave it blank). A rider, a
// look and "same person as…" are the one rider editor (js/riderEditor.js),
// the same pages as in the Riders tab.

import { IGNORED, correctSaved, setLeaderSaved, leaderIndex, checksOf } from './riders.js';
import { formatLap } from './detector.js';
import { h, picture, action, leaderThumb, sessionRiders, riderList, checkCard, renderEditor, pickBar, backOf } from './riderEditor.js';

const $ = (id) => document.getElementById(id);

export class RidersView {
  /**
   * book(): the riders kept between sessions. decimals(): lap time decimals.
   * changed(session): after a correction or a new name (save the session and
   * the book). saveSession(s): another saved session changed. closed(session): the sheet was closed.
   */
  constructor({ book, decimals, changed, saveSession = () => {}, closed = () => {}, sync = (s) => s, arm, savedSessions = async () => [] }) {
    this.sync = sync;
    this.arm = arm;
    this.savedSessions = savedSessions;
    this.saved = []; // saved sessions (look pictures, counts), loaded on open
    this.book = book;
    this.decimals = decimals;
    this.changed = changed;
    this.saveSession = saveSession;
    this.closed = closed;
    this.session = null; // the session in the sheet
    // The page: { page: 'list' } | { page: 'lap', key, pick: i | null } | an editor page { page: 'rider' | 'look' | 'merge', id, ... }
    // root: the page the sheet opened on (no Back there).
    this.view = { page: 'list' };
    this.listState = { showAll: false }; // the list also shows riders seen in passing
    this.els = {
      sum: $('sumRiders'), leaders: $('sumLeaders'), btn: $('ridersBtn'), btnLabel: $('ridersBtnLabel'),
      dlg: $('riders'), head: $('ridersHead'), sub: $('ridersSub'), back: $('ridersBack'), intro: $('ridersIntro'),
      wait: $('ridersWait'), body: $('riderBody'), bar: $('riderBar'),
    };
    this.els.btn.addEventListener('click', () => this.open(this.summarySession));
    this.els.leaders.addEventListener('click', () => this.open(this.summarySession));
    this.els.back.addEventListener('click', () => this.go(backOf(this.view) || this.view.from || this.home()));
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
    unsure += checksOf(R, this.book()).length;
    e.btnLabel.textContent = unsure ? `Check riders (${unsure} ?)` : 'Riders';
    e.btn.classList.toggle('send', unsure > 0);
  }

  /** The sheet for a session (the one just timed, or a saved one); key: open on that lap; rider: open on that rider. */
  open(session, key = null, rider = null) {
    if (!session) return;
    this.sync(session);
    this.session = session;
    this.view = rider != null && session.riders?.riders.some((r) => r.id === rider) ? { page: 'rider', id: rider }
      : key != null && session.riders?.laps?.[key] ? { page: 'lap', key, pick: null } : { page: 'list' };
    this.root = this.view;
    this.render();
    if (!this.els.dlg.open) this.els.dlg.showModal();
    this.savedSessions().then((list) => {
      if (this.session !== session) return;
      this.saved = list.map((x) => (x.id === session.id ? session : x));
      if (!list.some((x) => x.id === session.id)) this.saved.push(session);
      if (this.els.dlg.open) this.render();
    }).catch(() => {});
  }

  /** What the rider editor draws with. */
  env() {
    const self = this;
    return {
      book: this.book(), session: this.session, sessions: this.saved.length ? this.saved : [this.session],
      get view() { return self.view; },
      set view(v) { self.view = v; },
      go: (v) => this.go(v),
      redraw: () => this.render(),
      done: (changed, view) => this.done(changed, view),
      saveSession: this.saveSession,
      arm: this.arm,
      title: (t, sub = '') => this.title(t, sub),
      body: this.els.body, bar: this.els.bar,
    };
  }

  /** Where Back ends: the lap the sheet opened on, or the list. */
  home() { return this.root?.page === 'lap' ? { ...this.root, pick: null } : { page: 'list' }; }

  /** The page the sheet opened on (it has no Back). */
  atRoot(v = this.view) {
    const r = this.root;
    return !!r && r.page === v.page && (v.page === 'list' || (v.page === 'lap' ? r.key === v.key : r.id === v.id));
  }

  go(view) {
    this.view = view.page === 'gone' ? this.home() : view;
    this.render();
    this.els.body.closest('.sheet-body')?.scrollTo?.(0, 0);
  }

  /** After a correction: save, and draw again. */
  done(changed, view = this.view) {
    if (changed) this.changed(this.session);
    if (view.page === 'gone') view = this.home();
    // A rider page opened on, now under another id (joined to someone): still the page opened on.
    else if (this.root?.page === 'rider' && this.view.id === this.root.id && view.page === 'rider') this.root = { page: 'rider', id: view.id };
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
    const d = sessionRiders(this.session, this.book());
    if (this.view.page === 'lap' && !R.laps[this.view.key]) this.view = { page: 'list' };
    e.intro.textContent = '';
    if (this.view.page === 'rider' || this.view.page === 'gear' || this.view.page === 'merge') {
      const env = this.env();
      if (!renderEditor(env)) { this.view = { page: 'list' }; return this.render(); }
      e.back.hidden = this.atRoot();
      return;
    }
    e.back.hidden = this.view.page === 'list' || this.atRoot();
    if (this.view.page === 'lap') this.renderLap(d);
    else this.renderList(d);
  }

  title(text, sub = '') {
    this.els.head.textContent = text;
    this.els.sub.textContent = sub;
  }

  // ---------- page: the list ----------

  renderList(d) {
    const { R, keys, byId, unsure, checks } = d;
    this.title('Riders', unsure ? '' : ' · all checked');
    this.els.intro.textContent = 'Tap a rider to name, join or split them. Tap a lap to see everyone who crossed and fix who led.';
    const out = [];
    if (checks.length) {
      const env = this.env();
      const head = h('h3', 'group-h', 'Check these');
      head.append(h('span', 'rcheck-n', `${checks.length} left`));
      out.push(head, ...checks.map((c) => checkCard(env, d, c, { page: 'list' })));
    }
    const rows = riderList(d, (id) => this.go({ page: 'rider', id }), this.listState, () => this.render(), { withChecks: false });
    if (rows.length) out.push(h('h3', 'group-h', checks.length ? 'Recognised' : 'Riders today'), ...rows);
    const led = h('h3', 'group-h', 'Who led each lap');
    if (d.lapsToCheck.length) led.append(h('span', 'rcheck-n', `${d.lapsToCheck.length} to check`));
    out.push(led);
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

  // ---------- page: one lap ----------

  renderLap(d) {
    const { R, keys, byId } = d;
    const book = this.book();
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
      if (o.id !== IGNORED && byId.has(o.id)) {
        const open = h('button', 'btn sm ghost', `Open ${byId.get(o.id).name}`);
        open.type = 'button';
        open.addEventListener('click', () => this.go({ page: 'rider', id: o.id, from: { ...v, pick: null } }));
        extra.push(open);
      }
      this.bar(`${o.id === IGNORED ? 'Not a rider' : byId.get(o.id)?.name || '?'} (${(o.t / 1000).toFixed(2)} s) is…`, d, o.id, (to) => {
        this.done(correctSaved(R, book, k, i, to), { ...v, pick: null });
      }, () => { this.view = { ...v, pick: null }; this.render(); }, extra);
    }
  }

  /** The pick bar on the lap page (shared with the rider page). */
  bar(text, d, except, pick, cancel, extra = []) {
    pickBar(this.env(), d, except, text, pick, cancel, extra);
  }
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

