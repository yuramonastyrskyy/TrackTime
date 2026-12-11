// Workouts on screen: the Workout card in Set up, the workout list, the
// opening page (every workout + Free riding), the Pacemaker-style builder
// (blocks, rests, repeats, drag to reorder) with Ride / Save / Save as new,
// the running workout strip and controls, Edit last lap, and the intervals in
// the summary. The rules live in js/workout.js and
// js/workoutEngine.js; app.js keeps the events and calls render().
//
// The builder works like Pacemaker's track builder (docs/workouts.md):
// a block has a length (min or laps), where (3 lines) and a lap time: one time
// = Hold (± tolerance, 0.3 s by default), two with a dash = Between, two with
// the gold arrow = Build up. Rests have a length only. A repeat holds blocks
// ridden 2–20 times.

import { shown } from './i18n.js';
import {
  TRACK_POSITIONS, DEFAULT_TOLERANCE_MS, parseWorkout, unrollWorkout, estimate, kmh, shorthand,
  formatTenths, positionLabel, positionById, goalMiddleMs, MAX_LAPS, SET_TIMES, SET_MAX_BLOCKS,
} from './workout.js';
import {
  loadBook, saveBook, selectedPreset, getPreset, createPreset, overwritePreset, renamePreset,
  duplicatePreset, deletePreset, selectPreset, movePreset, sessionCopy, isChanged,
} from './presets.js';

const $ = (id) => document.getElementById(id);
const h = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined && text !== null) e.textContent = text;
  return e;
};
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** "28m" / "1h 05m" as Pacemaker shows a length. */
export function durText(ms) {
  const m = Math.round(ms / 60000);
  return m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m` : `${m}m`;
}
/** "9:58" for ms left. */
const clock = (ms) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const hh = Math.floor(s / 3600), mm = Math.floor((s % 3600) / 60), ss = s % 60;
  return hh ? `${hh}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}` : `${mm}:${String(ss).padStart(2, '0')}`;
};
const sec = (ms) => (ms / 1000).toFixed(1);
const secTrim = (ms) => { const t = ms / 1000; return Number.isInteger(t * 10) ? t.toFixed(1) : String(t); };

// ---------- builder form <-> workout ----------

const newRide = (from) => ({
  kind: 'ride', len: '10', unit: 'min', where: from?.where ?? 'corridor',
  mode: 'hold', a: from ? (from.mode !== 'hold' && from.b ? from.b : from.a) : '23.0', b: '', tol: sec(DEFAULT_TOLERANCE_MS),
  instruction: '', voice: {}, countdown: false, name: null,
});
const newRest = () => ({ kind: 'rest', len: '2', unit: 'min', instruction: '', voice: {} });

function formBlock(iv) {
  const len = iv.laps ? { len: String(iv.laps), unit: 'laps' } : { len: secTrim(iv.durationMs / 60), unit: 'min' };
  len.len = iv.laps ? String(iv.laps) : String(Math.round((iv.durationMs / 60000) * 10) / 10);
  if (iv.kind === 'rest') return { kind: 'rest', ...len, instruction: iv.instruction ?? '', voice: { ...iv.voice } };
  const f = { kind: 'ride', ...len, where: iv.position ?? 'corridor', mode: 'hold', a: '', b: '', tol: '', instruction: iv.instruction ?? '', voice: { ...iv.voice }, countdown: !!iv.countdown, name: iv.name ?? null };
  if (iv.type === 'progressive') Object.assign(f, { mode: 'build', a: secTrim(iv.fromMs), b: secTrim(iv.toMs) });
  else if (iv.rangeMs) Object.assign(f, { mode: 'range', a: secTrim(iv.rangeMs[0]), b: secTrim(iv.rangeMs[1]) });
  else if (iv.targetMs !== null) Object.assign(f, { a: secTrim(iv.targetMs), tol: iv.toleranceMs === null ? '' : secTrim(iv.toleranceMs) });
  return f;
}
export function toForm(workout) {
  return {
    name: workout?.name ?? '',
    voice: { ...(workout?.voice ?? {}) },
    steps: (workout?.intervals ?? []).map((st) => (st.kind === 'set'
      ? { kind: 'set', times: st.times, blocks: st.intervals.map(formBlock) }
      : formBlock(st))),
  };
}

const num = (s) => {
  const t = String(s ?? '').trim().replace(',', '.');
  return /^\d+(\.\d+)?$/.test(t) ? Number(t) : null;
};
const msOf = (s) => { const n = num(s); return n === null ? null : Math.round(n * 1000); };

/** One form block as a workout interval, or null when it is not complete. */
function blockToInterval(b) {
  const n = num(b.len);
  if (n === null || n <= 0) return null;
  const len = b.unit === 'laps' ? { laps: Math.round(n) } : { durationMs: Math.round(n * 600) * 100 };
  if (len.laps === 0) return null;
  const extra = { instruction: b.instruction?.trim() || null, voice: b.voice ?? {} };
  if (b.kind === 'rest') return { kind: 'rest', ...len, ...extra };
  const a = msOf(b.a), bb = msOf(b.b);
  if (a === null) return null;
  const iv = { kind: 'ride', ...len, ...extra, position: b.where, countdown: !!b.countdown, name: b.name ?? null };
  if (b.mode === 'range' || b.mode === 'build') {
    if (bb === null || bb === a) return null;
    if (b.mode === 'build') Object.assign(iv, { type: 'progressive', fromMs: a, toMs: bb });
    else Object.assign(iv, { type: 'steady', rangeMs: [a, bb] });
  } else {
    const tol = String(b.tol ?? '').trim() === '' ? null : msOf(b.tol);
    Object.assign(iv, { type: 'steady', targetMs: a, toleranceMs: tol });
  }
  return iv;
}

/** Why a form block can't be ridden yet, in words. */
function blockError(b, n) {
  const len = num(b.len);
  if (len === null || len <= 0 || (b.unit === 'laps' && Math.round(len) === 0)) return `${b.kind === 'rest' ? 'The rest' : `Block ${n}`} needs a length.`;
  if (msOf(b.a) === null) return `Block ${n} needs a lap time.`;
  return `Block ${n}: ${b.mode === 'build' ? 'a build-up' : 'a range'} needs two different lap times.`;
}

/**
 * The form as a workout. Returns { workout } or { error } with Pacemaker's
 * messages ("Block 3 needs a length and a lap time.").
 */
export function fromForm(form) {
  const intervals = [];
  let n = 0, ride = false;
  for (let s = 0; s < form.steps.length; s++) {
    const st = form.steps[s];
    if (st.kind === 'set') {
      const inner = [];
      let setRide = false;
      for (const b of st.blocks) {
        n++;
        const iv = blockToInterval(b);
        if (!iv) return { error: blockError(b, n) };
        if (iv.kind === 'ride') setRide = true;
        inner.push(iv);
      }
      if (!setRide) return { error: `Repeat ${s + 1} needs a block to ride.` };
      ride = true;
      intervals.push({ kind: 'set', times: st.times, intervals: inner });
    } else {
      n++;
      const iv = blockToInterval(st);
      if (!iv) return { error: blockError(st, n) };
      if (iv.kind === 'ride') ride = true;
      intervals.push(iv);
    }
  }
  if (!ride) return { error: 'Add at least one block to ride.' };
  const r = parseWorkout({ v: 1, name: form.name.trim() || 'Workout', voice: form.voice, intervals });
  if (r.error) return { error: r.error.replace(/^This workout has a problem in /, '').replace(/^block (\d+): (.*)$/, (_, k, why) => `Block ${k}: ${why}.`) };
  return r;
}

const WHERE_WORDS = { corridor: 'in the corridor', blue: 'below the blue line', above: 'above the blue line' };
/**
 * The block in one plain sentence, as [text, bold] parts:
 * "Ride **10 minutes in the corridor**, every lap **24.0 s**. The phone warns
 * when a lap is slower than 24.5 or faster than 23.5."
 */
export function blockSentence(b) {
  const n = num(b.len);
  const lenOk = n !== null && n > 0;
  const len = !lenOk ? '' : b.unit === 'laps'
    ? `${Math.round(n)} ${Math.round(n) === 1 ? 'lap' : 'laps'}`
    : `${n} ${n === 1 ? 'minute' : 'minutes'}`;
  if (b.kind === 'rest') {
    if (!lenOk) return [['Fill in how long the rest is.']];
    return [['Rest '], [len, true], ['. Lap times are still called; no target and no warnings.']];
  }
  const a = msOf(b.a), bb = msOf(b.b);
  if (!lenOk || a === null) return [['Fill in the length and a lap time.']];
  const head = [['Ride '], [`${len} ${WHERE_WORDS[b.where] ?? ''}`.trim(), true]];
  if (b.mode === 'range' || b.mode === 'build') {
    if (bb === null || bb === a) return [...head, ['. Fill in the second lap time.']];
    if (b.mode === 'build') {
      return [...head, [', building from '], [`${sec(a)} s`, true], [' to '], [`${sec(bb)} s`, true],
        [' a lap. Laps are coloured against the moving target, with no spoken warnings.']];
    }
    const lo = Math.min(a, bb), hi = Math.max(a, bb);
    return [...head, [', every lap between '], [`${sec(lo)} and ${sec(hi)} s`, true], [b.voice?.deviation === false ? '. No pace warnings.' : '. The phone warns outside that.']];
  }
  const tol = String(b.tol ?? '').trim() === '' ? null : msOf(b.tol);
  const warn = tol === null || tol === 0 || b.voice?.deviation === false ? ' No pace warnings.' : ` The phone warns when a lap is slower than ${sec(a + tol)} or faster than ${sec(a - tol)}.`;
  return [...head, [', every lap '], [`${sec(a)} s`, true], [`.${warn}`]];
}
// Bold parts don't break inside ("24.0 s" stays on one line).
const sayHtml = (parts) => parts.map(([t, bold]) => (bold ? `<b>${esc(t).replace(/ (s|laps?|minutes?)$/, '&nbsp;$1')}</b>` : esc(t))).join('');
/** km/h beside the lap times ("37.6 km/h", "37.6 → 42.0 km/h"). */
function speedText(b) {
  const k = (ms) => { const v = ms === null ? null : kmh(ms, b.where); return v === null ? null : v.toFixed(1); };
  const a = k(msOf(b.a));
  if (a === null) return '';
  const two = b.mode === 'range' || b.mode === 'build' ? k(msOf(b.b)) : null;
  return two ? `${a} ${b.mode === 'build' ? '→' : '–'} ${two} km/h` : `${a} km/h`;
}

/** Profile chart, as in Pacemaker: width = share of the time, height = speed. */
export function profileSvg(workout, height = 56) {
  const W = 320, H = height;
  const ivs = unrollWorkout(workout).intervals;
  const lens = ivs.map((iv) => (iv.laps ? iv.laps * (goalMiddleMs(iv) ?? 30000) : iv.durationMs));
  const total = lens.reduce((a, b) => a + b, 0) || 1;
  const hOf = (ms) => Math.max(0, Math.min(1, (900000 / ms - 28) / 20)) * (H - 4) + 4;
  const col = { corridor: '#ff4d6a', blue: '#3d9bff', above: '#ffd21f' };
  let x = 0, out = '';
  ivs.forEach((iv, i) => {
    const w = (lens[i] / total) * W;
    const x0 = x.toFixed(1), x1 = (x + Math.max(1, w - 1.5)).toFixed(1);
    if (iv.kind === 'rest') out += `<rect x="${x0}" y="${H - 6}" width="${(x1 - x0).toFixed(1)}" height="6" fill="#6f849a"/>`;
    else {
      const c = col[iv.position] ?? '#9fb3c6';
      const a = hOf(iv.type === 'progressive' ? iv.fromMs : goalMiddleMs(iv) ?? 30000);
      const b = hOf(iv.type === 'progressive' ? iv.toMs : goalMiddleMs(iv) ?? 30000);
      out += `<polygon points="${x0},${H - a} ${x1},${H - b} ${x1},${H} ${x0},${H}" fill="${c}" opacity=".85"/>`;
    }
    x += w;
  });
  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">${out}</svg>`;
}

