// The Sessions tab: every saved session as a card (its recording folded in),
// the review page of one session (numbers, lap chart, laps by workout block,
// riders, video) and the lap view (photo-finish, the video at that crossing,
// who led). DOM only; the rules are in js/history.js (Node-tested).
import { store, sessionFiles, formatBytes, shareOrDownload } from './recorder.js';
import { formatLap } from './detector.js';
import { t, dateLocale } from './i18n.js';
import { unsureLeaders, checksOf } from './riders.js';
import { leaderOf } from './ridersView.js';
import { picture, sessionRiders, riderList } from './riderEditor.js';
import { sessionStats, lapBand, lapGroups, matchRecording, loneRecordings, videoAt, groupSessions } from './history.js';
import {
  textP, warnP, emptyState, pill, fileButton, sendToPacemaker, setNote, changedSinceSent, formatDuration,
  openRecordingsFromSessions,
} from './lists.js';

const $ = (id) => document.getElementById(id);
const h = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const els = Object.fromEntries([
  'sessPage', 'sessFilters', 'sessListPage', 'sessRecBtn', 'sessRecLabel',
  'reviewPage', 'rvBack', 'rvTitle', 'rvSub', 'rvStats', 'rvChartBox', 'rvChart', 'rvChartNote', 'rvWarn', 'rvCheck', 'rvCheckTitle', 'rvCheckSub', 'rvTabs', 'rvRidersTabBtn', 'rvVideoTabBtn',
  'rvLaps', 'rvHint', 'rvLapList', 'rvRiders', 'rvRidersText', 'rvRiderList', 'rvRidersSave', 'rvVideo', 'rvVideoText', 'rvVideoFiles',
  'rvSend', 'rvMore', 'rvNote', 'rvMoreRow', 'rvOpenPm', 'rvDelVideo', 'rvDelete',
  'lapView', 'lvPrev', 'lvNext', 'lvSub', 'lvTime', 'lvDelta', 'lvPfBtn', 'lvPf', 'lvPfNone', 'lvVidHead', 'lvVidBox', 'lvVideo', 'lvVidTools',
  'lvBack1', 'lvReplay', 'lvSlow', 'lvFwd1', 'lvVidNote', 'lvWhoHead', 'lvWho',
].map((id) => [id, $(id)]));

const BAND_CLS = { fast: 'fast', ok: 'good', slow: 'slow', veryslow: 'veryslow' };
const when = (t) => {
  const d = new Date(t), now = new Date();
  const day = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const hm = d.toLocaleTimeString(dateLocale(), { hour: '2-digit', minute: '2-digit' });
  if (day === today) return `Today, ${hm}`;
  if (day === today - 86400_000) return `Yesterday, ${hm}`;
  return `${d.toLocaleDateString(dateLocale(), { weekday: 'short', day: 'numeric', month: 'short' })}, ${hm}`;
};
const startOf = (s) => s.startedAt ?? s.createdAt;
const nameOf = (s) => s.workout?.def?.name || s.plan?.name || 'Free riding';

/**
 * ctx from app.js: arm(btn, onArm, onDisarm); decimals(); sessionId() the
 * session being timed; lastSession(); forgetLastSession(id);
 * ridersWaiting(s); livePictures(s) Map or null; openFinish(s, key, pics);
 * openRiders(s, key?, rider?) (open on that lap or rider); book() the RiderBook; riderBook() as JSON; recordingId() the recording running
 * now; showPage(name) 'sessions' | 'review' shows that page.
 */
let ctx = null;
let filter = 'all';
let all = { list: [], recs: [], pics: new Map() };
const riderState = { showAll: false }; // the review's rider list also shows riders seen in passing

