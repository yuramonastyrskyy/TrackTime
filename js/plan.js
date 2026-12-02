// Pacemaker session plans: reading the plan from the link and working out
// where the riders are in it. No browser APIs (like detector.js), so it can be
// tested in Node.
//
// Pacemaker opens TrackTime as <TrackTime URL>/#pm=<base64url of JSON>:
//   { v: 1, id, name, api, blocks: [ { kind: 'ride'|'rest', min | laps,
//     where: 'red'|'blue'|'any', target | from + to }, … ] }
// The plan clock starts at the first crossing, the same moment as the lap
// clock. Time blocks ("min") end on that clock; lap blocks ("laps") end at the
// crossing that completes their last lap. A lap longer than twice the current
// target is a break (rest, or riders off on the apron): it is not scored and
// does not count towards a lap block.

export const DEFAULT_API = 'https://pacemaker-theta.vercel.app';

const WHERE_TEXT = {
  red: 'Under red', blue: 'Under blue', corridor: 'Corridor', above: 'Above blue', any: 'Anywhere',
};

// Accepted spellings for "where" (any case), so small differences on the
// Pacemaker side still show the right line. Unknown text is shown as it came.
const WHERE_ALIASES = {
  red: ['red', 'under red', 'underred', 'below red', 'belowred', 'sprint', 'sprinter', 'sprinters', 'червона', 'червоний', 'під червоною', 'до червоної', 'нижче червоної'],
  blue: ['blue', 'under blue', 'underblue', 'below blue', 'belowblue', 'stayer', 'синя', 'синій', 'під синьою', 'до синьої', 'нижче синьої'],
  // The corridor is the strip between the black and the red line (below red).
  corridor: ['corridor', 'between black and red', 'коридор', 'між чорною і червоною'],
  above: ['above blue', 'aboveblue', 'over blue', 'above', 'вище синьої', 'над синьою'],
  any: ['any', 'anywhere', 'free', 'будь-де', 'вільно'],
};
/** 'red' | 'blue' | 'any', the raw text when it is something else, or null when missing. */
export function parseWhere(v) {
  if (typeof v !== 'string' || !v.trim()) return null;
  // "below_blue", "Below-Blue" and "below  blue" all read as "below blue".
  const k = v.trim().toLowerCase().replace(/[\s_-]+/g, ' ');
  for (const [where, names] of Object.entries(WHERE_ALIASES)) if (names.includes(k)) return where;
  return v.trim().slice(0, 30);
}

/**
 * Reads a plan from a location hash such as "#pm=eyJ2Ijox…".
 * Returns null when the hash has no plan, { plan } when it parsed, or
 * { error } with a short note for the person when it did not.
 */
export function planFromHash(hash) {
  if (!hash || typeof hash !== 'string') return null;
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  if (!params.has('pm')) return null;
  const raw = (params.get('pm') || '').replace(/ /g, '+');
  let obj;
  try {
    obj = JSON.parse(decodeBase64Url(raw));
  } catch {
    return { error: 'The plan in this link could not be read, so timing works without a plan.' };
  }
  return parsePlan(obj);
}

/** Checks a plan object and keeps only the fields TrackTime uses. */
export function parsePlan(obj) {
  const bad = (why) => ({ error: `The plan in this link ${why}, so timing works without a plan.` });
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return bad('could not be read');
  if (obj.v !== undefined && obj.v !== 1) return bad('is from a newer Pacemaker');
  if (!Array.isArray(obj.blocks) || obj.blocks.length === 0) return bad('has no blocks');
  const blocks = [];
  for (const b of obj.blocks) {
    const block = parseBlock(b);
    if (!block) return bad('has a block without a length');
    blocks.push(block);
  }
  return {
    plan: {
      v: 1,
      id: typeof obj.id === 'string' && obj.id ? obj.id.slice(0, 100) : null,
      name: typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim().slice(0, 80) : 'Plan',
      api: cleanApi(obj.api) || DEFAULT_API,
      blocks,
    },
  };
}

function parseBlock(b) {
  if (!b || typeof b !== 'object') return null;
  const pos = (x) => typeof x === 'number' && Number.isFinite(x) && x > 0;
  const block = { kind: b.kind === 'rest' ? 'rest' : 'ride' };
  if (pos(b.min)) block.min = b.min;
  else if (pos(b.laps) && Number.isInteger(b.laps)) block.laps = b.laps;
  else return null;
  if (block.kind === 'ride') {
    // "where", or the same thing under another name.
    const where = parseWhere(b.where ?? b.line ?? b.lane ?? b.zone);
    if (where) block.where = where;
    if (pos(b.from) && pos(b.to)) { block.from = b.from; block.to = b.to; }
    else if (Array.isArray(b.range) && b.range.length === 2 && pos(b.range[0]) && pos(b.range[1]) && b.range[0] !== b.range[1]) {
      // Between two lap times (Pacemaker "range"): kept as [fastest, slowest].
      block.range = [Math.min(...b.range), Math.max(...b.range)];
    } else if (pos(b.target)) block.target = b.target;
  }
  return block;
}