/** "3 blocks · about 25m · 62 laps". */
export function workoutMeta(workout) {
  const e = estimate(workout);
  const n = workout.intervals.length;
  return `${n} ${n === 1 ? 'block' : 'blocks'} · about ${durText(e.ms)} · ${e.laps} laps`;
}

/** "10 min · Corridor · 24.0 s" for one interval. */
export function intervalLine(iv) {
  const len = iv.laps ? `${iv.laps} ${iv.laps === 1 ? 'lap' : 'laps'}` : `${Math.round((iv.durationMs / 60000) * 10) / 10} min`;
  if (iv.kind === 'rest') return `${len} · Rest`;
  return [len, positionLabel(iv.position) || 'Anywhere', goalText(iv)].filter(Boolean).join(' · ');
}
function goalText(iv) {
  if (iv.type === 'progressive') return `${sec(iv.fromMs)} → ${sec(iv.toMs)} s`;
  if (iv.rangeMs) return `${sec(iv.rangeMs[0])}–${sec(iv.rangeMs[1])} s`;
  if (iv.targetMs !== null) return `${sec(iv.targetMs)} s${iv.toleranceMs !== null ? ` ±${sec(iv.toleranceMs)}` : ''}`;
  return '';
}

// ---------- the view ----------

/**
 * ctx: { showToast(text, kind), arm(btn, onArm, onDisarm) -> secondTap, disarm,
 *        canChange() -> false while timing, onChange() (selection changed),
 *        storage (localStorage or null) }
 */