export function initSessions(c) {
  ctx = c;
  els.sessFilters.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-f]');
    if (!b) return;
    filter = b.dataset.f;
    for (const x of els.sessFilters.children) x.setAttribute('aria-pressed', String(x === b));
    renderList();
  });
  els.sessRecBtn.addEventListener('click', () => openRecordingsFromSessions());
  els.rvBack.addEventListener('click', () => { const to = cameFrom; closeReview(); if (to) to.back(); else openSessions(); });
  els.rvTabs.addEventListener('click', (e) => { const b = e.target.closest('[data-t]'); if (b) showReviewTab(b.dataset.t); });
  els.rvCheck.addEventListener('click', () => {
    if (!review?.s.riders) return;
    const d = sessionRiders(review.s, ctx.book());
    const who = d.unnamed[0];
    if (d.checks.length) ctx.openRiders(review.s); // the questions are at the top of the sheet
    else if (d.lapsToCheck.length) ctx.openRiders(review.s, d.lapsToCheck[0]);
    else if (who) ctx.openRiders(review.s, null, who.id);
  });
  els.rvDelVideo.addEventListener('click', () => {
    const del = els.rvDelVideo, rec = review?.rec;
    const second = ctx.arm(del, () => { del.classList.add('armed'); del.textContent = 'Tap again to delete the video'; },
      () => { del.classList.remove('armed'); del.textContent = 'Delete the video'; });
    if (!second || !rec) return;
    store.deleteSession(rec.id).then(() => {
      all.recs = all.recs.filter((r) => r !== rec);
      if (review?.rec === rec) review.rec = null;
      renderReview(); renderVideoTab();
    }).catch((e) => setNote(els.rvNote, `Delete failed (${e?.message || e})`, 'err'));
  });
  els.rvRidersSave.addEventListener('click', () => { if (review?.s.riders) saveRiderData(review.s); });
  els.rvSend.addEventListener('click', () => { if (review) sendToPacemaker(review.s, els.rvSend, els.rvNote, () => renderReview()); });
  els.rvMore.addEventListener('click', () => {
    els.rvMoreRow.hidden = !els.rvMoreRow.hidden;
    els.rvMore.setAttribute('aria-expanded', String(!els.rvMoreRow.hidden));
  });
  els.rvDelete.addEventListener('click', () => {
    const del = els.rvDelete;
    const second = ctx.arm(del, () => { del.classList.add('armed'); del.textContent = 'Tap again to delete'; },
      () => { del.classList.remove('armed'); del.textContent = 'Delete session'; });
    if (!second || !review) return;
    const s = review.s;
    store.deleteTiming(s.id).then(() => {
      ctx.forgetLastSession(s.id);
      closeReview();
      openSessions();
    }).catch((e) => setNote(els.rvNote, `Delete failed (${e?.message || e})`, 'err'));
  });
  initLapView();
}

// ---------- the list ----------
/** Loads every session (and recording) and shows the Sessions page. */
export async function openSessions() {
  ctx.showPage('sessions');
  if (!all.list.length) els.sessListPage.replaceChildren(textP('Loading…', 'meta'));
  let list = [], recs = [], keys = [];
  try { list = await store.listTimings(); } catch (e) {
    els.sessListPage.replaceChildren(warnP(`Could not open saved sessions (${e?.message || e}).`));
    return;
  }
  try { recs = (await store.listSessions()).filter((r) => r.id !== ctx.recordingId()); } catch { /* no recordings */ }
  try { keys = await store.finishKeys(); } catch { /* no pictures */ }
  // The session just timed is the object the app holds (its riders may still be coming in).
  const last = ctx.lastSession();
  list = list.map((x) => ctx.syncRiders?.(last && x.id === last.id ? last : x) ?? x);
  list.sort((a, b) => startOf(b) - startOf(a));
  const pics = new Map();
  for (const k of keys) pics.set(k[0], (pics.get(k[0]) || 0) + 1);
  all = { list, recs, pics };
  const bytes = recs.filter((r) => r.where !== 'phone').reduce((n, r) => n + r.parts.reduce((m, p) => m + (p.bytes || 0), 0), 0);
  els.sessRecLabel.textContent = recs.length ? `Video files · ${recs.length} ${recs.length === 1 ? 'recording' : 'recordings'}${bytes ? `, ${formatBytes(bytes)}` : ''} · save or delete` : 'Video files: save or delete';
  renderList();
}

/** One session's review (the after-ride sheet's Review laps, a ride in a rider's profile). `from` { label, back }: where Back goes instead of Sessions. */
export async function openSessionReview(id, from = null) {
  await openSessions();
  const s = all.list.find((x) => x.id === id);
  if (!s) return;
  openReview(s);
  cameFrom = from;
  els.rvBack.lastChild.textContent = from ? from.label : 'Sessions';
}

