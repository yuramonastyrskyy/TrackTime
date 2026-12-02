// Workouts: the model for coach workouts (named, ordered intervals), the track
// positions, rounding a lap to tenths, the shorthand pace, the tolerance check
// and the voice settings. No browser APIs (like detector.js and plan.js), so
// it is tested in Node. Rules: docs/workouts.md.
//
// A workout:
//   { v: 1, id, name, intervals: [interval, …], voice: { feature: bool, … } }
// An interval:
//   { name, durationMs, type: 'steady'|'progressive', position,
//     targetMs (steady), fromMs + toMs (progressive), toleranceMs,
//     countdown, instruction, voice: { feature: bool, … } (overrides) }
// Only the fields that apply are required: an interval needs a length and a
// type; a progressive one needs both ends. Everything else may be null.
//
// All times are whole milliseconds. Targets are the full lap time the coach
// enters (24.0 s = 24000). The shorthand ("4.0") is only for showing and
// saying; it is never used to compare, interpolate or time anything.
//
// durationMs is a minimum: an interval ends at the first accepted crossing at
// or after it, never mid-lap (that logic lives in the workout engine).

/**
 * Track positions, in the order the editor offers them. ids shared with
 * Pacemaker plans (js/plan.js "where") mean the same line there: 'corridor',
 * 'blue' (below the blue line), 'above' (above the blue line). Add new ones
 * at the end; unknown ids from storage are kept and shown as they came.
 */
export const TRACK_POSITIONS = [
  // uk: the spoken label. next: the coach's command for moving there, said
  // as the next interval's instruction (clip audio/coach/next-<id>.m4a).
  { id: 'corridor', en: 'Corridor', uk: 'коридор', next: 'Наступне - вниз!' },   // between the black and the red line
  { id: 'aboveRed', en: 'Above red', uk: 'над червоною', next: 'Наступне - вгору!' },
  { id: 'middle', en: 'Middle of the track', uk: 'по середині', next: 'Наступне - на середину!' },
  { id: 'blue', en: 'Below blue', uk: 'під синьою', next: 'Наступне - під синю!' },
  { id: 'above', en: 'Above blue', uk: 'над синьою', next: 'Наступне - вгору!' },
  { id: 'belowBoards', en: 'Below the boards', uk: 'під бордом', next: 'Наступне - під борт!' },
];

export const INTERVAL_TYPES = ['steady', 'progressive'];

/** Configured targets (not measured laps): 15.0–27.0 s inclusive, in 0.1 s steps. */
export const TARGET_MIN_MS = 15000;
export const TARGET_MAX_MS = 27000;
/** Tolerance: 0.0–5.0 s inclusive, in 0.1 s steps; none means no warnings. */
export const TOLERANCE_MAX_MS = 5000;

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

/** A stored target or tolerance: whole ms, in 0.1 s steps, in range. */
function validMs(x, minMs, maxMs) {
  return Number.isInteger(x) && x % 100 === 0 && x >= minMs && x <= maxMs;
}

/**
 * Checks a workout object and keeps only the fields TrackTime uses. Returns
 * { workout } or { error } with a short note for the person.
 */
export function parseWorkout(obj) {
  const bad = (why) => ({ error: `This workout ${why}.` });
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return bad('could not be read');
  if (obj.v !== undefined && obj.v !== 1) return bad('is from a newer version');
  if (!Array.isArray(obj.intervals) || obj.intervals.length === 0) return bad('has no intervals');
  const intervals = [];
  for (let i = 0; i < obj.intervals.length; i++) {
    const r = parseInterval(obj.intervals[i]);
    if (r.error) return bad(`has a problem in interval ${i + 1}: ${r.error}`);
    intervals.push(r.interval);
  }
  return {
    workout: {
      v: 1,
      id: typeof obj.id === 'string' && obj.id ? obj.id.slice(0, 100) : null,
      name: cleanText(obj.name, 80) ?? 'Workout',
      intervals,
      voice: parseVoice(obj.voice),
    },
  };
}

/** One interval: { interval } or { error }. */
export function parseInterval(b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return { error: 'it could not be read' };
  if (!Number.isInteger(b.durationMs) || b.durationMs <= 0) return { error: 'it has no length' };
  const type = b.type ?? 'steady';
  if (!INTERVAL_TYPES.includes(type)) return { error: `"${String(type).slice(0, 20)}" is not an interval type` };
  const range = `${fmtRange(TARGET_MIN_MS)}–${fmtRange(TARGET_MAX_MS)} s in 0.1 s steps`;
  const interval = {
    name: cleanText(b.name, 80),
    durationMs: b.durationMs,
    type,
    position: cleanText(b.position, 30),
    targetMs: null,
    fromMs: null,
    toMs: null,
    toleranceMs: null,
    countdown: b.countdown === true,
    instruction: cleanText(b.instruction, 200), // null = the standard instruction
    voice: parseVoice(b.voice),                 // only the features this interval overrides
  };
  if (type === 'steady') {
    if (b.targetMs !== undefined && b.targetMs !== null) {
      if (!validMs(b.targetMs, TARGET_MIN_MS, TARGET_MAX_MS)) return { error: `the target must be ${range}` };
      interval.targetMs = b.targetMs;
    }
    if (b.toleranceMs !== undefined && b.toleranceMs !== null) {
      if (!validMs(b.toleranceMs, 0, TOLERANCE_MAX_MS)) return { error: 'the tolerance must be 0.0–5.0 s in 0.1 s steps' };
      interval.toleranceMs = b.toleranceMs;
    }
  } else {
    // Progressive: the target moves from fromMs to toMs. It is never shown or
    // checked against laps (no deviation events), so a tolerance does not apply.
    if (b.fromMs === undefined || b.fromMs === null || b.toMs === undefined || b.toMs === null) {
      return { error: 'a progressive interval needs a start and an end target' };
    }
    if (!validMs(b.fromMs, TARGET_MIN_MS, TARGET_MAX_MS) || !validMs(b.toMs, TARGET_MIN_MS, TARGET_MAX_MS)) {
      return { error: `progressive targets must be ${range}` };
    }
    interval.fromMs = b.fromMs;
    interval.toMs = b.toMs;
  }
  return { interval };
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
 * Estimated total duration: the sum of the interval minimums. The real workout
 * runs a little longer, since each interval waits for the next crossing.
 */
export function estimatedDurationMs(workout) {
  return workout.intervals.reduce((n, i) => n + i.durationMs, 0);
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
