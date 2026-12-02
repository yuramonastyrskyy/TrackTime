// Workouts: the model for coach workouts (named, ordered intervals), the track
// positions, rounding a lap to tenths, the shorthand pace, the tolerance check
// and the voice settings. No browser APIs (like detector.js and plan.js), so
// it is tested in Node. Rules: docs/workouts.md.
//
// A workout (built like a Pacemaker track plan):
//   { v: 1, id, name, intervals: [step, …], voice: { feature: bool, … } }
// A step is an interval or a repeat:
//   { kind: 'set', times: 2–20, intervals: [interval, …] }  (no repeat inside a repeat)
// An interval (a block):
//   { kind: 'ride'|'rest', name, durationMs | laps, type: 'steady'|'progressive',
//     position, targetMs + toleranceMs (steady hold), rangeMs [lo, hi] (steady
//     between two times: target = middle, tolerance = half the gap),
//     fromMs + toMs (progressive, "build up"), countdown, instruction,
//     voice: { feature: bool, … } (overrides) }
// An interval is either durationMs long (a minimum, see below) or `laps`
// laps long. A rest has a length only: no target, no position, no warnings.
// The engine rides unrollWorkout(workout): repeats written out round by round.
//
// All times are whole milliseconds. Targets are the full lap time the coach
// enters (24.0 s = 24000). The shorthand ("4.0") is only for showing and
// saying; it is never used to compare, interpolate or time anything.
//
// durationMs is a minimum: an interval ends at the first accepted crossing at
// or after it, never mid-lap; a laps interval ends at the crossing that
// completes its last lap (that logic lives in the workout engine).

/**
 * Track positions, in the order the editor offers them. ids shared with
 * Pacemaker plans (js/plan.js "where") mean the same line there: 'corridor',
 * 'blue' (below the blue line), 'above' (above the blue line). Add new ones
 * at the end; unknown ids from storage are kept and shown as they came.
 */
export const TRACK_POSITIONS = [
  // As in Pacemaker, top of the track to the bottom. uk: the label;
  // next: the coach's command for moving there, said as the next interval's
  // instruction (clip audio/coach/next-<id>.m4a); lapM: the lap length on
  // that line, for km/h (Pacemaker's numbers; 250 m on the black line).
  { id: 'above', en: 'Above blue', uk: 'Під бортом', next: 'Наступне - вгору!', lapM: 268 },
  { id: 'blue', en: 'Below blue', uk: 'Під синьою', next: 'Наступне - під синю!', lapM: 259 },
  { id: 'corridor', en: 'Corridor', uk: 'Коридор', next: 'Наступне - вниз!', lapM: 251 }, // between the black and the red line
];

export const INTERVAL_TYPES = ['steady', 'progressive'];

/** Configured targets (not measured laps): 13.0–27.0 s inclusive, in 0.1 s steps. */
export const TARGET_MIN_MS = 13000;
export const TARGET_MAX_MS = 27000;
/** Tolerance: 0.0–5.0 s inclusive, in 0.1 s steps; none means no warnings. */
export const TOLERANCE_MAX_MS = 5000;
/** Tolerance a new Hold block starts with, as in Pacemaker (±0.3 s). */
export const DEFAULT_TOLERANCE_MS = 300;
/** Laps a block may be long, and the rounds of a repeat (as in Pacemaker). */
export const MAX_LAPS = 500;
export const SET_TIMES = [2, 20];
export const SET_MAX_BLOCKS = 10;
/**
 * Plans opened from a Pacemaker link keep Pacemaker's own limits (8–120 s,
 * 0.01 s steps) instead of the editor's.
 */
const PLAN_LIMITS = { minMs: 8000, maxMs: 120000, step: 10 };
const EDITOR_LIMITS = { minMs: TARGET_MIN_MS, maxMs: TARGET_MAX_MS, step: 100 };

/** km/h for a lap on a line, or null for an unknown line. 23.0 s in the corridor -> 39.3. */
export function kmh(ms, position) {
  const p = positionById(position);
  if (!p || !Number.isFinite(ms) || ms <= 0) return null;
  return (p.lapM * 3600) / ms;
}