/** Questions left about a session's riders: guessed lap leaders, new kits and bikes, guessed names. */
const toCheck = (s) => unsureLeaders(s.riders, [0, ...s.laps.map((l) => l.lap)]) + checksOf(s.riders, ctx.book()).length;

function wanted(s) {
  if (filter === 'video') return !!matchRecording(s, all.recs);
  if (filter === 'unsent') return s.laps.length > 0 && (!s.sentAt || changedSinceSent(s));
  if (filter === 'check') return toCheck(s) > 0;
  return true;
}

function renderList() {
  const list = all.list.filter(wanted);
  const out = [];
  for (const g of groupSessions(list)) {
    out.push(h('h3', 'group-h', g.label));
    for (const s of g.items) out.push(sessionCard(s));
  }
  if (filter === 'all' || filter === 'video') {
    const lone = loneRecordings(all.list, all.recs).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    if (lone.length) out.push(h('h3', 'group-h', 'Video only'));
    for (const r of lone) out.push(loneCard(r));
  }
  if (!out.length) {
    out.push(all.list.length
      ? emptyState('i-list-lg', 'Nothing here', 'No session matches this filter.')
      : emptyState('i-list-lg', 'No sessions yet', 'Every ride you time is kept here. Tap TrackTime to start one.'));
  }
  els.sessListPage.replaceChildren(...out);
}

/** Small lap chart: one bar per lap (the newest 60), coloured by target when there is one. */
function bars(s, { max = 60, sel = null, onPick = null } = {}) {
  const box = h('div', 'hs-bars');
  const laps = s.laps.slice(-max);
  if (laps.length < 2) return box;
  const ms = laps.map((l) => l.ms).sort((a, b) => a - b);
  const lo = ms[0], med = ms[Math.floor(ms.length / 2)];
  const hi = Math.max(lo + 500, Math.min(ms[ms.length - 1], med * 1.4));
  const best = ms[0];
  for (const l of laps) {
    const band = lapBand(l.ms, l.tgt, l.tol);
    const b = h(onPick ? 'button' : 'i', `${band ? BAND_CLS[band] : l.ms === best ? 'best' : ''}${l.lap === sel ? ' sel' : ''}`);
    b.style.height = `${Math.round(30 + 70 * Math.min(1, (l.ms - lo) / (hi - lo)))}%`;
    if (onPick) {
      b.type = 'button';
      b.setAttribute('aria-label', `Lap ${l.lap}, ${formatLap(l.ms, 1)}`);
      b.addEventListener('click', () => onPick(l.lap));
    }
    box.append(b);
  }
  return box;
}

function sessionCard(s) {
  const st = sessionStats(s);
  const dec = ctx.decimals();
  const active = s.id === ctx.sessionId();
  const rec = matchRecording(s, all.recs);
  const b = h('button', 'card hs-card');
  b.type = 'button';
  const top = h('span', 'hs-top');
  const left = h('span', 'hs-left');
  left.append(h('b', null, when(startOf(s))), h('small', null, `${nameOf(s)} · ${st.count} ${st.count === 1 ? 'lap' : 'laps'} · ${formatDuration(st.durationMs)}`));
  top.append(left);
  if (st.bestMs !== null) {
    const r = h('span', 'hs-best');
    r.append(h('b', null, formatLap(st.bestMs, dec)), h('small', null, `best · avg ${formatLap(st.avgMs, dec)}`));
    top.append(r);
  }
  b.append(top, bars(s));
  const chips = h('span', 'pills');
  if (active) chips.append(pill('● Timing now', 'live'));
  if (rec) chips.append(pill(rec.where === 'phone' ? '▶ Video on phone' : `▶ Video · ${rec.parts.length} ${rec.parts.length === 1 ? 'part' : 'parts'}`));
  const n = all.pics.get(s.id);
  if (n) chips.append(pill(`${n} photo-finish`));
  const unsure = toCheck(s);
  if (unsure) chips.append(pill(`${unsure} ${unsure === 1 ? 'rider' : 'riders'} to check`, 'warn'));
  if (s.sentAt) chips.append(changedSinceSent(s) ? pill('Changed since sent', 'warn') : pill('✓ Sent'));
  else if (s.laps.length && !active) chips.append(pill('Not sent', 'warn'));
  if (chips.childElementCount) { chips.classList.add('calm'); b.append(chips); }
  if (!s.endedAt && !active) b.append(warnP('Stopped unexpectedly. The laps up to then are here.'));
  b.setAttribute('aria-label', `${when(startOf(s))}, ${nameOf(s)}, ${st.count} laps${st.bestMs !== null ? `, best ${formatLap(st.bestMs, dec)}` : ''}. Open the review.`);
  b.addEventListener('click', () => { if (!active) openReview(s); });
  b.disabled = active;
  return b;
}