export function initWorkouts(ctx) {
  const els = {
    card: $('wkCard'), cardName: $('wkCardName'), cardMeta: $('wkCardMeta'), cardChart: $('wkCardChart'), cardLine: $('wkCardLine'), cardChange: $('wkCardChange'),
    pick: $('wkPickBtn'),
    edit: $('wkEdit'), editName: $('wkName'), blocks: $('wkBlocks'), sumMeta: $('wkSumMeta'),
    sumChart: $('wkSumChart'), editErr: $('wkErr'), saveBtn: $('wkSaveBtn'), addRow: $('wkAddRow'), dragHint: $('wkDragHint'),
    rideBtn: $('wkRideBtn'), saveNewBtn: $('wkSaveNewBtn'), delBtn: $('wkDeleteBtn'), foot: $('wkFoot'),
    lapEdit: $('lapEdit'), lapEditTitle: $('lapEditTitle'), lapEditVal: $('lapEditVal'), lapEditWas: $('lapEditWas'), lapEditSave: $('lapEditSave'), lapEditUndo: $('lapEditUndo'),
    lapEditDown: $('lapEditDown'), lapEditUp: $('lapEditUp'),
  };
  // The list's job: 'manage' (the hub's Workouts page: add, edit, sort,
  // delete; picking is Group ride's), 'pick' (Group ride's step: Free riding
  // or a workout) or 'remote' (a tap opens the builder to send it).
  const listMode = () => ctx.listMode?.() ?? 'pick';
  const storage = ctx.storage ?? null;
  const memory = new Map();
  const store = storage ?? { getItem: (k) => memory.get(k) ?? null, setItem: (k, v) => memory.set(k, v) };
  let { book, note } = loadBook(store);
  if (note) ctx.showToast(note, 'info');
  const save = () => { if (!book.readOnly) saveBook(store, book); };

  // What the next Start rides: a session copy, or null (plain timing).
  // source: 'preset' (presetId), 'plan' (from a Pacemaker link), 'session' (edited for this session only)
  let current = null;
  let none = false; // "No workout" picked
  let plan = null;  // the Pacemaker plan as a workout, this visit only
  function refreshCurrent() {
    if (none) { current = null; return; }
    if (current && (current.source !== 'preset' || getPreset(book, current.presetId))) {
      if (current.source === 'preset' && current.presetId !== book.selectedId) current = null;
      else return;
    }
    const p = selectedPreset(book);
    current = p ? { def: sessionCopy(p), presetId: p.id, source: 'preset' } : null;
  }
  refreshCurrent();

  // ----- card in Set up -----
  function renderCard(show) {
    const def = current?.def;
    els.card.hidden = !show || !def;
    els.pick.hidden = !show || !!def;
    if (!def) return;
    els.cardName.textContent = def.name + (current.source === 'session' ? ' (changed for today)' : current.source === 'plan' ? ' (Pacemaker)' : current.source === 'remote' ? ' (from the coach)' : '');
    els.cardMeta.textContent = workoutMeta(def);
    els.cardChart.innerHTML = profileSvg(def, 40);
    els.cardLine.textContent = def.intervals.map((st) => (st.kind === 'set' ? `${st.times}× (${st.intervals.length} blocks)` : intervalLine(st))).join(' · ');
  }
  els.cardChange.addEventListener('click', () => ctx.onHome?.());
  els.pick.addEventListener('click', () => ctx.onHome?.());

  // ----- builder -----
  // editing: { preset } | { session } | { plan } | {} (new); manage: opened from
  // the Workouts page (no Ride button; Save goes back to the list; Delete).
  let form = null, editing = null;
  function openBuilder(what) {
    editing = what;
    const src = what.preset ?? what.def ?? null;
    form = src ? toForm(src) : { name: '', voice: {}, steps: [newRide()] };
    els.editName.value = form.name;
    els.editName.placeholder = src ? 'Workout name' : 'Name this workout';
    builderButtons();
    resetDelete();
    els.editErr.hidden = true;
    renderBlocks();
    renderSummary();
    els.edit.showModal();
  }
  function builderButtons() {
    const manage = !!editing.manage;
    els.rideBtn.hidden = manage;
    els.saveNewBtn.hidden = !editing.preset;
    els.delBtn.hidden = !(manage && editing.preset && !book.readOnly);
    els.foot.hidden = els.rideBtn.hidden && els.saveNewBtn.hidden && els.delBtn.hidden;
  }
  const resetDelete = () => { els.delBtn.classList.remove('armed'); els.delBtn.textContent = 'Delete this workout'; };
  els.delBtn.addEventListener('click', (e) => {
    e.preventDefault();
    const saved = savedOne();
    if (!saved) return;
    const second = ctx.arm(els.delBtn, () => { els.delBtn.classList.add('armed'); els.delBtn.textContent = 'Tap again to delete'; }, resetDelete);
    if (!second) return;
    const r = deletePreset(book, saved.id);
    if (r.error) { ctx.showToast(r.error, 'info'); return; }
    book = r.book; save(); refreshCurrent();
    els.edit.close();
    ctx.showToast(`Deleted: ${saved.name}`);
    ctx.onChange();
  });
  els.editName.addEventListener('input', () => { form.name = els.editName.value; });
  els.editName.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); els.editName.blur(); } });
  els.editName.addEventListener('focus', () => setTimeout(() => els.editName.select(), 0));

  // Block numbers count every block in builder order (a repeat's blocks once).
  function renderBlocks() {
    let n = 0;
    const nodes = [];
    form.steps.forEach((st, s) => {
      if (st.kind === 'set') {
        const frame = h('div', 'wk-rep');
        frame.dataset.step = String(s);
        const head = h('div', 'wk-rep-h');
        head.innerHTML = `<span class="wk-grip" data-drag="${s}" aria-label="Hold and drag to move">⠿</span><b>Repeat</b><small class="wk-rep-sub" data-repsub="${s}"></small>
          <span class="wk-step"><button type="button" data-act="times-" data-s="${s}" ${st.times <= SET_TIMES[0] ? 'disabled' : ''}>−</button><b>×${st.times}</b><button type="button" data-act="times+" data-s="${s}" ${st.times >= SET_TIMES[1] ? 'disabled' : ''}>+</button></span>
          <button type="button" class="wk-x" data-act="unset" data-s="${s}" aria-label="Remove the repeat (its blocks stay)">×</button>`;
        frame.append(head);
        st.blocks.forEach((b, k) => { n++; frame.append(blockCard(b, n, s, k)); });
        if (!st.blocks.length) frame.append(h('p', 'wk-hint', 'Drag blocks here or + block'));
        const plus = h('button', 'wk-link', '+ block');
        plus.type = 'button'; plus.dataset.act = 'setadd'; plus.dataset.s = String(s);
        if (st.blocks.length >= SET_MAX_BLOCKS) plus.disabled = true;
        frame.append(plus);
        nodes.push(frame);
      } else { n++; nodes.push(blockCard(st, n, s, null)); }
    });
    els.blocks.replaceChildren(...nodes);
    renderRepeatSubs();
  }
  const total = () => form.steps.reduce((k, st) => k + (st.kind === 'set' ? st.blocks.length : 1), 0);
  function blockCard(b, n, s, k) {
    const card = h('div', `wk-block${b.kind === 'rest' ? ' rest' : ''}`);
    const path = k === null ? `${s}` : `${s}.${k}`;
    card.dataset.path = path;
    const only = total() <= 1;
    const seg = (act, items, cur, label) => `<span class="wk-seg" role="group" aria-label="${label}">${items.map(([v, t]) => `<button type="button" data-act="${act}" data-v="${v}" data-p="${path}" class="${cur === v ? 'on' : ''}" aria-pressed="${cur === v}">${t}</button>`).join('')}</span>`;
    let html = `<div class="wk-bh"><span class="wk-grip" data-drag="${path}" aria-label="Hold and drag to move">⠿</span><b>${b.kind === 'rest' ? 'Rest' : `Block ${n}`}</b>
      ${only ? '' : `<button type="button" class="wk-x" data-act="remove" data-p="${path}" aria-label="Remove ${b.kind === 'rest' ? 'the rest' : `block ${n}`}">×</button>`}</div>
      <span class="wk-lbl">Length</span><div class="wk-lenrow">
      <label class="wk-num big"><input data-f="len" data-p="${path}" inputmode="decimal" enterkeyhint="done" value="${esc(b.len)}" aria-label="Length"></label>
      ${seg('unit', [['min', 'minutes'], ['laps', 'laps']], b.unit, 'Length in')}</div>`;
    if (b.kind === 'ride') {
      // Left to right from the bottom of the track: Corridor, Below blue, Above blue (Yuriy).
      html += `<span class="wk-lbl">Where</span><div class="wk-where">${[...TRACK_POSITIONS].reverse().map((p) => `<button type="button" class="wk-wb pos-${p.id}${b.where === p.id ? ' on' : ''}" data-act="where" data-v="${p.id}" data-p="${path}" aria-pressed="${b.where === p.id}"><i></i><span>${p.en}</span></button>`).join('')}</div>`;
      const mode = b.mode ?? 'hold';
      html += `<span class="wk-lbl">Lap time</span>${seg('mode', [['hold', 'Hold'], ['range', 'Range'], ['build', 'Build-up']], mode, 'Lap time')}
        <div class="wk-lt mode-${mode}">
        <label class="wk-num"><input data-f="a" data-p="${path}" inputmode="decimal" enterkeyhint="done" value="${esc(b.a)}" aria-label="${mode === 'build' ? 'Start lap time' : mode === 'range' ? 'Fastest lap time' : 'Lap time'}"><span>s</span></label>`;
      if (mode === 'hold') html += `<label class="wk-num tol"><span>±</span><input data-f="tol" data-p="${path}" inputmode="decimal" enterkeyhint="done" value="${esc(b.tol)}" placeholder="off" aria-label="Warn when a lap is off by more than (seconds, empty for no warnings)"><span>s</span></label>`;
      else html += `<span class="wk-to" aria-hidden="true">${mode === 'build' ? '→' : '–'}</span><label class="wk-num"><input data-f="b" data-p="${path}" inputmode="decimal" enterkeyhint="done" value="${esc(b.b)}" aria-label="${mode === 'build' ? 'End lap time' : 'Slowest lap time'}"><span>s</span></label>`;
      html += `<small class="wk-kmh" data-kmh="${path}"></small></div>`;
    }
    html += `<p class="wk-say" data-say="${path}"></p>`;
    const vOff = (f) => b.voice?.[f] === false;
    html += `<details class="wk-more"><summary>Voice and instruction<span>${b.countdown ? 'Countdown on' : b.instruction ? 'Custom' : 'Standard'} ›</span></summary>
      <label class="wk-sw-row"><span>Say the lap time</span><input type="checkbox" class="sw" data-v="lapTime" data-p="${path}" ${vOff('lapTime') ? '' : 'checked'}></label>
      ${b.kind === 'ride' ? `<label class="wk-sw-row"><span>Pace warnings</span><input type="checkbox" class="sw" data-v="deviation" data-p="${path}" ${vOff('deviation') ? '' : 'checked'}></label>` : ''}
      <label class="wk-sw-row"><span>Say the next block</span><input type="checkbox" class="sw" data-v="nextInterval" data-p="${path}" ${vOff('nextInterval') ? '' : 'checked'}></label>
      ${b.kind === 'ride' ? `<label class="wk-sw-row"><span>Countdown at the end</span><input type="checkbox" class="sw" data-f="countdown" data-p="${path}" ${b.countdown ? 'checked' : ''}></label>` : ''}
      <span class="wk-lbl">Instruction (said before this block)</span>
      <input class="wk-input" data-f="instruction" data-p="${path}" maxlength="200" value="${esc(b.instruction)}" placeholder="${b.kind === 'rest' ? 'Nothing is said before a rest' : `Standard: «${esc(positionById(b.where)?.next ?? 'Наступне!')}»`}"></details>`;
    card.innerHTML = html;
    card.querySelector('.wk-say').innerHTML = sayHtml(blockSentence(b));
    const kmhEl = card.querySelector('.wk-kmh');
    if (kmhEl) kmhEl.textContent = speedText(b);
    return card;
  }
  const at = (path) => {
    const [s, k] = path.split('.').map(Number);
    return k === undefined || Number.isNaN(k) ? form.steps[s] : form.steps[s].blocks[k];
  };
  function remove(path) {
    const [s, k] = path.split('.').map(Number);
    if (k === undefined || Number.isNaN(k)) form.steps.splice(s, 1);
    else form.steps[s].blocks.splice(k, 1);
  }
  function lastRide() {
    const flat = form.steps.flatMap((st) => (st.kind === 'set' ? st.blocks : [st])).filter((b) => b.kind === 'ride');
    return flat[flat.length - 1];
  }
  els.blocks.addEventListener('click', (e) => {
    const t = e.target.closest('[data-act]');
    if (!t) return;
    const act = t.dataset.act, p = t.dataset.p, s = Number(t.dataset.s);
    if (act === 'remove') { if (total() > 1) remove(p); }
    else if (act === 'unit') at(p).unit = t.dataset.v;
    else if (act === 'where') at(p).where = t.dataset.v;
    else if (act === 'mode') {
      const b = at(p), v = t.dataset.v;
      // A second time to start from: slower for a range, faster for a build-up.
      if (v !== 'hold' && msOf(b.b) === null && msOf(b.a) !== null) b.b = sec(msOf(b.a) + (v === 'build' ? -1000 : 1000));
      b.mode = v;
    }
    else if (act === 'times-') form.steps[s].times = Math.max(SET_TIMES[0], form.steps[s].times - 1);
    else if (act === 'times+') form.steps[s].times = Math.min(SET_TIMES[1], form.steps[s].times + 1);
    else if (act === 'unset') form.steps.splice(s, 1, ...form.steps[s].blocks);
    else if (act === 'setadd') form.steps[s].blocks.push(newRide(lastRide()));
    else return;
    const open = [...els.blocks.querySelectorAll('details[open]')].map((d) => d.closest('[data-path]')?.dataset.path);
    renderBlocks();
    for (const path of open) els.blocks.querySelector(`[data-path="${path}"] details`)?.setAttribute('open', '');
    renderSummary();
  });
  els.blocks.addEventListener('input', (e) => {
    const t = e.target, p = t.dataset.p;
    if (!p) return;
    const b = at(p);
    if (t.dataset.f === 'countdown') b.countdown = t.checked;
    else if (t.dataset.f) b[t.dataset.f] = t.value;
    else if (t.dataset.v) { b.voice = { ...b.voice }; if (t.checked) delete b.voice[t.dataset.v]; else b.voice[t.dataset.v] = false; }
    // Update the words without redrawing the form, so the keyboard stays.
    const say = els.blocks.querySelector(`[data-say="${p}"]`);
    if (say) say.innerHTML = sayHtml(blockSentence(b));
    const kmhEl = els.blocks.querySelector(`[data-kmh="${p}"]`);
    if (kmhEl) kmhEl.textContent = speedText(b);
    renderRepeatSubs();
    renderSummary();
  });
  // Tapping a number selects it, so typing replaces it; Enter closes the keyboard.
  els.blocks.addEventListener('focusin', (e) => { if (e.target.matches('.wk-num input')) setTimeout(() => e.target.select(), 0); });
  els.blocks.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); e.target.blur(); } });
  els.addRow.addEventListener('click', (e) => {
    const t = e.target.closest('[data-add]');
    if (!t) return;
    if (t.dataset.add === 'ride') form.steps.push(newRide(lastRide()));
    else if (t.dataset.add === 'rest') form.steps.push(newRest());
    else form.steps.push({ kind: 'set', times: 4, blocks: [] });
    renderBlocks();
    renderSummary();
    els.blocks.lastElementChild?.scrollIntoView({ block: 'nearest' });
  });
  function renderRepeatSubs() {
    form.steps.forEach((st, s) => {
      if (st.kind !== 'set') return;
      const el = els.blocks.querySelector(`[data-repsub="${s}"]`);
      if (!el) return;
      const ivs = st.blocks.map(blockToInterval);
      if (!st.blocks.length) { el.textContent = 'empty'; return; }
      if (ivs.some((x) => !x) || !ivs.some((x) => x.kind === 'ride')) { el.textContent = ''; return; }
      const one = estimate({ intervals: ivs }).ms;
      el.textContent = `each round ≈ ${durText(one)} · all ≈ ${durText(one * st.times)}`;
    });
  }
  function renderSummary() {
    const r = fromForm(form);
    if (r.error) { els.sumMeta.textContent = 'Fill in the length and a lap time'; els.sumChart.innerHTML = ''; return; }
    const e = estimate(r.workout);
    els.sumMeta.textContent = `about ${durText(e.ms)} · ${e.laps} laps`;
    els.sumChart.innerHTML = profileSvg(r.workout, 56);
  }

  // ----- drag to reorder (as in Pacemaker) -----
  let drag = null;
  els.blocks.addEventListener('pointerdown', (e) => {
    const g = e.target.closest('[data-drag]');
    if (!g) return;
    drag = { path: g.dataset.drag, y0: e.clientY, started: false, id: e.pointerId };
  });
  window.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    if (!drag.started) {
      if (Math.abs(e.clientY - drag.y0) < 6) return;
      drag.started = true;
      startFold();
    }
    e.preventDefault();
    moveFold(e.clientY);
  }, { passive: false });
  window.addEventListener('pointerup', (e) => { if (drag && e.pointerId === drag.id) endDrag(true); });
  window.addEventListener('pointercancel', () => { if (drag) endDrag(false); });
  function rowText(b) { const iv = blockToInterval(b); return iv ? intervalLine(iv) : (b.kind === 'rest' ? 'Rest' : 'Unfinished block'); }
  function startFold() {
    const rows = [];
    form.steps.forEach((st, s) => {
      if (st.kind === 'set') {
        const f = h('div', 'wk-rep fold');
        f.dataset.step = String(s);
        f.append(h('div', 'wk-rep-h', `Repeat ×${st.times}`));
        st.blocks.forEach((b, k) => f.append(foldRow(b, `${s}.${k}`)));
        rows.push(f);
      } else rows.push(foldRow(st, `${s}`));
    });
    els.blocks.replaceChildren(...rows);
    els.dragHint.hidden = false;
    els.addRow.hidden = true;
    const src = els.blocks.querySelector(`[data-path="${drag.path}"], .wk-rep[data-step="${drag.path}"]`);
    src?.classList.add('wk-ghost');
    drag.line = h('div', 'wk-drop');
  }
  function foldRow(b, path) {
    const r = h('div', 'wk-row');
    r.dataset.path = path;
    r.innerHTML = `<span class="wk-grip">⠿</span><i class="wk-sw sw-${b.kind === 'rest' ? 'rest' : esc(b.where)}"></i><span>${esc(rowText(b))}</span>`;
    return r;
  }
  // Where it would land: { s, k } (k null = top level).
  function moveFold(y) {
    const isSet = !drag.path.includes('.') && form.steps[Number(drag.path)].kind === 'set';
    let best = null;
    const consider = (el, target, before) => {
      const r = el.getBoundingClientRect();
      const edge = before ? r.top : r.bottom;
      const d = Math.abs(y - edge);
      if (!best || d < best.d) best = { d, el, before, target };
    };
    const top = [...els.blocks.children];
    top.forEach((el, s) => { consider(el, { s, k: null }, true); if (s === top.length - 1) consider(el, { s: s + 1, k: null }, false); });
    if (!isSet) {
      top.forEach((el, s) => {
        if (!el.classList.contains('wk-rep')) return;
        const inner = [...el.querySelectorAll('.wk-row')];
        inner.forEach((row, k) => { consider(row, { s, k }, true); if (k === inner.length - 1) consider(row, { s, k: k + 1 }, false); });
        if (!inner.length) consider(el.firstChild, { s, k: 0 }, false);
      });
    }
    drag.target = best?.target ?? null;
    if (best) best.el[best.before ? 'before' : 'after'](drag.line);
    // Keep the sheet scrolling near its edges.
    const body = els.edit.querySelector('.sheet-body');
    const r = body.getBoundingClientRect();
    if (y < r.top + 90) body.scrollTop -= 12; else if (y > r.bottom - 90) body.scrollTop += 12;
  }
  function endDrag(drop) {
    const d = drag;
    drag = null;
    if (!d?.started) return;
    els.dragHint.hidden = true;
    els.addRow.hidden = false;
    if (drop && d.target) {
      const [s0, k0] = d.path.split('.').map(Number);
      const fromSet = !(k0 === undefined || Number.isNaN(k0));
      const item = fromSet ? form.steps[s0].blocks[k0] : form.steps[s0];
      // Take it out, then put it in, keeping indexes right.
      let { s, k } = d.target;
      if (fromSet) {
        form.steps[s0].blocks.splice(k0, 1);
        if (k !== null && s === s0 && k > k0) k--;
      } else {
        form.steps.splice(s0, 1);
        if (s > s0) s--;
      }
      if (k === null) form.steps.splice(s, 0, item);
      else if (form.steps[s]?.kind === 'set' && item.kind !== 'set' && form.steps[s].blocks.length < SET_MAX_BLOCKS) form.steps[s].blocks.splice(k, 0, item);
      else form.steps.splice(s, 0, item);
    }
    renderBlocks();
    renderSummary();
  }

  // ----- ride / save (builder footer) -----
  // The builder opens straight from the workout list: ride these numbers
  // now (a saved workout stays as it was), or Save / Save as new first.
  function formWorkout() {
    const r = fromForm(form);
    if (r.error) { els.editErr.textContent = r.error; els.editErr.hidden = false; els.editErr.scrollIntoView({ block: 'nearest' }); return null; }
    els.editErr.hidden = true;
    return r.workout;
  }
  const savedOne = () => (editing.preset ? getPreset(book, editing.preset.id) : null);
  els.rideBtn.addEventListener('click', (e) => {
    e.preventDefault();
    const w = formWorkout();
    if (!w) return;
    const saved = savedOne();
    none = false;
    if (saved && !isChanged({ ...w, id: saved.id }, saved)) {
      const r = selectPreset(book, saved.id); if (!r.error) { book = r.book; save(); }
      current = null; refreshCurrent();
    } else if (editing.plan && plan && !isChanged({ ...w, id: plan.id ?? 'plan' }, { ...plan, id: plan.id ?? 'plan' })) {
      current = { def: sessionCopy({ ...plan, id: plan.id ?? 'plan' }), presetId: null, source: 'plan' };
    } else {
      current = { def: { ...w, id: null }, presetId: saved?.id ?? null, source: editing.plan ? 'plan' : 'session' };
    }
    els.edit.close();
    ctx.onChange();
    ctx.onRide?.();
  });
  els.saveBtn.addEventListener('click', (e) => {
    e.preventDefault();
    const w = formWorkout();
    if (!w) return;
    const saved = savedOne();
    if (saved) {
      if (!isChanged({ ...w, id: saved.id }, saved)) { ctx.showToast('No changes to save', 'info'); return; }
      const o = overwritePreset(book, saved.id, w);
      if (o.error) { els.editErr.textContent = o.error; els.editErr.hidden = false; return; }
      book = o.book; save();
      // What Group ride rides next follows the saved workout.
      if (current?.source === 'preset' && current.presetId === saved.id) { current = null; refreshCurrent(); }
      editing = { ...editing, preset: getPreset(book, saved.id) };
      ctx.showToast(`Saved: ${editing.preset.name}`);
      if (editing.manage) els.edit.close();
    } else if (saveNew(w) && editing.manage) els.edit.close();
    ctx.onChange();
  });
  els.saveNewBtn.addEventListener('click', (e) => {
    e.preventDefault();
    const w = formWorkout();
    if (w) { if (saveNew(w) && editing.manage) els.edit.close(); ctx.onChange(); }
  });
  /** Adds the form as a new saved workout; false when it could not. */
  function saveNew(w) {
    const c = createPreset(book, w, { select: !editing.manage });
    if (c.error) { els.editErr.textContent = c.error; els.editErr.hidden = false; return false; }
    book = c.book; save();
    if (editing.manage) refreshCurrent();
    const p = getPreset(book, c.id);
    editing = { ...editing, preset: p };
    form.name = p.name; els.editName.value = p.name;
    builderButtons();
    renderSummary();
    ctx.showToast(`Saved: ${p.name}`);
    return true;
  }

  // ----- the Workouts page -----
  // From the hub (manage): every saved workout; a tap opens it in the builder,
  // ⋯ has Duplicate, Rename, Move up / down and Delete, and New workout adds
  // one. Nothing here changes what Group ride rides.
  // Group ride's step (pick): Free riding and every workout, a tap picks what
  // the ride rides (one radio), ⋯ has Edit. Remote mode: a tap opens the
  // builder, whose main button sends the workout to the camera phone.
  let menuOpen = null, renaming = null;
  const picked = () => (none || !current ? 'free' : current.source === 'preset' ? current.presetId : current.source);
  function pickPreset(p) {
    const r = selectPreset(book, p.id);
    if (r.error) return;
    book = r.book; save();
    none = false; current = null; refreshCurrent();
    ctx.onChange();
  }
  /** After a change to the list: keep it, and keep the next ride in step. */
  function changed(r, { keepMenu = false } = {}) {
    if (r.error) { ctx.showToast(r.error, 'info'); return false; }
    book = r.book; save();
    if (!keepMenu) menuOpen = null;
    refreshCurrent(); ctx.onChange();
    return true;
  }
  function rowRadio(on) { const r = h('span', `wk-radio${on ? ' on' : ''}`); r.setAttribute('aria-hidden', 'true'); return r; }
  function menuBtn(m, label, fn, { cls = '', off = false } = {}) {
    const b = h('button', `btn sm ${cls}`, label);
    b.type = 'button'; b.disabled = off;
    b.addEventListener('click', () => fn(b));
    m.append(b);
  }
  /** ⋯ on Group ride's step: Edit (Ride with these numbers, or save). */
  function pickMenu(p) {
    const m = h('div', 'wk-menu');
    menuBtn(m, 'Edit', () => { menuOpen = null; openBuilder({ preset: getPreset(book, p.id) }); });
    return m;
  }
  /** ⋯ on the Workouts page. */
  function manageMenu(p) {
    const m = h('div', 'wk-menu');
    const i = book.presets.findIndex((x) => x.id === p.id);
    const ro = !!book.readOnly;
    menuBtn(m, 'Duplicate', () => changed(duplicatePreset(book, p.id, undefined, { select: false })), { off: ro });
    menuBtn(m, 'Rename', () => { renaming = p.id; menuOpen = null; renderHome(); $('wkRenameInput')?.focus(); }, { off: ro });
    // The ⋯ stays open, so a workout can go up or down several places.
    menuBtn(m, 'Move up', () => changed(movePreset(book, p.id, -1), { keepMenu: true }), { off: ro || i <= 0 });
    menuBtn(m, 'Move down', () => changed(movePreset(book, p.id, 1), { keepMenu: true }), { off: ro || i >= book.presets.length - 1 });
    menuBtn(m, 'Delete', (b) => {
      const second = ctx.arm(b, () => { b.classList.add('armed'); b.textContent = 'Tap again to delete'; }, () => { b.classList.remove('armed'); b.textContent = 'Delete'; });
      if (!second) return;
      if (changed(deletePreset(book, p.id))) ctx.showToast(`Deleted: ${p.name}`);
    }, { cls: 'danger', off: ro });
    return m;
  }
  function renameRow(p) {
    const row = h('div', 'home-card home-rename');
    const inp = h('input', 'wk-input');
    inp.value = p.name; inp.maxLength = 80; inp.id = 'wkRenameInput'; inp.setAttribute('aria-label', 'Workout name');
    const ok = h('button', 'btn sm', 'Save'), no = h('button', 'btn sm ghost', 'Cancel');
    ok.type = 'button'; no.type = 'button';
    const done = () => {
      const r = renamePreset(book, p.id, inp.value);
      if (r.error) { ctx.showToast(r.error, 'info'); return; }
      book = r.book; save(); renaming = null;
      if (current?.source === 'preset' && current.presetId === p.id) { current = null; refreshCurrent(); }
      ctx.onChange();
    };
    ok.addEventListener('click', done);
    no.addEventListener('click', () => { renaming = null; renderHome(); });
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); done(); } else if (e.key === 'Escape') { renaming = null; renderHome(); } });
    const btns = h('span', 'home-rename-btns');
    btns.append(no, ok);
    row.append(inp, btns);
    return row;
  }
  /** opts: { onPick (pick), onOpen (manage, remote), menu() -> element of choices } */
  function homeCard(key, title, sub, chartOf, { onPick, onOpen, menu } = {}) {
    const mode = listMode();
    const pick = mode === 'pick';
    const on = pick && key === picked();
    const more = !!menu && mode !== 'remote';
    const wrap = h('div', `home-item${more ? ' has-more' : ''}`);
    const b = h('button', `home-card${on ? ' picked' : ''}`);
    b.type = 'button';
    const top = h('span', 'home-top');
    if (pick) top.append(rowRadio(on));
    const txt = h('span', 'home-txt');
    txt.append(h('b', null, title), h('small', null, sub));
    top.append(txt);
    if (!pick && !more) top.append(h('span', 'home-go', '›'));
    b.append(top);
    if (chartOf) { const c = h('span', 'wk-chart'); c.innerHTML = profileSvg(chartOf, 32); b.append(c); }
    if (pick) b.setAttribute('aria-pressed', String(on));
    b.addEventListener('click', () => { menuOpen = null; renaming = null; (pick ? onPick : (onOpen || onPick))?.(); });
    wrap.append(b);
    const rows = [wrap];
    if (more) {
      const dots = h('button', 'wk-dots', '⋯');
      dots.type = 'button';
      dots.setAttribute('aria-label', `More for ${title}`);
      dots.setAttribute('aria-expanded', String(menuOpen === key));
      dots.addEventListener('click', () => { menuOpen = menuOpen === key ? null : key; renaming = null; renderHome(); });
      wrap.append(dots);
      if (menuOpen === key) rows.push(menu());
    }
    return rows;
  }
  function planMenu() {
    const m = h('div', 'wk-menu');
    if (listMode() === 'pick') menuBtn(m, 'Edit', () => { menuOpen = null; openBuilder({ def: plan, plan: true }); });
    menuBtn(m, 'Save as a workout', () => {
      const c = createPreset(book, { ...plan, id: null }, { select: listMode() !== 'manage' });
      if (c.error) { ctx.showToast(c.error, 'info'); return; }
      book = c.book; save(); menuOpen = null;
      if (listMode() !== 'manage') { none = false; current = null; }
      refreshCurrent();
      ctx.showToast(`Saved: ${getPreset(book, c.id).name}`); ctx.onChange();
    }, { off: !!book.readOnly });
    return m;
  }
  function renderHome() {
    const mode = listMode();
    const pick = mode === 'pick', manage = mode === 'manage';
    const rows = [];
    if (!manage) {
      const [free] = homeCard('free', 'Free riding', 'Lap times only', null, {
        onPick: () => { none = true; current = null; menuOpen = null; ctx.onChange(); },
        onOpen: () => { none = true; current = null; ctx.onChange(); ctx.onRide?.(); },
      });
      free.querySelector('.home-card').id = 'homeFree';
      rows.push(free);
    }
    if (pick && current?.source === 'session') {
      rows.push(...homeCard('session', `${current.def.name} (changed for today)`, workoutMeta(current.def), current.def, {
        onPick: () => {}, menu: () => { const m = h('div', 'wk-menu'); menuBtn(m, 'Edit', () => { menuOpen = null; openBuilder({ def: current.def }); }); return m; },
      }));
    }
    if (pick && current?.source === 'remote') rows.push(...homeCard('remote', `${current.def.name} (from the coach)`, workoutMeta(current.def), current.def, { onPick: () => {} }));
    if (plan) {
      const pickPlan = () => { none = false; current = { def: sessionCopy({ ...plan, id: plan.id ?? 'plan' }), presetId: null, source: 'plan' }; ctx.onChange(); };
      rows.push(...homeCard('plan', plan.name, `From Pacemaker · ${workoutMeta(plan)}`, plan, {
        onPick: pickPlan,
        onOpen: () => openBuilder({ def: plan, plan: true, manage }),
        menu: planMenu,
      }));
    }
    if (book.presets.length) rows.push(h('h3', 'group-h', manage ? 'Your workouts' : 'Saved'));
    else if (manage) rows.push(h('p', 'wk-hint home-empty', 'No saved workouts yet. Tap New workout to build one.'));
    for (const p of book.presets) {
      if (!manage && !pick) { rows.push(...homeCard(p.id, p.name, workoutMeta(p), p, { onOpen: () => openBuilder({ preset: p }) })); continue; }
      if (renaming === p.id) { rows.push(renameRow(p)); continue; }
      rows.push(...homeCard(p.id, p.name, workoutMeta(p), p, {
        onPick: () => pickPreset(p),
        onOpen: () => openBuilder({ preset: getPreset(book, p.id), manage: true }),
        menu: () => (manage ? manageMenu(p) : pickMenu(p)),
      }));
    }
    $('homeList').replaceChildren(...rows);
  }
  els.edit.addEventListener('close', () => ctx.onChange());

  // ----- Edit last lap -----
  let lapEditing = null;
  function openLapEdit(lap, onRemove, onSave) {
    lapEditing = { lap, ms: Math.round(lap.ms / 100) * 100, onSave, onRemove };
    els.lapEditTitle.textContent = `Fix lap ${lap.lap}`;
    els.lapEditUndo.hidden = !onRemove;
    resetRemove();
    els.lapEditWas.textContent = `Was ${formatTenths(lap.ms)} · steps of 0.1 s · the next lap is timed from here`;
    showLapEdit();
    els.lapEdit.showModal();
  }
  function showLapEdit() {
    els.lapEditVal.value = sec(lapEditing.ms);
    els.lapEditSave.textContent = `Save ${sec(lapEditing.ms)}`;
  }
  els.lapEditDown.addEventListener('click', () => { lapEditing.ms = Math.max(1000, lapEditing.ms - 100); showLapEdit(); });
  els.lapEditUp.addEventListener('click', () => { lapEditing.ms += 100; showLapEdit(); });
  els.lapEditVal.addEventListener('input', () => {
    const ms = msOf(els.lapEditVal.value);
    if (ms !== null && ms > 0) { lapEditing.ms = ms; els.lapEditSave.textContent = `Save ${sec(ms)}`; }
  });
  const resetRemove = () => { els.lapEditUndo.classList.remove('armed'); els.lapEditUndo.textContent = 'Remove this lap'; };
  els.lapEditUndo.addEventListener('click', () => {
    const second = ctx.arm(els.lapEditUndo, () => { els.lapEditUndo.classList.add('armed'); els.lapEditUndo.textContent = 'Tap again to remove it'; }, resetRemove);
    if (!second) return;
    resetRemove();
    els.lapEdit.close();
    lapEditing?.onRemove?.();
  });
  els.lapEditSave.addEventListener('click', (e) => {
    e.preventDefault();
    const ok = lapEditing.onSave(lapEditing.ms);
    if (ok === false) { ctx.showToast('That time would end the lap in the future.', 'info'); return; }
    els.lapEdit.close();
  });

  return {
    renderCard,
    /** The workout the next Start rides (nested session copy), or null. */
    current: () => current?.def ?? null,
    /** Where it came from: 'preset', 'plan' (a Pacemaker link) or 'session'. */
    source: () => current?.source ?? null,
    /** A plan from a Pacemaker link: offered in the list, and picked. */
    setPlan(w) {
      plan = w;
      if (w) { none = false; current = { def: sessionCopy({ ...w, id: w.id ?? 'plan' }), presetId: null, source: 'plan' }; } else if (current?.source === 'plan') { current = null; refreshCurrent(); }
      ctx.onChange();
    },
    /** A workout sent from the coach's phone (null: Free riding), for the next Start. */
    setRemote(def) {
      if (def) { none = false; current = { def: structuredClone(def), presetId: null, source: 'remote' }; } else { none = true; current = null; }
      ctx.onChange();
    },
    openLapEdit,
    closeAll() { menuOpen = null; renaming = null; if (els.edit.open) els.edit.close(); },
    /** The Workouts page's own back step (an open ⋯ or rename); false: none. */
    backInList(dry = false) {
      if (menuOpen === null && renaming === null) return false;
      if (!dry) { menuOpen = null; renaming = null; renderHome(); }
      return true;
    },
    renderHome,
    newWorkout: () => openBuilder({ manage: listMode() === 'manage' }),
    /** How many workouts are saved (the hub's Workouts line). */
    savedCount: () => book.presets.length,
    /** Name of what the next Start rides, for the Ride settings page. */
    label: () => (current?.def ? current.def.name + (current.source === 'session' ? ' (changed for today)' : current.source === 'remote' ? ' (from the coach)' : '') : 'Free riding'),
  };
}

