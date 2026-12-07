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

import {
  TRACK_POSITIONS, DEFAULT_TOLERANCE_MS, parseWorkout, unrollWorkout, estimate, kmh, shorthand,
  formatTenths, positionLabel, positionById, goalMiddleMs, MAX_LAPS, SET_TIMES, SET_MAX_BLOCKS,
} from './workout.js';
import {
  loadBook, saveBook, selectedPreset, getPreset, createPreset, overwritePreset, renamePreset,
  duplicatePreset, deletePreset, selectPreset, sessionCopy, isChanged,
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
  a: from ? (from.b || from.a) : '23.0', b: '', build: false, tol: sec(DEFAULT_TOLERANCE_MS),
  instruction: '', voice: {}, countdown: false, name: null,
});
const newRest = () => ({ kind: 'rest', len: '2', unit: 'min', instruction: '', voice: {} });

function formBlock(iv) {
  const len = iv.laps ? { len: String(iv.laps), unit: 'laps' } : { len: secTrim(iv.durationMs / 60), unit: 'min' };
  len.len = iv.laps ? String(iv.laps) : String(Math.round((iv.durationMs / 60000) * 10) / 10);
  if (iv.kind === 'rest') return { kind: 'rest', ...len, instruction: iv.instruction ?? '', voice: { ...iv.voice } };
  const f = { kind: 'ride', ...len, where: iv.position ?? 'corridor', a: '', b: '', build: false, tol: '', instruction: iv.instruction ?? '', voice: { ...iv.voice }, countdown: !!iv.countdown, name: iv.name ?? null };
  if (iv.type === 'progressive') Object.assign(f, { a: secTrim(iv.fromMs), b: secTrim(iv.toMs), build: true });
  else if (iv.rangeMs) Object.assign(f, { a: secTrim(iv.rangeMs[0]), b: secTrim(iv.rangeMs[1]) });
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
  if (bb !== null && bb !== a) {
    if (b.build) Object.assign(iv, { type: 'progressive', fromMs: a, toMs: bb });
    else Object.assign(iv, { type: 'steady', rangeMs: [a, bb] });
  } else {
    const tol = String(b.tol ?? '').trim() === '' ? null : msOf(b.tol);
    Object.assign(iv, { type: 'steady', targetMs: a, toleranceMs: tol });
  }
  return iv;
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
        if (!iv) return { error: `Block ${n} needs a length${b.kind === 'rest' ? '' : ' and a lap time'}.` };
        if (iv.kind === 'ride') setRide = true;
        inner.push(iv);
      }
      if (!setRide) return { error: `Repeat ${s + 1} needs a block to ride.` };
      ride = true;
      intervals.push({ kind: 'set', times: st.times, intervals: inner });
    } else {
      n++;
      const iv = blockToInterval(st);
      if (!iv) return { error: `Block ${n} needs a length${st.kind === 'rest' ? '' : ' and a lap time'}.` };
      if (iv.kind === 'ride') ride = true;
      intervals.push(iv);
    }
  }
  if (!ride) return { error: 'Add at least one block to ride.' };
  const r = parseWorkout({ v: 1, name: form.name.trim() || 'Workout', voice: form.voice, intervals });
  if (r.error) return { error: r.error.replace(/^This workout has a problem in /, '').replace(/^block (\d+): (.*)$/, (_, k, why) => `Block ${k}: ${why}.`) };
  return r;
}