function loneCard(r) {
  const b = h('button', 'card hs-card');
  b.type = 'button';
  const laps = r.log.events.filter((e) => e.type === 'lap').length;
  const lastMs = r.log.events.length ? r.log.events[r.log.events.length - 1].ms : 0;
  const top = h('span', 'hs-top');
  const left = h('span', 'hs-left');
  left.append(h('b', null, when(Date.parse(r.startedAt))),
    h('small', null, `Record + time · ${r.parts.length} ${r.parts.length === 1 ? 'part' : 'parts'} · ${formatDuration(lastMs)}${laps ? ` · ${laps} laps` : ''}`));
  top.append(left);
  b.append(top);
  b.addEventListener('click', () => openRecordingsFromSessions());
  return b;
}

// ---------- one session ----------
let cameFrom = null; // openSessionReview's `from`
let review = null; // { s, pics: Map key -> picture, rec }

async function openReview(s) {
  review = { s, pics: new Map(), rec: matchRecording(s, all.recs) };
  els.rvMoreRow.hidden = true;
  els.rvMore.setAttribute('aria-expanded', 'false');
  els.rvSend.className = 'btn main send';
  els.rvNote.className = 'note'; els.rvNote.hidden = true;
  showReviewTab('laps');
  renderReview();
  ctx.showPage('review');
  els.reviewPage.scrollTop = 0;
  let pics = new Map();
  try { pics = await store.listFinishes(s.id); } catch { /* no pictures */ }
  // Pictures still only in memory (the session just timed, storage full).
  for (const [k, f] of ctx.livePictures(s) || []) if (!pics.has(k)) pics.set(k, f);
  if (review?.s !== s) return;
  review.pics = pics;
  renderReview();
  renderVideoTab();
}
function closeReview() {
  freeThumbs();
  cameFrom = null;
  els.rvBack.lastChild.textContent = 'Sessions';
  review = null;
  if (els.lapView.open) els.lapView.close();
}

/** Redraws the review when it shows session s (or any, without s). */
export function refreshReview(s = null) {
  if (review && !els.reviewPage.hidden && (!s || review.s === s)) renderReview();
  if (lv && els.lapView.open && (!s || lv.s === s)) renderLap();
}

function showReviewTab(t) {
  for (const b of els.rvTabs.children) b.setAttribute('aria-selected', String(b.dataset.t === t));
  els.rvLaps.hidden = t !== 'laps';
  els.rvRiders.hidden = t !== 'riders';
  els.rvVideo.hidden = t !== 'video';
  if (t === 'video') renderVideoTab();
}

function stat(v, label) { const d = h('div', 'rv-stat'); d.append(h('b', null, v), h('span', null, label)); return d; }