/** Only http(s) addresses, without a trailing slash. */
export function cleanApi(api) {
  if (typeof api !== 'string') return null;
  try {
    const u = new URL(api);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    if (u.username || u.password) return null;
    return u.href.replace(/\/+$/, '');
  } catch { return null; }
}

function decodeBase64Url(s) {
  let b64 = s.replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4) b64 += '=';
  const bin = atob(b64);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

/** The opposite of planFromHash, for tests and for making links by hand. */
export function planToHash(obj) {
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return `#pm=${btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
}

/** Target lap time in seconds at fraction f (0..1) through a block, or null. */
export function targetAt(block, f = 0) {
  if (!block || block.kind !== 'ride') return null;
  if (block.from !== undefined) {
    const k = Math.min(1, Math.max(0, f));
    return block.from + (block.to - block.from) * k;
  }
  if (block.range) return (block.range[0] + block.range[1]) / 2;
  return block.target ?? null;
}

const blockMs = (b) => b.min * 60000;

/**
 * Where the session is in the plan.
 *   laps: [{ ms, t }] where t is ms on the plan clock (since the first
 *         crossing) at the crossing that ends the lap.
 *   now:  plan-clock ms now, or null before the first crossing.
 * Returns the current block and, for every lap, its block, target, gap,
 * colour band and whether it was a break.
 */
export function planProgress(plan, laps = [], now = null) {
  const blocks = plan.blocks;
  let i = 0, start = 0, count = 0;
  const advanceTo = (t) => {
    while (i < blocks.length && blocks[i].min !== undefined && t >= start + blockMs(blocks[i])) {
      start += blockMs(blocks[i]);
      i++;
      count = 0;
    }
  };
  const results = [];
  for (const lap of laps) {
    advanceTo(lap.t);
    const block = blocks[i] ?? null;
    let target = null;
    if (block) {
      let f;
      if (block.min !== undefined) f = (lap.t - lap.ms / 2 - start) / blockMs(block); // middle of the lap
      else f = block.laps > 1 ? count / (block.laps - 1) : 0;
      target = targetAt(block, f);
    }
    const isBreak = !!block && (block.kind === 'rest' || (target !== null && lap.ms > 2 * target * 1000));
    const gap = target !== null && !isBreak ? lap.ms / 1000 - target : null;
    results.push({ block: block ? i : null, target, gap, band: gap === null ? null : gapBand(gap), break: isBreak });
    if (block && block.laps !== undefined && !isBreak) {
      count++;
      if (count >= block.laps) { i++; start = lap.t; count = 0; }
    }
  }
  if (now !== null) advanceTo(now);
  const block = blocks[i] ?? null;
  let target = null, leftMs = null, leftLaps = null;
  if (block) {
    if (block.min !== undefined) {
      const t = now === null ? start : Math.max(start, now);
      leftMs = start + blockMs(block) - t;
      target = targetAt(block, (t - start) / blockMs(block));
    } else {
      leftLaps = block.laps - count;
      target = targetAt(block, block.laps > 1 ? count / (block.laps - 1) : 0);
    }
  }
  return {
    index: i, total: blocks.length, done: i >= blocks.length, block, next: blocks[i + 1] ?? null,
    started: now !== null, blockStart: start, lapsInBlock: count, target, leftMs, leftLaps, results,
  };
}

/**
 * Colour band for a lap's gap to target (seconds, lap minus target):
 * within ±0.3 good, 0.3–0.8 slow, over 0.8 veryslow, over 0.3 fast fast.
 */
export function gapBand(gap) {
  const g = Math.round(gap * 1000) / 1000; // ignore float noise at the edges
  if (g < -0.3) return 'fast';
  if (g <= 0.3) return 'good';
  if (g <= 0.8) return 'slow';
  return 'veryslow';
}

/** "Under blue · 24.0 s", "Under red · 23.0 → 20.0 s", "Rest". */
export function describeBlock(block, target = null) {
  if (!block) return '';
  if (block.kind === 'rest') return 'Rest';
  // No "where" in the plan: just the target.
  const parts = block.where ? [whereText(block.where)] : [];
  if (target !== null && block.from !== undefined) parts.push(`${target.toFixed(1)} s`);
  else if (block.from !== undefined) parts.push(`${block.from.toFixed(1)} → ${block.to.toFixed(1)} s`);
  else if (block.target !== undefined) parts.push(`${block.target.toFixed(1)} s`);
  return parts.join(' · ') || 'Ride';
}

/** "10 min", "8 laps". */
export function blockLength(block) {
  if (!block) return '';
  if (block.min !== undefined) return `${block.min} min`;
  return `${block.laps} ${block.laps === 1 ? 'lap' : 'laps'}`;
}

/** "9:58" for ms left. */
export function formatClock(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** The lines shown on the plan strip. */
export function stripText(plan, p) {
  if (p.done) return { block: 'Plan done', left: '', next: '' };
  const blockLine = `Block ${p.index + 1} of ${p.total} · ${describeBlock(p.block, p.block.from !== undefined && p.started ? p.target : null)}`;
  let left;
  if (p.leftMs !== null) left = `${formatClock(p.leftMs)} left`;
  else left = `${p.leftLaps} ${p.leftLaps === 1 ? 'lap' : 'laps'} left`;
  if (!p.started) left += ' · starts at the first crossing';
  const next = p.next ? `Next: ${describeBlock(p.next)} · ${blockLength(p.next)}` : 'Last block';
  return { block: blockLine, left, next };
}

/** "Under blue" for a known line; other text tidied ("lap_zone" -> "Lap zone"). */
export function whereText(where) {
  if (WHERE_TEXT[where]) return WHERE_TEXT[where];
  const t = String(where).replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** Swatch for the plan strip: a known line, 'rest', 'none' for an unknown line, or null (no line given). */
function swatchFor(block) {
  if (!block) return null;
  if (block.kind === 'rest') return 'rest';
  if (!block.where) return null;
  return WHERE_TEXT[block.where] ? block.where : 'none';
}

/**
 * The pieces of the plan strip for the trackside board, each a short text:
 *   block "Block 2 of 5", line "Under blue", swatch, target "24.0" (or
 *   "22.0 → 24.0" before a ramp starts, ramp true), left "9:30" or "8",
 *   leftUnit "" or "laps", sub "left in block" or "starts at the first crossing",
 *   next "Next: Rest · 2 min" or "Last block", done.
 */
export function boardParts(plan, p) {
  if (p.done) {
    return { done: true, block: `Block ${p.total} of ${p.total}`, doneSub: `${p.total} of ${p.total} blocks`, next: '' };
  }
  const b = p.block;
  const rest = b.kind === 'rest';
  let target = rest ? 'Easy' : '', ramp = false;
  if (!rest) {
    if (b.from !== undefined && !p.started) { target = `${b.from.toFixed(1)} → ${b.to.toFixed(1)}`; ramp = true; }
    else if (p.target !== null) target = p.target.toFixed(1);
  }
  const line = rest ? 'Rest' : (b.where ? whereText(b.where) : 'Ride');
  let left, sub;
  if (p.leftMs !== null) {
    left = formatClock(p.leftMs);
    sub = p.started ? 'left in block' : 'starts at first crossing';
  } else {
    left = String(p.leftLaps);
    sub = p.leftLaps === 1 ? 'lap left' : 'laps left';
  }
  return {
    done: false,
    block: `Block ${p.index + 1} of ${p.total}`,
    line, swatch: swatchFor(b), target, unit: target && !rest ? 's' : '', ramp, rest, left, sub,
    next: p.next ? `Next: ${describeBlock(p.next)} · ${blockLength(p.next)}` : 'Last block',
  };
}

/** Words and mark for a lap's band tag: "▲ Slow +0.5", "✓ On target", "Break". */
export function bandTag(result, decimals = 1) {
  if (!result) return null;
  if (result.break) return { band: 'break', text: 'Break', mark: '–' };
  if (!result.band) return null;
  const g = result.gap;
  const gap = `${g < 0 ? '−' : '+'}${Math.abs(g).toFixed(decimals)}`;
  switch (result.band) {
    case 'good': return { band: 'good', text: '✓ On target', mark: '' };
    case 'slow': return { band: 'slow', text: `▲ Slow ${gap}`, mark: '▲' };
    case 'veryslow': return { band: 'veryslow', text: `▲▲ Too slow ${gap}`, mark: '▲▲' };
    case 'fast': return { band: 'fast', text: `▼ Fast ${gap}`, mark: '▼' };
    default: return null;
  }
}

/**
 * Numbers for the summary after Stop. laps: [{ ms }], results: plan results
 * for the same laps (or []). Without a plan, a lap over 1.5x the median is a
 * break (riders resting at the end). Returns best, average (both over laps
 * that are not breaks), on-target count, and a bar per lap: { h: 1..10, band }.
 */
export function summarize(laps, results = []) {
  const ms = laps.map((l) => l.ms);
  const sorted = [...ms].sort((a, b) => a - b);
  const median = sorted.length ? sorted[sorted.length >> 1] : 0;
  const isBreak = (i) => (results[i] ? !!results[i].break : ms[i] > 1.5 * median);
  const ridden = ms.filter((_, i) => !isBreak(i));
  const best = ridden.length ? Math.min(...ridden) : null;
  const average = ridden.length ? ridden.reduce((a, b) => a + b, 0) / ridden.length : null;
  const scored = results.filter((r) => r && r.band);
  const onTarget = results.length ? { good: scored.filter((r) => r.band === 'good').length, of: scored.length } : null;
  const lo = best ?? 0, hi = ridden.length ? Math.max(...ridden) : 0;
  const bars = ms.map((v, i) => {
    if (isBreak(i)) return { h: 10, band: 'break' };
    const h = hi > lo ? 2 + Math.round((8 * (v - lo)) / (hi - lo)) : 6;
    return { h, band: results[i]?.band ?? null };
  });
  return { count: ms.length, best, average, onTarget, bars };
}