// ---------- running workout ----------

const BAND = { ok: 'good', slow: 'slow', fast: 'fast' };
/** Plan-style lap results (js/plan.js bandTag) for the counter's laps, from the engine's checks. */
export function lapResults(snap, counterLaps) {
  const byAt = new Map(snap.laps.map((l) => [l.at, l]));
  return counterLaps.map((l) => {
    const w = byAt.get(l.at);
    if (!w || !w.check) return { band: null, gap: null, break: false };
    return { band: BAND[w.check.ok ? 'ok' : w.check.side], gap: w.check.diffMs / 1000, break: false };
  });
}

/** The strip under the camera while a workout runs (els from index.html). */
export function renderStrip(els, snap, run, { muted = false } = {}) {
  const iv = run.intervals[snap.interval.index];
  const si = snap.interval;
  let head;
  if (iv.round) head = `Repeat · round ${iv.round} of ${iv.rounds} · block ${iv.inRound} of ${iv.ofRound}`;
  else head = `Block ${si.index + 1} of ${si.total}`;
  if (snap.state === 'completed') head = 'Workout done';
  else if (si.index === si.total - 1) head += ' · last';
  setText(els.wkHead, head);
  setText(els.wkMute, muted ? '🔇 muted' : '🔊');
  els.wkSwatch.className = `wk-sw sw-${iv.kind === 'rest' ? 'rest' : iv.position ?? 'none'}`;
  // The real target is the big number; the coach's shorthand ("4.0") stays, small and in quotes.
  const how = iv.kind === 'rest' ? '' : iv.type === 'progressive' ? 'build-up' : si.rangeMs ? 'range' : si.targetMs !== null ? 'hold' : '';
  setText(els.wkWhere, iv.kind === 'rest' ? 'Rest' : [positionLabel(iv.position) || 'Anywhere', how].filter(Boolean).join(' · '));
  let target = '', sub = '';
  const quote = si.targetMs !== null ? `"${shorthand(si.targetMs)}"` : '';
  if (iv.kind === 'rest') { target = 'Easy'; }
  else if (iv.type === 'progressive') { target = 'Speeding up'; sub = `${sec(iv.fromMs)} → ${sec(iv.toMs)} s`; }
  else if (si.rangeMs) { target = `${sec(si.rangeMs[0])}–${sec(si.rangeMs[1])} s`; sub = quote; }
  else if (si.targetMs !== null) {
    target = `${formatTenths(si.targetMs)} s`;
    sub = [si.toleranceMs !== null ? `±${sec(si.toleranceMs)}` : '', quote].filter(Boolean).join(' · ');
  }
  els.wkTarget.classList.toggle('word', iv.kind === 'rest' || iv.type === 'progressive');
  setText(els.wkTargetV, target);
  setText(els.wkTargetS, sub);
  if (snap.state === 'waiting') { setText(els.wkLeft, iv.laps ? String(iv.laps) : clock(iv.durationMs)); setText(els.wkLeftSub, 'starts at the first crossing'); }
  else if (si.remainingLaps !== null) { setText(els.wkLeft, String(si.remainingLaps)); setText(els.wkLeftSub, si.remainingLaps === 1 ? 'lap left' : 'laps left'); }
  else {
    setText(els.wkLeft, clock(si.remainingMs));
    let s = si.status === 'eligible' || si.skipRequested ? 'ends at the next crossing' : 'left in block';
    if (iv.countdown && snap.forecastMs && si.status !== 'eligible') s = `left · about ${Math.max(1, Math.ceil(si.remainingMs / snap.forecastMs))} laps`;
    setText(els.wkLeftSub, s);
  }
  setText(els.wkTotal, clock(snap.activeMs));
  if (els.wkProg) {
    // How much of the block is done: a shape for "9:57 left".
    let f = 0;
    if (snap.state === 'completed') f = 1;
    else if (snap.state !== 'waiting') {
      if (si.remainingLaps !== null && iv.laps) f = 1 - si.remainingLaps / iv.laps;
      else if (si.remainingMs !== null && iv.durationMs) f = 1 - si.remainingMs / iv.durationMs;
    }
    const w = `${Math.round(Math.min(1, Math.max(0, f)) * 1000) / 10}%`;
    if (els.wkProg.style.width !== w) els.wkProg.style.width = w;
  }
  const next = snap.next ? run.intervals[snap.next.index] : null;
  setText(els.wkNext, next ? `Next: ${intervalLine(next)}` : 'Last block');
}
// shown(): the page may show the text translated (js/i18n.js).
function setText(el, t) { if (el && el.textContent !== t && el.textContent !== shown(t)) el.textContent = t; }