function renderReview() {
  if (!review) return;
  const { s, pics, rec } = review;
  const dec = ctx.decimals();
  const st = sessionStats(s);
  const keys = [0, ...s.laps.map((l) => l.lap)];
  els.rvTitle.textContent = when(startOf(s));
  els.rvSub.textContent = nameOf(s);
  els.rvStats.replaceChildren(
    Object.assign(stat(st.bestMs !== null ? formatLap(st.bestMs, dec) : '–', 'Best'), { className: 'rv-stat best' }),
    stat(st.avgMs !== null ? formatLap(st.avgMs, dec) : '–', 'Average'),
    stat(String(st.count), 'Laps'),
    stat(formatDuration(st.durationMs), 'Time'),
  );
  const hasTgt = s.laps.some((l) => l.tgt);
  els.rvChartBox.hidden = s.laps.length < 2;
  els.rvChart.replaceChildren(...bars(s, { max: Infinity, onPick: (k) => openLap(k) }).children);
  els.rvChartNote.textContent = `Tap a bar to open that lap${hasTgt ? ' · colours: green on target, orange slow, red very slow, violet fast, cyan best' : ' · cyan = best lap'}`;
  els.rvWarn.hidden = !!s.endedAt || s.id === ctx.sessionId();
  if (!els.rvWarn.hidden) els.rvWarn.replaceChildren(...warnP('Stopped unexpectedly. The laps up to then are here.').childNodes);

  // Riders still to check: one banner above the tabs.
  const waiting = ctx.ridersWaiting(s);
  const d = s.riders ? sessionRiders(s, ctx.book()) : null;
  const names = d ? d.unnamed : [], asks = d ? d.checks.map((c) => d.byId.get(c.id)) : [];
  els.rvCheck.hidden = !d || (!d.lapsToCheck.length && !names.length && !asks.length);
  if (!els.rvCheck.hidden) {
    const L = d.lapsToCheck.length, N = names.length;
    els.rvCheckTitle.textContent = [asks.length ? `${asks.length} ${asks.length === 1 ? 'rider' : 'riders'} to check` : '', L ? `${L} ${L === 1 ? 'lap' : 'laps'} to check` : '', N && !asks.length ? `${N} ${N === 1 ? 'rider needs' : 'riders need'} a name` : ''].filter(Boolean).join(' · ');
    const list = (rs) => rs.slice(0, 4).map((r) => r.name).join(', ') + (rs.length > 4 ? '…' : '');
    els.rvCheckSub.textContent = asks.length ? list(asks) : L ? `Who led ${d.lapsToCheck.slice(0, 4).map((k) => (k === 0 ? t('the start') : t(`lap ${k}`))).join(', ')}${L > 4 ? '…' : ''} is a guess`
      : list(names);
  }

  // Laps, in their workout blocks.
  els.rvRidersTabBtn.hidden = !s.riders && !waiting;
  if (els.rvRidersTabBtn.hidden && !els.rvRiders.hidden) showReviewTab('laps');
  els.rvRidersTabBtn.textContent = d ? `Riders (${d.main.length})` : 'Riders';
  els.rvVideoTabBtn.textContent = rec ? 'Video ▶' : 'Video';
  const n = keys.filter((k) => pics.has(k)).length;
  els.rvHint.textContent = n ? `Tap a lap for its photo-finish${rec && rec.where !== 'phone' ? ', the video' : ''} and who led it.`
    : 'Tap a lap to see it. No photo-finish pictures were saved with this session.';
  freeThumbs();
  const rows = [lapRow(s, 0, null, pics, rec)];
  for (const g of lapGroups(s)) {
    if (g.label) rows.push(h('h3', `rv-block${g.rest ? ' rest' : ''}`, g.label));
    for (const l of g.laps) rows.push(lapRow(s, l.lap, l, pics, rec, st.bestMs));
  }
  els.rvLapList.replaceChildren(...rows);

  // Riders tab: the session's riders; each opens the rider editor. Who led each lap is in the Laps tab.
  els.rvRidersText.textContent = d ? 'Everyone the app saw in this session. Tap a rider to name them, join them with someone, or fix their pictures. Fixes go with Send to Pacemaker.'
    : waiting ? 'Looking at the riders…' : '';
  els.rvRidersSave.hidden = !s.riders;
  els.rvRiderList.replaceChildren(...(d ? riderList(d, (id) => ctx.openRiders(s, null, id), riderState, () => renderReview()) : []));

  // Send and more.
  els.rvOpenPm.hidden = !s.sent?.web;
  els.rvDelVideo.hidden = !rec || rec.where === 'phone';
  if (s.sent?.web) els.rvOpenPm.href = s.sent.web;
  els.rvSend.hidden = !s.laps.length;
  const changed = changedSinceSent(s);
  const btn = els.rvSend;
  if (btn.classList.contains('busy') || (btn.classList.contains('done') && !changed)) return;
  btn.className = `btn main${s.sentAt && !changed ? ' ghost' : ' send'}`;
  btn.textContent = !s.sentAt ? 'Send to Pacemaker' : changed ? 'Send the changes' : 'Send again';
  if (changed) setNote(els.rvNote, 'Riders changed since this was sent.');
  else if (!els.rvNote.classList.contains('err')) els.rvNote.hidden = true;
}