/**
 * Voice features a workout sets for all intervals and an interval may
 * override. All on unless switched off. Mute beats all of them.
 */
export const VOICE_FEATURES = [
  'lapTime',        // the lap call after every lap
  'deviation',      // "Поточний темп … Треба …" when a lap is outside the tolerance
  'nextInterval',   // the upcoming interval's instruction
  'minutesLeft',    // «Три хвилини!», «Дві хвилини!»
  'lapsCountdown',  // «Чотири кола!» … «Останнє!»
  'completion',     // «Закінчили!»
  'customPhrases',  // the interval's own instruction instead of the standard one
];

/** The position entry for an id, or null for an unknown one. */
export function positionById(id) {
  return TRACK_POSITIONS.find((p) => p.id === id) ?? null;
}

/** Label for a position in 'en' or 'uk'; an unknown id is shown as it came. */
export function positionLabel(id, lang = 'en') {
  if (id === null || id === undefined || id === '') return '';
  const p = positionById(id);
  return p ? (p[lang] ?? p.en) : String(id);
}

/**
 * Lap time rounded to tenths, half up: 24510 ms -> 245, 24550 ms -> 246.
 * Works on 0.1 ms steps so float noise in a time such as 24549.99999 ms (from
 * the camera clock) cannot turn x.x5 into a round-down, and unlike toFixed it
 * never rounds an exact x.x5 down.
 */
export function roundTenths(ms) {
  if (!Number.isFinite(ms) || ms < 0) return null;
  const u = Math.round(ms * 10); // 0.1 ms steps
  return Math.floor((u + 500) / 1000);
}