/** Intervals in the summary, done / skipped / partial / not started, grouped by the workout's steps. */
export function renderIntervals(container, snap, run) {
  const label = { done: 'Done', skipped: 'Skipped', partial: 'Partial', current: 'Partial', 'not started': 'Not started' };
  const cls = { done: 'st-done', skipped: 'st-skip', partial: 'st-part', current: 'st-part', 'not started': 'st-ns' };
  const rows = snap.intervals.map((x) => {
    const iv = run.intervals[x.index];
    const laps = snap.laps.filter((l) => l.interval === x.index);
    const row = h('div', 'wk-sum-row');
    const sw = h('i', `wk-sw sw-${iv.kind === 'rest' ? 'rest' : iv.position ?? 'none'}`);
    const txt = h('span', 'wk-sum-txt');
    const title = `${iv.round ? `R${iv.round} · ` : ''}${intervalLine(iv)}`;
    const best = laps.length ? Math.min(...laps.map((l) => l.ms)) : null;
    const checked = laps.filter((l) => l.check);
    const sub = [x.activeMs ? clock(x.activeMs) : null, `${laps.length} ${laps.length === 1 ? 'lap' : 'laps'}`,
      best !== null ? `best ${formatTenths(best)}` : null,
      checked.length ? `${checked.filter((l) => l.check.ok).length}/${checked.length} in tolerance` : null].filter(Boolean).join(' · ');
    txt.append(h('b', null, title), h('small', null, sub));
    row.append(sw, txt, h('span', `wk-st ${cls[x.status]}`, label[x.status]));
    return row;
  });
  container.replaceChildren(...rows);
}