function deltaText(l) {
  if (!l?.tgt) return null;
  const d = Math.round((l.ms - l.tgt) / 100) / 10; // to the tenth shown: no "−0.0"
  return d === 0 ? '0.0' : `${d > 0 ? '+' : '−'}${Math.abs(d).toFixed(1)}`;
}

// Small photo-finish pictures in the lap rows (object URLs, freed on redraw).
let thumbUrls = [];
function freeThumbs() {
  for (const u of thumbUrls) URL.revokeObjectURL(u);
  thumbUrls = [];
}

function lapRow(s, k, lap, pics, rec, bestMs = null) {
  const dec = ctx.decimals();
  const b = h('button', `rv-row${lap && lap.ms === bestMs && s.laps.length > 1 ? ' best' : ''}`);
  b.type = 'button';
  b.append(h('span', 'n', k === 0 ? 'Start' : String(k)), h('span', 't', lap ? formatLap(lap.ms, dec) : ''));
  const band = lap ? lapBand(lap.ms, lap.tgt, lap.tol) : null;
  b.append(h('span', `d ${band ? BAND_CLS[band] : ''}`, deltaText(lap) || ''));
  const who = h('span', 'who');
  const two = s.second?.laps?.find((l) => l.lap === k);
  if (two) who.append(h('span', null, `Second team ${formatLap(two.ms, dec)}`));
  const lead = leaderOf(s, k);
  if (lead) {
    if (lead.thumb) who.append(picture(lead.thumb, ''));
    who.append(h('span', null, lead.name));
    if (!lead.sure) { who.classList.add('unsure'); who.append(h('em', null, '?')); }
  }
  const ic = h('span', 'ic');
  const f = pics.get(k);
  if (f?.blob) {
    const u = URL.createObjectURL(f.blob);
    thumbUrls.push(u);
    const img = h('img', 'pf');
    img.src = u; img.alt = ''; img.loading = 'lazy';
    ic.append(img);
  }
  if (rec && videoAt(rec, k)) ic.append(h('i', 'vd', ''));
  b.append(who, ic);
  b.setAttribute('aria-label', `${k === 0 ? 'Start' : `Lap ${k}, ${lap ? formatLap(lap.ms, dec) : ''}`}${lead ? `, first ${lead.name}${lead.sure ? '' : ' (unsure)'}` : ''}. Open it.`);
  b.addEventListener('click', () => openLap(k));
  return b;
}

async function renderVideoTab() {
  if (!review) return;
  const { s, rec } = review;
  if (!rec) {
    els.rvVideoText.textContent = 'No video was recorded with this session. Turn on Record video in Ride settings to film the next one.';
    els.rvVideoFiles.replaceChildren();
    return;
  }
  const lastMs = rec.log.events.length ? rec.log.events[rec.log.events.length - 1].ms : 0;
  if (rec.where === 'phone') {
    const parts = rec.parts.filter((p) => p.bytes > 0 || p.file);
    els.rvVideoText.textContent = `Filmed by the app: ${parts.length} ${parts.length === 1 ? 'part' : 'parts'}, ${formatDuration(lastMs)}, in ${rec.folder || 'Movies/TrackTime'} on this phone (Gallery or Files): ${parts.map((p) => p.file).filter(Boolean).join(', ')}. Each lap shows where it is in the video.`;
    els.rvVideoFiles.replaceChildren();
    return;
  }
  els.rvVideoText.textContent = `${rec.parts.length} ${rec.parts.length === 1 ? 'part' : 'parts'} · ${formatDuration(lastMs)}. Tap a lap to watch its crossing, or save the files. Delete the video is under ⋯.`;
  els.rvVideoFiles.replaceChildren(textP('Loading…', 'meta'));
  const files = await sessionFiles(rec).catch(() => []);
  if (review?.s !== s) return;
  const out = [];
  for (const f of files.filter((x) => x.type.startsWith('video/'))) {
    const part = f.name.match(/part(\d+)/)?.[1];
    out.push(fileButton(`Save video${part ? ` part ${part}` : ''}`, formatBytes(f.size), [f]));
  }
  const logs = files.filter((f) => !f.type.startsWith('video/') && !f.name.includes('-finish-'));
  if (logs.length) out.push(fileButton('Save log, events and setup photo', formatBytes(logs.reduce((n, f) => n + f.size, 0)), logs));
  els.rvVideoFiles.replaceChildren(...out);
}