/** The sentence under a block's lap times, as in Pacemaker. */
function blockSentence(b) {
  const a = msOf(b.a), bb = msOf(b.b), n = num(b.len);
  if (a === null || n === null || n <= 0) return 'Fill in the length and a lap time';
  const k = (ms) => { const v = kmh(ms, b.where); return v === null ? '' : v.toFixed(1); };
  if (bb !== null && bb !== a) {
    if (b.build) return `Build up ${sec(a)} → ${sec(bb)} s · ${k(a)} → ${k(bb)} km/h · never shown while riding`;
    const lo = Math.min(a, bb), hi = Math.max(a, bb);
    return `Between ${sec(lo)} and ${sec(hi)} s · ${k(hi)}–${k(lo)} km/h · warns outside it`;
  }
  const tol = String(b.tol ?? '').trim() === '' ? null : num(b.tol);
  return `Hold ${sec(a)} s (${shorthand(a)})${tol === null ? ' · no warnings' : ` ± ${tol.toFixed(1)}`} · ${k(a)} km/h`;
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
    list: $('wkList'), listBody: $('wkListBody'), newBtn: $('wkNewBtn'),
    edit: $('wkEdit'), editTitle: $('wkEditTitle'), editName: $('wkName'), blocks: $('wkBlocks'), sumName: $('wkSumName'), sumMeta: $('wkSumMeta'),
    sumChart: $('wkSumChart'), editErr: $('wkErr'), saveBtn: $('wkSaveBtn'), addRow: $('wkAddRow'), dragHint: $('wkDragHint'),
    rideBtn: $('wkRideBtn'), saveNewBtn: $('wkSaveNewBtn'),
    lapEdit: $('lapEdit'), lapEditTitle: $('lapEditTitle'), lapEditVal: $('lapEditVal'), lapEditWas: $('lapEditWas'), lapEditSave: $('lapEditSave'),
    lapEditDown: $('lapEditDown'), lapEditUp: $('lapEditUp'),
  };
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

  // ----- list -----
  let menuOpen = null, renaming = null;
  function openList() {
    if (!ctx.canChange()) return;
    menuOpen = null; renaming = null;
    renderList();
    els.list.showModal();
  }
  function rowRadio(on) { const r = h('span', `wk-radio${on ? ' on' : ''}`); r.setAttribute('aria-hidden', 'true'); return r; }
  function renderList() {
    const rows = [];
    const add = (on, title, sub, onPick, id, onSave = null) => {
      const row = h('div', 'wk-li');
      const main = h('button', 'wk-li-main');
      main.type = 'button';
      main.append(rowRadio(on));
      const txt = h('span', 'wk-li-txt');
      if (renaming && renaming === id) {
        const inp = h('input', 'wk-input');
        inp.value = title; inp.maxLength = 80; inp.id = 'wkRenameInput';
        txt.append(inp);
      } else txt.append(h('b', null, title), h('small', null, sub));
      main.append(txt);
      main.addEventListener('click', (e) => { if (e.target.tagName !== 'INPUT') onPick(); });
      row.append(main);
      if (id) {
        if (renaming === id) {
          const ok = h('button', 'btn sm', 'Save');
          ok.type = 'button';
          ok.addEventListener('click', () => {
            const r = renamePreset(book, id, $('wkRenameInput').value);
            if (r.error) { ctx.showToast(r.error, 'info'); return; }
            book = r.book; save(); renaming = null; renderList(); ctx.onChange();
          });
          row.append(ok);
        } else {
          const more = h('button', 'wk-dots', '···');
          more.type = 'button';
          more.setAttribute('aria-label', `More for ${title}`);
          more.addEventListener('click', () => { menuOpen = menuOpen === id ? null : id; renderList(); });
          row.append(more);
        }
      }
      rows.push(row);
      if (!id && onSave) {
        const b = h('button', 'btn sm ghost', 'Save');
        b.type = 'button';
        b.addEventListener('click', onSave);
        row.append(b);
      }
      if (id && menuOpen === id && renaming !== id) {
        const m = h('div', 'wk-menu');
        const btn = (label, fn, cls = '') => { const b = h('button', `btn sm ${cls}`, label); b.type = 'button'; b.addEventListener('click', () => fn(b)); m.append(b); };
        btn('Edit', () => { els.list.close(); openBuilder({ preset: getPreset(book, id) }); });
        btn('Rename', () => { renaming = id; renderList(); $('wkRenameInput')?.focus(); });
        btn('Duplicate', () => { const r = duplicatePreset(book, id); if (r.error) return ctx.showToast(r.error, 'info'); book = r.book; save(); menuOpen = null; none = false; current = null; refreshCurrent(); renderList(); ctx.onChange(); });
        btn('Delete', (b) => {
          const second = ctx.arm(b, () => { b.classList.add('armed'); b.textContent = 'Tap again to delete'; }, () => { b.classList.remove('armed'); b.textContent = 'Delete'; });
          if (!second) return;
          const r = deletePreset(book, id); if (r.error) return ctx.showToast(r.error, 'info');
          book = r.book; save(); menuOpen = null; current = null; refreshCurrent(); renderList(); ctx.onChange();
        }, 'danger');
        rows.push(m);
      }
    };
    add(none, 'No workout', 'Plain lap timing, as before', () => { none = true; current = null; renderList(); ctx.onChange(); });
    if (plan) add(!none && current?.source === 'plan', plan.name, `From Pacemaker · ${workoutMeta(plan)}`, () => { none = false; current = { def: sessionCopy(plan), presetId: null, source: 'plan' }; renderList(); ctx.onChange(); }, null, () => {
      // Keep the Pacemaker plan as a workout of its own.
      const c = createPreset(book, { ...plan, id: null });
      if (c.error) { ctx.showToast(c.error, 'info'); return; }
      book = c.book; save(); none = false; current = null; refreshCurrent();
      ctx.showToast(`Saved: ${getPreset(book, c.id).name}`); renderList(); ctx.onChange();
    });
    if (current?.source === 'session') add(true, `${current.def.name} (this session)`, workoutMeta(current.def), () => {});
    for (const p of book.presets) {
      add(!none && current?.source === 'preset' && current.presetId === p.id, p.name, workoutMeta(p), () => {
        const r = selectPreset(book, p.id); if (r.error) return;
        book = r.book; save(); none = false; current = null; refreshCurrent(); renderList(); ctx.onChange();
      }, p.id);
    }
    els.listBody.replaceChildren(...rows);
  }
  els.newBtn.addEventListener('click', () => { els.list.close(); openBuilder({}); });

  // ----- builder -----
  let form = null, editing = null; // editing: { preset } | { session } | { plan } | {} (new)
  function openBuilder(what) {
    editing = what;
    const src = what.preset ?? what.def ?? null;
    form = src ? toForm(src) : { name: '', voice: {}, steps: [newRide()] };
    els.editTitle.textContent = src ? src.name : 'New workout';
    els.editName.value = form.name;
    els.editErr.hidden = true;
    renderBlocks();
    renderSummary();
    els.edit.showModal();
  }
  els.editName.addEventListener('input', () => { form.name = els.editName.value; renderSummary(); });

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
    const sw = b.kind === 'rest' ? 'rest' : b.where;
    let html = `<div class="wk-bh"><span class="wk-grip" data-drag="${path}" aria-label="Hold and drag to move">⠿</span><i class="wk-sw sw-${esc(sw)}"></i><b>${b.kind === 'rest' ? 'Rest' : `Block ${n}`}</b>
      ${only ? '' : `<button type="button" class="wk-x" data-act="remove" data-p="${path}" aria-label="Remove block">×</button>`}</div>
      <div class="wk-grid${b.kind === 'rest' ? ' rest' : ''}"><div class="wk-len"><span class="wk-lbl">Length</span>
      <label class="wk-num big"><input data-f="len" data-p="${path}" inputmode="decimal" enterkeyhint="done" value="${esc(b.len)}" aria-label="Length"><span>${b.unit === 'laps' ? 'laps' : 'min'}</span></label>
      <span class="wk-tog" role="group" aria-label="Unit"><button type="button" data-act="unit" data-v="min" data-p="${path}" class="${b.unit === 'min' ? 'on' : ''}" aria-label="Minutes"><svg><use href="#i-clock"/></svg></button><button type="button" data-act="unit" data-v="laps" data-p="${path}" class="${b.unit === 'laps' ? 'on' : ''}" aria-label="Laps"><svg><use href="#i-oval"/></svg></button></span></div>`;
    if (b.kind === 'ride') {
      html += `<div class="wk-where"><span class="wk-lbl">Where</span>${TRACK_POSITIONS.map((p) => `<button type="button" class="wk-wb pos-${p.id}${b.where === p.id ? ' on' : ''}" data-act="where" data-v="${p.id}" data-p="${path}">${p.en}</button>`).join('')}</div>`;
    }
    html += '</div>';
    if (b.kind === 'ride') {
      const two = String(b.b ?? '').trim() !== '';
      html += `<span class="wk-lbl">Lap time</span><div class="wk-lt">
        <label class="wk-num"><input data-f="a" data-p="${path}" inputmode="decimal" enterkeyhint="done" value="${esc(b.a)}" aria-label="First lap time"><span>s</span></label>
        <button type="button" class="wk-conn${two ? (b.build ? ' build' : ' range') : ''}" data-act="conn" data-p="${path}" aria-label="${b.build ? 'Build up' : 'Between'}">${b.build ? '→' : '–'}</button>
        <label class="wk-num${two ? '' : ' empty'}"><input data-f="b" data-p="${path}" inputmode="decimal" enterkeyhint="done" value="${esc(b.b)}" placeholder="+ second time" aria-label="Second lap time"><span>s</span></label></div>
        <div class="wk-tol" data-tolrow="${path}" ${two ? 'hidden' : ''}>Tolerance ± <label class="wk-num sm"><input data-f="tol" data-p="${path}" inputmode="decimal" enterkeyhint="done" value="${esc(b.tol)}" aria-label="Tolerance"></label> s <small>(empty: no warnings)</small></div>
        <p class="wk-say" data-say="${path}"></p>`;
    }
    const vOff = (f) => b.voice?.[f] === false;
    html += `<details class="wk-more"><summary>Voice and instruction<span>${b.countdown ? 'Countdown on' : b.instruction ? 'Custom' : 'Standard'} ›</span></summary>
      <label class="wk-sw-row"><span>Say the lap time</span><input type="checkbox" class="sw" data-v="lapTime" data-p="${path}" ${vOff('lapTime') ? '' : 'checked'}></label>
      ${b.kind === 'ride' ? `<label class="wk-sw-row"><span>Pace warnings</span><input type="checkbox" class="sw" data-v="deviation" data-p="${path}" ${vOff('deviation') ? '' : 'checked'}></label>` : ''}
      <label class="wk-sw-row"><span>Say the next block</span><input type="checkbox" class="sw" data-v="nextInterval" data-p="${path}" ${vOff('nextInterval') ? '' : 'checked'}></label>
      ${b.kind === 'ride' ? `<label class="wk-sw-row"><span>Countdown at the end</span><input type="checkbox" class="sw" data-f="countdown" data-p="${path}" ${b.countdown ? 'checked' : ''}></label>` : ''}
      <span class="wk-lbl">Instruction (said before this block)</span>
      <input class="wk-input" data-f="instruction" data-p="${path}" maxlength="200" value="${esc(b.instruction)}" placeholder="${b.kind === 'rest' ? 'Nothing is said before a rest' : `Standard: «${esc(positionById(b.where)?.next ?? 'Наступне!')}»`}"></details>`;
    card.innerHTML = html;
    if (b.kind === 'ride') card.querySelector('.wk-say').textContent = blockSentence(b);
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
    else if (act === 'conn') { const b = at(p); b.build = !b.build; }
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
    if (b.kind === 'ride') {
      const say = els.blocks.querySelector(`[data-say="${p}"]`);
      if (say) say.textContent = blockSentence(b);
      const two = String(b.b ?? '').trim() !== '';
      const tol = els.blocks.querySelector(`[data-tolrow="${p}"]`);
      if (tol) tol.hidden = two;
      const conn = els.blocks.querySelector(`[data-path="${p}"] .wk-conn`);
      if (conn) conn.className = `wk-conn${two ? (b.build ? ' build' : ' range') : ''}`;
      t.closest('.wk-num')?.classList.toggle('empty', t.dataset.f === 'b' && !two);
    }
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
    els.sumName.textContent = form.name.trim() || 'Workout';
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
      editing = { preset: getPreset(book, saved.id) };
      ctx.showToast(`Saved: ${saved.name}`);
    } else saveNew(w);
    ctx.onChange();
  });
  els.saveNewBtn.addEventListener('click', (e) => {
    e.preventDefault();
    const w = formWorkout();
    if (w) { saveNew(w); ctx.onChange(); }
  });
  function saveNew(w) {
    const c = createPreset(book, w);
    if (c.error) { els.editErr.textContent = c.error; els.editErr.hidden = false; return; }
    book = c.book; save();
    const p = getPreset(book, c.id);
    editing = { preset: p };
    form.name = p.name; els.editName.value = p.name;
    els.editTitle.textContent = p.name;
    renderSummary();
    ctx.showToast(`Saved: ${p.name}`);
  }

  // ----- the opening page: every workout, and Free riding -----
  // With the tab bar (this phone times): a tap picks what Record rides and
  // Edit opens the builder. In Remote mode a tap opens the builder.
  const picked = () => (none || !current ? 'free' : current.source === 'preset' ? current.presetId : current.source);
  function pickPreset(p) {
    const r = selectPreset(book, p.id);
    if (r.error) return;
    book = r.book; save();
    none = false; current = null; refreshCurrent();
    ctx.onChange();
  }
  function renderHome() {
    const pick = !!ctx.pickOnTap?.();
    const sel = picked();
    const card = (key, title, sub, chartOf, onOpen, onEdit, pill) => {
      const b = h('button', `home-card${pick && key === sel ? ' picked' : ''}`);
      b.type = 'button';
      const top = h('span', 'home-top');
      const tag = pick && key === sel ? h('span', 'home-pill on', 'Picked') : pill ? h('span', 'home-pill', pill) : pick ? null : h('span', 'home-go', '›');
      top.append(h('b', null, title));
      if (tag) top.append(tag);
      b.append(top, h('small', null, sub));
      if (chartOf) { const c = h('span', 'wk-chart'); c.innerHTML = profileSvg(chartOf, 32); b.append(c); }
      if (pick) b.setAttribute('aria-pressed', String(key === sel));
      b.addEventListener('click', pick ? onOpen : (onEdit || onOpen));
      if (!pick || !onEdit) return b;
      const wrap = h('div', 'home-item');
      const ed = h('button', 'home-edit', 'Edit');
      ed.type = 'button';
      ed.setAttribute('aria-label', `Edit ${title}`);
      ed.addEventListener('click', onEdit);
      wrap.append(b, ed);
      return wrap;
    };
    const free = card('free', 'Free riding', 'Lap times only, no plan', null, () => {
      none = true; current = null; ctx.onChange();
      if (!pick) ctx.onRide?.();
    }, null, 'No plan');
    (free.querySelector?.('.home-card') || free).id = 'homeFree';
    const rows = [free];
    if (pick && current?.source === 'session') rows.push(card('session', `${current.def.name} (changed for today)`, workoutMeta(current.def), current.def, () => {}, () => openBuilder({ def: current.def })));
    if (pick && current?.source === 'remote') rows.push(card('remote', `${current.def.name} (from the coach)`, workoutMeta(current.def), current.def, () => {}, null));
    if (plan) {
      rows.push(card('plan', plan.name, `From Pacemaker · ${workoutMeta(plan)}`, plan, () => {
        none = false; current = { def: sessionCopy({ ...plan, id: plan.id ?? 'plan' }), presetId: null, source: 'plan' }; ctx.onChange();
      }, () => openBuilder({ def: plan, plan: true })));
    }
    if (book.presets.length) rows.push(h('h3', 'group-h', 'Saved workouts'));
    for (const p of book.presets) rows.push(card(p.id, p.name, workoutMeta(p), p, () => pickPreset(p), () => openBuilder({ preset: p })));
    $('homeList').replaceChildren(...rows);
  }
  els.edit.addEventListener('close', () => ctx.onChange());

  // ----- Edit last lap -----
  let lapEditing = null;
  function openLapEdit(lap, onSave) {
    lapEditing = { lap, ms: Math.round(lap.ms / 100) * 100, onSave };
    els.lapEditTitle.textContent = `Edit lap ${lap.lap}`;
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
    closeAll() { for (const d of [els.list, els.edit]) if (d.open) d.close(); },
    renderHome,
    openList,
    newWorkout: () => openBuilder({}),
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
  setText(els.wkWhere, iv.kind === 'rest' ? 'Rest' : positionLabel(iv.position) || 'Anywhere');
  let target = '', sub = '';
  if (iv.kind === 'rest') { target = 'Easy'; }
  else if (iv.type === 'progressive') target = 'Speeding up';
  else if (si.targetMs !== null) {
    target = shorthand(si.targetMs);
    sub = si.rangeMs ? `· ${sec(si.rangeMs[0])}–${sec(si.rangeMs[1])} s` : `· ${formatTenths(si.targetMs)} s${si.toleranceMs !== null ? ` ±${sec(si.toleranceMs)}` : ''}`;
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
  setText(els.wkLaps, String(snap.laps.length));
  const next = snap.next ? run.intervals[snap.next.index] : null;
  setText(els.wkNext, next ? `Next: ${intervalLine(next)}` : 'Last block');
}
function setText(el, t) { if (el && el.textContent !== t) el.textContent = t; }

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