/**
 * One short line per block for the after-ride sheet ("Block 1: 7 of 8 on
 * target"); the full table is in the session review. Rests are left out.
 */
export function blockLines(snap, run) {
  const out = [];
  for (const x of snap.intervals) {
    const iv = run.intervals[x.index];
    if (iv.kind === 'rest') continue;
    const name = iv.round ? `Round ${iv.round}, block ${iv.inRound}` : `Block ${x.index + 1}`;
    const laps = snap.laps.filter((l) => l.interval === x.index);
    const checked = laps.filter((l) => l.check && !l.check.quiet);
    let what;
    if (x.status === 'not started') what = 'not started';
    else if (x.status === 'skipped' && !laps.length) what = 'skipped';
    else if (checked.length) what = `${checked.filter((l) => l.check.ok).length} of ${checked.length} on target`;
    else if (iv.type === 'progressive') what = x.status === 'done' ? 'build-up done' : `build-up, ${laps.length} ${laps.length === 1 ? 'lap' : 'laps'}`;
    else what = `${laps.length} ${laps.length === 1 ? 'lap' : 'laps'}`;
    if ((x.status === 'partial' || x.status === 'current') && x.status !== 'not started') what += ' (stopped early)';
    out.push(`${name}: ${what}`);
  }
  return out;
}