// What the app saw for one session's riders (each crossing's picture, colour
// and re-ID features, the app's guesses and the riders it knows), as a file
// to check and re-tune the matching on a computer.
function saveRiderData(s) {
  const r3 = (x) => Math.round(x * 1000) / 1000;
  const text = JSON.stringify({
    kind: 'tracktime-riders', v: 1, savedAt: new Date().toISOString(),
    session: s, book: ctx.riderBook?.() ?? null,
  }, (k, v) => (ArrayBuffer.isView(v) ? Array.from(v, r3) : v));
  const d = new Date(startOf(s) ?? Date.now());
  const p = (n) => String(n).padStart(2, '0');
  const name = `tracktime-riders-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}.json`;
  shareOrDownload(new File([text], name, { type: 'application/json' }));
}

// ---------- one lap ----------
let lv = null;            // { s, key, pics, rec }
let pfUrl = null;         // object URL of the picture shown
const partUrls = new Map(); // part number -> object URL (this review)
let partShown = null;
let clipEnd = null;

function initLapView() {
  els.lvPrev.addEventListener('click', () => stepLap(-1));
  els.lvNext.addEventListener('click', () => stepLap(1));
  els.lvPfBtn.addEventListener('click', () => { if (lv && lv.pics.has(lv.key)) ctx.openFinish(lv.s, lv.key, lv.pics); });
  const v = els.lvVideo;
  const step = (d) => { v.pause(); clipEnd = null; v.currentTime = Math.max(0, v.currentTime + d); };
  els.lvBack1.addEventListener('click', () => step(-1 / 30));
  els.lvFwd1.addEventListener('click', () => step(1 / 30));
  els.lvReplay.addEventListener('click', () => playClip());
  els.lvSlow.addEventListener('click', () => {
    const slow = els.lvSlow.getAttribute('aria-pressed') !== 'true';
    els.lvSlow.setAttribute('aria-pressed', String(slow));
    v.playbackRate = slow ? 0.25 : 1;
  });
  v.addEventListener('timeupdate', () => { if (clipEnd !== null && v.currentTime >= clipEnd) { v.pause(); clipEnd = null; } });
  v.addEventListener('click', () => (v.paused ? v.play().catch(() => {}) : v.pause()));
  els.lapView.addEventListener('close', () => {
    v.pause();
    if (pfUrl) { URL.revokeObjectURL(pfUrl); pfUrl = null; }
    lv = null;
  });
  // A new review frees the last one's video parts.
  els.reviewPage.addEventListener('tt-leave', freeParts);
}
function freeParts() {
  els.lvVideo.removeAttribute('src');
  els.lvVideo.load();
  for (const u of partUrls.values()) URL.revokeObjectURL(u);
  partUrls.clear();
  partShown = null;
}

function openLap(key) {
  if (!review) return;
  if (lv?.s !== review.s) freeParts();
  lv = { s: review.s, key, pics: review.pics, rec: review.rec };
  renderLap();
  if (!els.lapView.open) els.lapView.showModal();
}
function stepLap(d) {
  if (!lv) return;
  const keys = [0, ...lv.s.laps.map((l) => l.lap)];
  const i = keys.indexOf(lv.key) + d;
  if (i < 0 || i >= keys.length) return;
  lv.key = keys[i];
  renderLap();
}

