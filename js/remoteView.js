// Coach remote, the coach's phone: connect / remembered phones / live remote.
// What it shows comes from the tripod phone's state messages (js/remote.js);
// the workout block and lap colours are worked out here with the same engine.
import { shown, dateLocale } from './i18n.js';
import { RemoteClient } from './remote.js';
import { cleanCode, hostNow } from './remoteProto.js';
import { unrollWorkout } from './workout.js';
import { runWorkout, crossingEvents } from './workoutEngine.js';
import { renderStrip, renderIntervals, lapResults, profileSvg, workoutMeta, intervalLine } from './workoutView.js';
import { formatLap } from './detector.js';
import { bandTag, summarize } from './plan.js';

const $ = (id) => document.getElementById(id);
const IDS = ['remotePage', 'rcBack', 'rcHead', 'rcTitle', 'rcLive', 'rcLiveText', 'rcConnect', 'rcCode', 'rcName', 'rcPairBtn', 'rcPairNote', 'rcPairBack',
  'rcPick', 'rcHosts', 'rcAddBtn', 'rcMain', 'rcLost', 'rcLostTitle', 'rcLostSub', 'rcCam', 'rcCamName', 'rcCamInfo', 'rcCamSub', 'rcDim',
  'rcBoard', 'rcLast', 'rcTag', 'rcInfo', 'rcStrip', 'rcLaps', 'rcSummary', 'rcSumTitle', 'rcSumMeta', 'rcSumBest', 'rcSumAvg', 'rcSumThirdK', 'rcSumThird',
  'rcSumIntervals', 'rcWkCard', 'rcWkName', 'rcWkChange', 'rcWkMeta', 'rcWkChart', 'rcWkLine', 'rcSwitches', 'rcRecRow', 'rcRec', 'rcVoice', 'rcTeamsRow', 'rcTeams', 'rcHint',
  'rcSendBtn', 'rcSendLabel', 'rcSentLink', 'rcStartBtn', 'rcStartLabel', 'rcCtl', 'rcPause', 'rcPauseIcon', 'rcPauseLabel', 'rcSkip', 'rcSkipLabel',
  'rcMuteBtn', 'rcMuteIcon', 'rcMuteLabel', 'rcFinish', 'rcFinishLabel', 'rcStopBtn', 'rcStopLabel', 'rcOther'];
// renderStrip (js/workoutView.js) takes the strip's elements by their app names.
const STRIP = { wkHead: 'rcHeadB', wkMute: 'rcMute', wkSwatch: 'rcSwatch', wkWhere: 'rcWhere', wkTarget: 'rcTarget', wkTargetV: 'rcTargetV', wkTargetS: 'rcTargetS',
  wkLeft: 'rcLeft', wkLeftSub: 'rcLeftSub', wkTotal: 'rcTotal', wkNext: 'rcNext', wkProg: 'rcProg' };
const SAYS = { start: 'Start', stop: 'Stop', pause: 'Pause', resume: 'Resume', skip: 'Skip', mute: 'Mute', workout: 'Workout', voice: 'Voice', record: 'Record', send: 'Send', teams: 'Teams' };
const MODE = { off: 'Camera off', setup: 'Set up', learning: 'Keep the line clear', armed: 'Waiting for first rider', timing: 'Timing' };
const MAX_LAPS = 40;

// shown(): the page may show the text translated (js/i18n.js).
function setText(el, t) { if (el && el.textContent !== t && el.textContent !== shown(t)) el.textContent = t; }
function h(tag, cls, text) { const x = document.createElement(tag); if (cls) x.className = cls; if (text !== undefined) x.textContent = text; return x; }
const ago = (t) => {
  if (!t) return '';
  const d = new Date(t);
  return d.toDateString() === new Date().toDateString() ? `today ${d.toLocaleTimeString(dateLocale(), { hour: '2-digit', minute: '2-digit' })}` : d.toLocaleDateString(dateLocale(), { day: 'numeric', month: 'short' });
};