/** "24.6" (or "1:05.2" past a minute) for a lap in ms, rounded half up to tenths. */
export function formatTenths(ms) {
  const t = roundTenths(ms);
  if (t === null) return '';
  const whole = Math.floor(t / 10), tenth = t % 10;
  if (whole < 60) return `${whole}.${tenth}`;
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}.${tenth}`;
}

/**
 * The shorthand pace: round to tenths first, then keep the units digit and
 * the tenths digit. 24550 -> "4.6", 16500 -> "6.5", 19980 -> "0.0".
 * For showing and saying only.
 */
export function shorthand(ms) {
  const t = roundTenths(ms);
  if (t === null) return '';
  return `${Math.floor(t / 10) % 10}.${t % 10}`;
}

/**
 * A raw (unrounded) lap against a target with an inclusive tolerance, all in
 * ms. Out only when |lap − target| > tolerance. Returns null when nothing is
 * checked (no target or no tolerance), otherwise { ok, side, diffMs } with
 * side null, 'slow' or 'fast'. With 24000 ± 500: 23500 and 24500 are ok,
 * 24510 is slow.
 */
export function checkTolerance(ms, targetMs, toleranceMs) {
  if (!Number.isFinite(ms) || !Number.isFinite(targetMs) || !Number.isFinite(toleranceMs)) return null;
  const diffMs = ms - targetMs;
  if (diffMs > toleranceMs) return { ok: false, side: 'slow', diffMs };
  if (diffMs < -toleranceMs) return { ok: false, side: 'fast', diffMs };
  return { ok: true, side: null, diffMs };
}

/**
 * What the coach typed for a target, in seconds ("24", "24.0", "24,5" or a
 * number), to whole ms. Returns { ms } or { error } with a note to show; out
 * of range or too precise is refused, never clamped or rounded.
 */
export function parseTargetSeconds(input) {
  return parseSeconds(input, TARGET_MIN_MS, TARGET_MAX_MS, 'The target');
}

/** The same for a tolerance: 0.0–5.0 s. Empty means no tolerance: { ms: null }. */
export function parseToleranceSeconds(input) {
  if (input === null || input === undefined || (typeof input === 'string' && !input.trim())) return { ms: null };
  return parseSeconds(input, 0, TOLERANCE_MAX_MS, 'The tolerance');
}

function parseSeconds(input, minMs, maxMs, what) {
  let text;
  if (typeof input === 'number') text = Number.isFinite(input) ? String(input) : '';
  else if (typeof input === 'string') text = input.trim().replace(',', '.');
  else text = '';
  if (!/^\d+(\.\d+)?$/.test(text)) return { error: `${what} must be a number of seconds, like 24.0.` };
  if (!/^\d+(\.\d)?$/.test(text)) return { error: `${what} can have one decimal at most, like 24.5.` };
  const [whole, tenth = '0'] = text.split('.');
  const ms = Number(whole) * 1000 + Number(tenth) * 100; // no float maths
  const range = `${fmtRange(minMs)}–${fmtRange(maxMs)} s`;
  if (ms < minMs || ms > maxMs) return { error: `${what} must be between ${range}.` };
  return { ms };
}
const fmtRange = (ms) => (ms / 1000).toFixed(1);

/** A stored target or tolerance: whole ms, in `step` ms steps, in range. */
function validMs(x, minMs, maxMs, step = 100) {
  return Number.isInteger(x) && x % step === 0 && x >= minMs && x <= maxMs;
}

/**
 * Checks a workout object and keeps only the fields TrackTime uses. Returns
 * { workout } or { error } with a short note for the person.
 * opts.plan: a plan from a Pacemaker link (Pacemaker's target limits).
 */
export function parseWorkout(obj, opts = {}) {
  const bad = (why) => ({ error: `This workout ${why}.` });
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return bad('could not be read');
  if (obj.v !== undefined && obj.v !== 1) return bad('is from a newer version');
  if (!Array.isArray(obj.intervals) || obj.intervals.length === 0) return bad('has no blocks');
  const steps = [];
  let n = 0, rides = 0;
  for (const st of obj.intervals) {
    if (st && st.kind === 'set') {
      const times = st.times;
      if (!Number.isInteger(times) || times < SET_TIMES[0] || times > SET_TIMES[1]) return bad(`has a repeat that is not ridden ${SET_TIMES[0]}–${SET_TIMES[1]} times`);
      if (!Array.isArray(st.intervals) || st.intervals.length === 0) return bad(`has an empty repeat`);
      if (st.intervals.length > SET_MAX_BLOCKS) return bad(`has a repeat with more than ${SET_MAX_BLOCKS} blocks`);
      const inner = [];
      for (const b of st.intervals) {
        n++;
        if (b && b.kind === 'set') return bad('has a repeat inside a repeat');
        const r = parseInterval(b, opts);
        if (r.error) return bad(`has a problem in block ${n}: ${r.error}`);
        inner.push(r.interval);
      }
      if (!inner.some((b) => b.kind === 'ride')) return bad(`has a repeat with no block to ride`);
      rides++;
      steps.push({ kind: 'set', times, intervals: inner });
    } else {
      n++;
      const r = parseInterval(st, opts);
      if (r.error) return bad(`has a problem in block ${n}: ${r.error}`);
      if (r.interval.kind === 'ride') rides++;
      steps.push(r.interval);
    }
  }
  if (!rides) return bad('has no block to ride');
  return {
    workout: {
      v: 1,
      id: typeof obj.id === 'string' && obj.id ? obj.id.slice(0, 100) : null,
      name: cleanText(obj.name, 80) ?? 'Workout',
      intervals: steps,
      voice: parseVoice(obj.voice),
    },
  };
}

/** One interval (block): { interval } or { error }. */
export function parseInterval(b, opts = {}) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return { error: 'it could not be read' };
  const lim = opts.plan ? PLAN_LIMITS : EDITOR_LIMITS;
  const kind = b.kind === 'rest' ? 'rest' : 'ride';
  const hasMin = b.durationMs !== undefined && b.durationMs !== null;
  const hasLaps = b.laps !== undefined && b.laps !== null;
  if (hasLaps && !hasMin) {
    if (!Number.isInteger(b.laps) || b.laps < 1 || b.laps > MAX_LAPS) return { error: `it must be 1–${MAX_LAPS} laps` };
  } else if (!Number.isInteger(b.durationMs) || b.durationMs <= 0) return { error: 'it has no length' };
  const interval = {
    kind,
    name: cleanText(b.name, 80),
    durationMs: hasLaps && !hasMin ? null : b.durationMs,
    laps: hasLaps && !hasMin ? b.laps : null,
    type: null,
    position: null,
    targetMs: null,
    toleranceMs: null,
    rangeMs: null,
    fromMs: null,
    toMs: null,
    countdown: b.countdown === true,
    instruction: cleanText(b.instruction, 200), // null = the standard instruction
    voice: parseVoice(b.voice),                 // only the features this interval overrides
  };
  if (kind === 'rest') return { interval }; // a length only
  const type = b.type ?? 'steady';
  if (!INTERVAL_TYPES.includes(type)) return { error: `"${String(type).slice(0, 20)}" is not an interval type` };
  interval.type = type;
  interval.position = cleanText(b.position, 30);
  const range = `${fmtRange(lim.minMs)}–${fmtRange(lim.maxMs)} s${lim.step === 100 ? ' in 0.1 s steps' : ''}`;
  const ok = (x) => validMs(x, lim.minMs, lim.maxMs, lim.step);
  if (type === 'steady') {
    if (Array.isArray(b.rangeMs)) {
      // Between two times: the middle is the target, half the gap the tolerance.
      const [x, y] = b.rangeMs;
      if (!ok(x) || !ok(y)) return { error: `the lap times must be ${range}` };
      if (x === y) return { error: 'the two lap times must differ' };
      const lo = Math.min(x, y), hi = Math.max(x, y);
      interval.rangeMs = [lo, hi];
      interval.targetMs = (lo + hi) / 2;
      interval.toleranceMs = (hi - lo) / 2;
      return { interval };
    }
    if (b.targetMs !== undefined && b.targetMs !== null) {
      if (!ok(b.targetMs)) return { error: `the target must be ${range}` };
      interval.targetMs = b.targetMs;
    }
    if (b.toleranceMs !== undefined && b.toleranceMs !== null) {
      if (!validMs(b.toleranceMs, 0, TOLERANCE_MAX_MS, lim.step)) return { error: 'the tolerance must be 0.0–5.0 s in 0.1 s steps' };
      interval.toleranceMs = b.toleranceMs;
    }
  } else {
    // Progressive ("build up"): the target moves from fromMs to toMs. It is
    // never shown or checked against laps (no deviation events), so a
    // tolerance does not apply.
    if (b.fromMs === undefined || b.fromMs === null || b.toMs === undefined || b.toMs === null) {
      return { error: 'a progressive interval needs a start and an end target' };
    }
    if (!ok(b.fromMs) || !ok(b.toMs)) return { error: `progressive targets must be ${range}` };
    interval.fromMs = b.fromMs;
    interval.toMs = b.toMs;
  }
  return { interval };
}

/**
 * The workout as the engine rides it: every repeat written out round by
 * round. Each interval gets `step` (its place in the workout as built) and,
 * inside a repeat, `round`/`rounds` and `inRound`/`ofRound` (1-based), for
 * "Repeat · round 2 of 4 · block 1 of 3". Voice settings stay per interval.
 */
export function unrollWorkout(workout) {
  const out = [];
  workout.intervals.forEach((st, step) => {
    if (st.kind === 'set') {
      for (let r = 1; r <= st.times; r++) {
        st.intervals.forEach((iv, k) => out.push({ ...iv, step, round: r, rounds: st.times, inRound: k + 1, ofRound: st.intervals.length }));
      }
    } else out.push({ ...st, step, round: null, rounds: null, inRound: null, ofRound: null });
  });
  return { ...workout, intervals: out };
}

/**
 * A plan from a Pacemaker link (js/plan.js) as a workout, so it rides with
 * the same engine and voice and can be saved. Pacemaker's own limits apply.
 * Hold goals get Pacemaker's ±0.3 s; "red" (under red) rides as the corridor;
 * "any" or an unknown line has no position. The last block, when it builds
 * up, gets the countdown (the PRD's final progressive interval).
 * Returns { workout } or { error }.
 */
export function workoutFromPlan(plan) {
  if (!plan || !Array.isArray(plan.blocks)) return { error: 'This plan could not be read.' };
  const ms = (s) => Math.round(s * 100) * 10; // seconds to ms in 0.01 s steps
  const where = { corridor: 'corridor', red: 'corridor', blue: 'blue', above: 'above' };
  const intervals = plan.blocks.map((b) => {
    const len = b.min !== undefined ? { durationMs: Math.round(b.min * 60000) } : { laps: b.laps };
    if (b.kind === 'rest') return { kind: 'rest', ...len };
    const iv = { kind: 'ride', ...len, position: where[b.where] ?? null };
    if (b.from !== undefined) Object.assign(iv, { type: 'progressive', fromMs: ms(b.from), toMs: ms(b.to) });
    else if (b.range) Object.assign(iv, { type: 'steady', rangeMs: b.range.map(ms) });
    else if (b.target !== undefined) Object.assign(iv, { type: 'steady', targetMs: ms(b.target), toleranceMs: DEFAULT_TOLERANCE_MS });
    return iv;
  });
  const last = intervals[intervals.length - 1];
  if (last && last.type === 'progressive') last.countdown = true;
  return parseWorkout({ v: 1, id: plan.id ?? null, name: plan.name, intervals }, { plan: true });
}

/** Keeps only known voice features with true/false values. */
export function parseVoice(v) {
  const out = {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  for (const f of VOICE_FEATURES) if (typeof v[f] === 'boolean') out[f] = v[f];
  return out;
}

/**
 * The voice features in force for an interval: on by default, then the
 * workout's settings, then the interval's overrides. Mute turns all off.
 * Reads only; neither the workout nor the interval is changed.
 */
export function effectiveVoice(workout, index, muted = false) {
  const own = workout.intervals[index]?.voice ?? {};
  const out = {};
  for (const f of VOICE_FEATURES) out[f] = !muted && (own[f] ?? workout.voice?.[f] ?? true);
  return out;
}

/**
 * Estimated length, as Pacemaker shows it ("about 49m · 101 laps"), over the
 * unrolled blocks: the assumed lap is the goal's middle (target, range or
 * build-up), 30 s for a rest or a block with no goal. Returns { ms, laps }.
 * The real workout runs a little longer, since each block waits for the
 * next crossing.
 */
export function estimate(workout) {
  let ms = 0, laps = 0;
  for (const iv of unrollWorkout(workout).intervals) {
    const lap = iv.kind === 'ride' ? goalMiddleMs(iv) ?? 30000 : 30000;
    if (iv.laps) { ms += iv.laps * lap; if (iv.kind === 'ride') laps += iv.laps; }
    else { ms += iv.durationMs; if (iv.kind === 'ride') laps += iv.durationMs / lap; }
  }
  return { ms: Math.round(ms), laps: Math.round(laps) };
}

/** Sum of the interval minimums (laps blocks estimated), for older callers. */
export function estimatedDurationMs(workout) {
  return estimate(workout).ms;
}

/** The middle of a block's lap-time goal in ms, or null without one. */
export function goalMiddleMs(iv) {
  if (!iv || iv.kind === 'rest') return null;
  if (iv.type === 'progressive') return (iv.fromMs + iv.toMs) / 2;
  return iv.targetMs ?? null;
}

/**
 * The default preset: Warm-up (Розминка), as confirmed by the product owner.
 * Interval 2 has no tolerance (none was given), so it gets no deviation
 * warnings; interval 3 is the final progressive interval with the countdown.
 */
export function warmupPreset() {
  return parseWorkout({
    v: 1,
    id: 'warmup',
    name: 'Розминка',
    intervals: [
      { durationMs: 600000, type: 'steady', position: 'corridor', targetMs: 24000, toleranceMs: 500 },
      { durationMs: 600000, type: 'steady', position: 'blue', targetMs: 24500 },
      { durationMs: 300000, type: 'progressive', position: 'corridor', fromMs: 23000, toMs: 20000, countdown: true },
    ],
  }).workout;
}

function cleanText(v, max) {
  return typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null;
}