function renderLap() {
  if (!lv) return;
  const { s, key, pics, rec } = lv;
  const keys = [0, ...s.laps.map((l) => l.lap)];
  const i = keys.indexOf(key);
  els.lvPrev.disabled = i <= 0;
  els.lvNext.disabled = i >= keys.length - 1;
  const lap = s.laps.find((l) => l.lap === key);
  const g = lap && Number.isInteger(lap.iv) ? ` · Block ${lap.iv + 1}` : '';
  els.lvSub.textContent = key === 0 ? 'Start · first crossing' : `Lap ${key} of ${s.laps.length}${g}`;
  els.lvTime.textContent = lap ? formatLap(lap.ms, 2) : 'Clock started';
  const band = lap ? lapBand(lap.ms, lap.tgt, lap.tol) : null;
  els.lvDelta.textContent = deltaText(lap) || '';
  els.lvDelta.className = band ? BAND_CLS[band] : '';

  // Photo-finish
  const f = pics.get(key);
  if (pfUrl) { URL.revokeObjectURL(pfUrl); pfUrl = null; }
  els.lvPfBtn.hidden = !f;
  els.lvPfNone.hidden = !!f;
  if (f) { pfUrl = URL.createObjectURL(f.blob); els.lvPf.src = pfUrl; } else {
    els.lvPf.removeAttribute('src');
    els.lvPfNone.textContent = 'No photo-finish was saved for this crossing.';
  }

  // Video at the crossing
  const va = rec ? videoAt(rec, key) : null;
  const inBrowser = !!va && rec.where !== 'phone';
  els.lvVidHead.hidden = !va;
  els.lvVidBox.hidden = !inBrowser;
  els.lvVidTools.hidden = !inBrowser;
  els.lvVidNote.hidden = !va;
  if (va) {
    const at = `${Math.floor(va.sec / 60)}:${(va.sec % 60).toFixed(1).padStart(4, '0')}`;
    els.lvVidHead.textContent = `Video · part ${va.n} at ${at}`;
    els.lvVidNote.textContent = inBrowser ? 'Plays from 2 s before the line to 2 s after. Tap the picture to pause or play.'
      : `On this phone: ${rec.folder || 'Movies/TrackTime'}/${va.file || `part ${va.n}`}, at ${at}.`;
  }
  if (inBrowser) showClip(rec, va);
  else els.lvVideo.pause();

  // Who led
  const lead = leaderOf(s, key);
  els.lvWhoHead.hidden = !s.riders;
  els.lvWho.hidden = !s.riders;
  if (s.riders) {
    const row = [];
    if (lead?.thumb) row.push(picture(lead.thumb, ''));
    row.push(h('b', null, lead ? lead.name : s.riders.laps?.[key]?.leadAt === -1 ? "Don't know who led" : 'Nobody recognised'));
    if (lead && !lead.sure) row.push(h('em', null, '?'));
    const ch = h('button', 'btn sm ghost', 'Change');
    ch.type = 'button';
    ch.addEventListener('click', () => ctx.openRiders(s, key));
    row.push(ch);
    els.lvWho.replaceChildren(...row);
  }
}

async function showClip(rec, va) {
  const v = els.lvVideo;
  const want = `${rec.id}:${va.n}`;
  if (partShown !== want) {
    let url = partUrls.get(want);
    if (!url) {
      try {
        const blob = await store.partBlob(rec.id, va.n, rec.mimeType || 'video/mp4');
        if (!blob.size) throw new Error('empty');
        url = URL.createObjectURL(blob);
        partUrls.set(want, url);
      } catch {
        els.lvVidBox.hidden = true; els.lvVidTools.hidden = true;
        els.lvVidNote.textContent = 'This part of the video could not be read on this phone.';
        return;
      }
    }
    if (!lv || videoAt(lv.rec, lv.key)?.n !== va.n) return;
    partShown = want;
    v.src = url;
    await new Promise((r) => { v.addEventListener('loadedmetadata', r, { once: true }); v.addEventListener('error', r, { once: true }); });
  }
  if (!lv) return;
  v.playbackRate = els.lvSlow.getAttribute('aria-pressed') === 'true' ? 0.25 : 1;
  v.pause();
  clipEnd = null;
  v.currentTime = Math.max(0, va.sec);
}

function playClip() {
  if (!lv?.rec) return;
  const va = videoAt(lv.rec, lv.key);
  if (!va) return;
  const v = els.lvVideo;
  v.currentTime = Math.max(0, va.sec - 2);
  clipEnd = va.sec + 2;
  v.playbackRate = els.lvSlow.getAttribute('aria-pressed') === 'true' ? 0.25 : 1;
  v.play().catch(() => {});
}