/**
 * ctx: { storage, showToast, arm, pickWorkout() (open the workout list), showModes() }
 */
export function initRemote(ctx) {
  const e = Object.fromEntries(IDS.map((id) => [id, $(id)]));
  const strip = Object.fromEntries(Object.entries(STRIP).map(([k, id]) => [k, $(id)]));
  let view = 'connect';
  let open = false;
  let pairing = false;
  let runCache = { key: null, run: null };
  const client = new RemoteClient({
    store: ctx.storage,
    brokers: ctx.brokers,
    onChange: () => schedule(),
    onLate: (l) => ctx.showToast(`${SAYS[l.type] || 'That'}: the camera phone didn't confirm. Try again.`, 'info'),
    onDone: (d) => {
      if (!d.ack.ok) ctx.showToast(d.ack.note || 'The camera phone could not do that.', 'info');
      else if (d.type === 'workout') ctx.showToast('Workout sent to the camera phone');
    },
  });
  let raf = 0;
  function schedule() { if (open && !raf) raf = requestAnimationFrame(() => { raf = 0; render(); }); }
  setInterval(() => { if (open) render(); }, 500);

  function show(v) { view = v; render(); }
  /** Opens the remote page; `code` from a QR link pairs straight away. */
  function openPage(code = null) {
    open = true;
    e.remotePage.hidden = false;
    client.start();
    if (!e.rcName.value) e.rcName.value = client.book.name;
    if (code) { e.rcCode.value = cleanCode(code); show('connect'); pair(); return; }
    if (client.current) { show('main'); return; }
    const hosts = client.book.hosts;
    const last = hosts.find((x) => x.id === client.book.last) || (hosts.length === 1 ? hosts[0] : null);
    if (last) { client.connect(last.id); show('main'); } else show(hosts.length ? 'pick' : 'connect');
  }
  function closePage() { open = false; e.remotePage.hidden = true; }
  function leave() { client.disconnect(); client.cancelPairing(); }

  async function pair() {
    const code = cleanCode(e.rcCode.value);
    e.rcCode.value = code;
    if (code.length < 6) { note('Type the 6 letters from the camera phone.', true); return; }
    pairing = true;
    note('Connecting…');
    render();
    try {
      const host = await client.pair(code, e.rcName.value);
      e.rcCode.value = '';
      note('');
      client.connect(host.id);
      ctx.showToast(`Connected to ${host.label || host.name}. Remembered for next time.`);
      show('main');
    } catch (err) {
      note(err?.message || 'Could not connect.', true);
    } finally { pairing = false; render(); }
  }
  function note(text, bad = false) {
    e.rcPairNote.hidden = !text;
    e.rcPairNote.textContent = text;
    e.rcPairNote.classList.toggle('err', bad);
  }

  e.rcPairBtn.addEventListener('click', pair);
  e.rcCode.addEventListener('input', () => { const c = cleanCode(e.rcCode.value); if (c !== e.rcCode.value) e.rcCode.value = c; });
  e.rcCode.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') pair(); });
  e.rcPairBack.addEventListener('click', () => { client.cancelPairing(); note(''); show('pick'); });
  e.rcAddBtn.addEventListener('click', () => show('connect'));
  e.rcOther.addEventListener('click', () => { client.disconnect(); show(client.book.hosts.length ? 'pick' : 'connect'); });
  e.rcBack.addEventListener('click', () => { leave(); ctx.showModes(); });
  e.rcWkChange.addEventListener('click', () => ctx.pickWorkout());
  e.rcRec.addEventListener('change', () => { client.send('record', { on: e.rcRec.checked }); });
  e.rcVoice.addEventListener('change', () => { client.send('voice', { coach: e.rcVoice.checked }); });
  e.rcTeams.addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-teams]');
    if (!b) return;
    const n = Number(b.dataset.teams);
    for (const x of e.rcTeams.querySelectorAll('button')) x.setAttribute('aria-pressed', String(x === b)); // shown at once, the tripod confirms
    client.send('teams', { n });
  });
  e.rcStartBtn.addEventListener('click', () => {
    const st = client.state()?.st;
    client.send('start', { record: !!(st?.recWanted && st.canRecord) });
  });
  e.rcPause.addEventListener('click', () => { const st = client.state()?.st; client.send(st?.wk?.paused ? 'resume' : 'pause'); });
  e.rcSkip.addEventListener('click', () => client.send('skip'));
  e.rcMuteBtn.addEventListener('click', () => { const st = client.state()?.st; client.send('mute', { on: !st?.wk?.muted }); });
  const twoTaps = (btn, label, armedText, type) => btn.addEventListener('click', () => {
    const second = ctx.arm(btn, () => { btn.classList.add('armed'); setText(label, armedText); }, () => { btn.classList.remove('armed'); render(); });
    if (!second) return;
    btn.classList.remove('armed');
    client.send(type);
  });
  twoTaps(e.rcFinish, e.rcFinishLabel, 'Tap again', 'stop');
  twoTaps(e.rcStopBtn, e.rcStopLabel, 'Tap again to stop', 'stop');
  e.rcSendBtn.addEventListener('click', () => client.send('send'));

  // ----- remembered camera phones -----
  function renderHosts() {
    const rows = client.book.hosts.map((x) => {
      const row = h('div', 'row');
      const lbl = h('span', 'lbl');
      const on = client.online(x.id);
      const st = client.state(x.id)?.st;
      lbl.append(h('b', null, x.label || x.name), h('small', null, on ? `Online now · ${MODE[st?.mode] || ''}` : `Offline${x.last ? ` · last ${ago(x.last)}` : ''}`));
      const go = h('button', `btn sm ${on ? 'primary' : 'ghost'}`, 'Connect');
      go.type = 'button';
      go.addEventListener('click', () => { client.connect(x.id); show('main'); });
      const del = h('button', 'btn sm ghost', 'Forget');
      del.type = 'button';
      del.addEventListener('click', () => {
        const second = ctx.arm(del, () => { del.textContent = 'Tap again'; del.classList.add('armed'); }, () => { del.textContent = 'Forget'; del.classList.remove('armed'); });
        if (second) client.forgetHost(x.id);
      });
      row.append(lbl, go, del);
      return row;
    });
    if (!rows.length) rows.push(h('div', 'row', 'None yet.'));
    // Rebuilt only when what it shows changed, so a tap never lands on a replaced button.
    const key = JSON.stringify(client.book.hosts.map((x) => [x.id, x.label || x.name, client.online(x.id), client.state(x.id)?.st?.mode, x.last]));
    if (e.rcHosts.dataset.key !== key) { e.rcHosts.dataset.key = key; e.rcHosts.replaceChildren(...rows); }
  }

  // ----- the live remote -----
  function runOf(def) {
    const key = JSON.stringify(def);
    if (runCache.key !== key) runCache = { key, run: unrollWorkout(def) };
    return runCache.run;
  }
  function busy(btn, type, label, labelEl) {
    const w = client.waiting(type);
    btn.classList.toggle('busy', w);
    if (labelEl) setText(labelEl, w ? 'Sending…' : label);
    return w;
  }
  function render() {
    if (!open) return;
    e.rcConnect.hidden = view !== 'connect';
    e.rcPick.hidden = view !== 'pick';
    e.rcMain.hidden = view !== 'main';
    e.rcPairBtn.disabled = pairing;
    setText(e.rcPairBtn, pairing ? 'Connecting…' : 'Connect');
    e.rcPairBack.hidden = !client.book.hosts.length;
    if (view === 'pick') renderHosts();
    if (view !== 'main') { head('Remote', null); return; }
    const host = client.host();
    if (!host) { show(client.book.hosts.length ? 'pick' : 'connect'); return; }
    const k = client.state();
    const live = client.online();
    setText(e.rcCamName, host.label || host.name);
    if (!k) {
      head('Remote', 'wait', 'Connecting');
      setText(e.rcCamInfo, '');
      setText(e.rcCamSub, `Connecting to ${host.label || host.name}… Make sure TrackTime is open on it.`);
      e.rcLost.hidden = true;
      e.rcDim.hidden = true;
      return;
    }
    e.rcDim.hidden = false;
    const st = k.st;
    const silent = Math.round((Date.now() - k.receivedAt) / 1000);
    e.rcLost.hidden = live;
    if (!live) {
      setText(e.rcLostTitle, `No news from the camera phone for ${silent} s`);
      setText(e.rcLostSub, st.active ? 'Timing carries on there. Reconnecting… Buttons come back when it answers.' : 'Reconnecting… Is TrackTime still open on it?');
    }
    e.rcDim.classList.toggle('dim', !live);
    e.rcDim.inert = !live;
    setText(e.rcCamInfo, [MODE[st.mode], st.fps ? `${st.fps} fps` : '', st.battery ? `${st.battery}%` : ''].filter(Boolean).join(' · '));
    setText(e.rcCamSub, [st.mode === 'off' ? 'Camera off' : 'Line set', st.voiceCoach ? 'Coach voice' : 'Phone voice', st.board ? 'Time board connected' : '', st.rec ? 'Recording' : ''].filter(Boolean).join(' · '));

    const laps = k.laps || [];
    const dec = st.decimals === 2 ? 2 : 1;
    let snap = null, run = null, results = [];
    if (st.wk?.def) {
      run = runOf(st.wk.def);
      const events = (st.wk.taps || []).concat(crossingEvents({ startTime: st.startTime ?? null, laps, restarts: st.restarts || [] }));
      snap = runWorkout(run, events, st.wk.live ? hostNow(k, Date.now()) : null);
      results = lapResults(snap, laps);
    }
    const active = !!st.active;
    const summary = !active && laps.length > 0 && st.ended;
    const paused = !!st.wk?.paused;
    if (!live) head('Remote', 'lost', 'No signal');
    else if (active) head(st.wk ? (paused ? 'Paused' : 'Workout') : MODE[st.mode], st.wk && paused ? 'paused' : 'timing', 'Live');
    else head(st.mode === 'off' ? 'Remote · camera off' : summary ? 'Remote · stopped' : 'Remote · ready', null, 'Live');

    // Last lap, lap list
    e.rcBoard.hidden = !(active || summary);
    renderBoard(laps, results, dec, st, !!st.wk);
    e.rcLaps.hidden = !(active || summary) || !laps.length;
    renderLaps(laps, results, dec);
    e.rcStrip.hidden = !(active && snap);
    if (active && snap) renderStrip(strip, snap, run, { muted: !!st.wk.muted });

    // Summary
    e.rcSummary.hidden = !summary;
    if (summary) {
      const s = summarize(laps, results);
      const total = laps.reduce((n, l) => n + l.ms, 0);
      setText(e.rcSumTitle, st.wk?.def?.name || 'This session');
      setText(e.rcSumMeta, `${s.count} ${s.count === 1 ? 'lap' : 'laps'} · ${clock(total)}`);
      setText(e.rcSumBest, s.best === null ? '–' : formatLap(s.best, dec));
      setText(e.rcSumAvg, s.average === null ? '–' : formatLap(s.average, dec));
      setText(e.rcSumThirdK, s.onTarget ? 'On target' : 'Laps');
      setText(e.rcSumThird, s.onTarget ? `${s.onTarget.good} / ${s.onTarget.of}` : String(s.count));
      e.rcSumIntervals.hidden = !snap;
      if (snap) {
        const key = JSON.stringify([snap.intervals.map((x) => x.status), laps.length]);
        if (e.rcSumIntervals.dataset.key !== key) { e.rcSumIntervals.dataset.key = key; renderIntervals(e.rcSumIntervals, snap, run); }
      }
    }

    // Ready: workout card, switches, Start
    const ready = !active;
    e.rcWkCard.hidden = !ready;
    if (ready) renderPick(st.pick);
    e.rcSwitches.hidden = !ready || summary;
    if (!client.waiting('record')) e.rcRec.checked = !!st.recWanted;
    if (!client.waiting('voice')) e.rcVoice.checked = !!st.voiceCoach;
    e.rcTeamsRow.hidden = !Number.isFinite(st.teams); // an older tripod app does not say
    if (!client.waiting('teams') && Number.isFinite(st.teams)) {
      for (const x of e.rcTeams.querySelectorAll('button')) x.setAttribute('aria-pressed', String(Number(x.dataset.teams) === st.teams));
    }
    e.rcRecRow.hidden = !st.canRecord;
    e.rcHint.hidden = !(ready && st.mode !== 'setup');
    setText(e.rcHint, st.mode === 'off' ? 'Next on the tripod phone: Turn on camera and drag the two rings onto the line. Set up needs hands at the phone; everything after that can be done from here.' : '');
    e.rcStartBtn.hidden = !ready;
    e.rcStartBtn.disabled = st.mode !== 'setup';
    busy(e.rcStartBtn, 'start', summary ? 'Start again' : st.recWanted && st.canRecord ? 'Start + record' : 'Start timing', e.rcStartLabel);
    e.rcSendBtn.hidden = !(summary && st.canSend);
    if (summary && st.canSend) {
      const label = st.sent ? 'Sent to Pacemaker' : 'Send to Pacemaker';
      busy(e.rcSendBtn, 'send', label, e.rcSendLabel);
    }
    e.rcSentLink.hidden = !(summary && st.sent?.web);
    if (st.sent?.web && e.rcSentLink.href !== st.sent.web) e.rcSentLink.href = st.sent.web;

    // Running: controls
    e.rcCtl.hidden = !(active && st.wk?.live);
    e.rcStopBtn.hidden = !(active && !st.wk?.live);
    if (active && st.wk?.live) {
      e.rcPause.classList.toggle('on', paused);
      e.rcPauseIcon.setAttribute('href', paused ? '#i-play' : '#i-pause');
      const pw = client.waiting('pause') || client.waiting('resume');
      e.rcPause.classList.toggle('busy', pw);
      setText(e.rcPauseLabel, pw ? 'Sending…' : paused ? 'Resume' : 'Pause');
      const lastBlock = snap && snap.interval.index >= snap.interval.total - 1;
      e.rcSkip.disabled = paused || !snap || snap.state !== 'running' || lastBlock || snap.interval.skipRequested;
      busy(e.rcSkip, 'skip', snap?.interval.skipRequested ? 'Skipping' : 'Skip block', e.rcSkipLabel);
      e.rcMuteBtn.classList.toggle('on', !!st.wk.muted);
      e.rcMuteIcon.setAttribute('href', st.wk.muted ? '#i-mute' : '#i-speaker');
      busy(e.rcMuteBtn, 'mute', st.wk.muted ? 'Unmute' : 'Mute', e.rcMuteLabel);
      if (!e.rcFinish._armTimer) busy(e.rcFinish, 'stop', 'Finish', e.rcFinishLabel);
    }
    if (active && !st.wk?.live && !e.rcStopBtn._armTimer) busy(e.rcStopBtn, 'stop', st.rec ? 'Stop recording' : 'Stop', e.rcStopLabel);
  }

  function head(label, kind, liveText = '') {
    setText(e.rcTitle, label);
    const cls = `status rc-head${kind === 'timing' ? ' st-timing' : kind === 'paused' ? ' st-paused' : ''}`;
    if (e.rcHead.className !== cls) e.rcHead.className = cls;
    e.rcLive.hidden = !liveText;
    e.rcLive.className = `rc-live${kind === 'lost' || kind === 'wait' ? ' warn' : ''}`;
    setText(e.rcLiveText, liveText);
  }
  function renderBoard(laps, results, dec, st, isWk) {
    if (!laps.length) {
      e.rcLast.className = `lastlap empty${dec === 2 ? ' dp2' : ''}`;
      setText(e.rcLast, '--.-');
      e.rcTag.hidden = true;
      setText(e.rcInfo, st.startTime != null ? 'Clock started' : st.mode === 'learning' ? 'Learning the empty line…' : st.mode === 'armed' ? 'The first crossing starts the clock.' : '');
      return;
    }
    const last = laps[laps.length - 1];
    const best = Math.min(...laps.map((l) => l.ms));
    const r = results[laps.length - 1];
    const cls = `lastlap${dec === 2 ? ' dp2' : ''}${r?.band ? ` b-${r.band}` : ''}`;
    if (e.rcLast.className !== cls) e.rcLast.className = cls;
    setText(e.rcLast, formatLap(last.ms, dec));
    let tag = bandTag(r, dec);
    if (!tag && !isWk && laps.length > 1 && last.ms === best) tag = { band: 'best', text: 'New best' };
    e.rcTag.hidden = !tag;
    if (tag) { e.rcTag.className = `tag b-${tag.band}`; setText(e.rcTag, tag.text); }
    setText(e.rcInfo, `Lap ${last.lap} · best ${formatLap(best, dec)}`);
  }
  function renderLaps(laps, results, dec) {
    const best = laps.length ? Math.min(...laps.map((l) => l.ms)) : null;
    const key = JSON.stringify([laps.length, laps.length ? laps[laps.length - 1].ms : 0, results.map((r) => r.band).join(), dec, best]);
    if (e.rcLaps.dataset.key === key) return;
    e.rcLaps.dataset.key = key;
    e.rcLaps.replaceChildren(...laps.slice(-MAX_LAPS).reverse().map((l) => {
      const r = results[l.lap - 1];
      const li = h('li', 'rc-lap');
      const prev = laps[l.lap - 2];
      const gap = r?.gap !== null && r?.gap !== undefined ? r.gap : prev ? (l.ms - prev.ms) / 1000 : null;
      const d = gap === null ? '' : `${gap > 0 ? '+' : gap < 0 ? '−' : '±'}${Math.abs(gap).toFixed(1)}`;
      li.append(h('span', 'n', String(l.lap)), h('span', `v${r?.band ? ` c-${r.band}` : ''}`, formatLap(l.ms, dec)), h('span', 'd', d), h('span', 'b', l.ms === best && laps.length > 1 ? 'Best' : ''));
      return li;
    }));
  }
  function renderPick(pick) {
    const def = pick?.def || null;
    const key = JSON.stringify([pick?.label, def]);
    if (e.rcWkCard.dataset.key === key) return;
    e.rcWkCard.dataset.key = key;
    setText(e.rcWkName, def ? (pick.label || def.name).replace(' (from the coach)', '') : 'Free riding');
    setText(e.rcWkMeta, def ? workoutMeta(def) : 'Lap times only, no plan');
    e.rcWkChart.innerHTML = def ? profileSvg(def, 40) : '';
    setText(e.rcWkLine, def ? def.intervals.map((x) => (x.kind === 'set' ? `${x.times}× (${x.intervals.length} blocks)` : intervalLine(x))).join(' · ') : '');
  }

  return {
    open: openPage,
    close: closePage,
    leave,
    isOpen: () => open,
    /** The workout picked on this phone goes to the camera phone (null: Free riding). */
    sendWorkout(def) {
      if (!client.current) { ctx.showToast('Not connected to a camera phone.', 'info'); return false; }
      if (client.send('workout', { def: def ?? null }) === null) { ctx.showToast('The camera phone is not answering. Try again in a moment.', 'info'); return false; }
      return true;
    },
    client,
  };
}

function clock(ms) {
  const s = Math.round(ms / 1000);
  const m = Math.floor(s / 60);
  return m >= 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${m}:${String(s % 60).padStart(2, '0')}`;
}
