// Saved sessions for the Sessions tab and the review: numbers, lap colours,
// workout blocks, the recording that goes with a session and where each
// crossing is in its video. No browser APIs, so it is tested in Node.

import { sessionDuration } from './session.js';

/** Laps, best, average and how long a session ran. */
export function sessionStats(s) {
  const ms = s.laps.map((l) => l.ms);
  return {
    count: ms.length,
    bestMs: ms.length ? Math.min(...ms) : null,
    avgMs: ms.length ? ms.reduce((a, b) => a + b, 0) / ms.length : null,
    durationMs: sessionDuration(s),
  };
}

/**
 * A lap against its target: 'fast', 'ok', 'slow', 'veryslow' (the plan's
 * colours), or null without a target. tolMs: the block's tolerance.
 */
export function lapBand(ms, targetMs, tolMs = 300) {
  if (!targetMs) return null;
  const d = ms - targetMs, tol = tolMs || 300;
  if (d < -tol) return 'fast';
  if (d <= tol) return 'ok';
  if (d <= tol + 500) return 'slow';
  return 'veryslow';
}

/**
 * The laps in their workout blocks: [{ label, laps }]. Laps carry iv (the
 * block they were ridden in) when the session was a workout; without that
 * everything is one group with no label.
 */
export function lapGroups(s) {
  const ivs = s.workout?.ivs;
  if (!ivs || !s.laps.some((l) => Number.isInteger(l.iv))) return [{ label: null, iv: null, laps: s.laps.slice() }];
  const out = [];
  for (const l of s.laps) {
    const iv = Number.isInteger(l.iv) ? l.iv : null;
    let g = out[out.length - 1];
    if (!g || g.iv !== iv) {
      const b = iv === null ? null : ivs[iv];
      g = { iv, label: b ? `Block ${iv + 1} · ${b.label}` : null, rest: !!b?.rest, laps: [] };
      out.push(g);
    }
    g.laps.push(l);
  }
  return out;
}

const startMsOf = (rec) => Date.parse(rec.startedAt);

/**
 * The recording made with session s: the one it names (recId), or for older
 * sessions the recording that was running when Start was tapped.
 */
export function matchRecording(s, recs) {
  if (s.recId) return recs.find((r) => r.id === s.recId) || null;
  const t = s.createdAt;
  let best = null;
  for (const r of recs) {
    const a = startMsOf(r);
    const b = r.endedAt ? Date.parse(r.endedAt) : a + 6 * 3600_000;
    if (!(a - 5000 <= t && t <= b)) continue;
    if (!best || a > startMsOf(best)) best = r;
  }
  return best;
}

/** Recordings no session points at (Record + time with no laps, or older ones). */
export function loneRecordings(sessions, recs) {
  const used = new Set(sessions.map((s) => matchRecording(s, recs)?.id).filter(Boolean));
  return recs.filter((r) => !used.has(r.id));
}

/**
 * Where crossing `key` (0 = start, n = lap n) is in the recording's video:
 * { n: part number, sec: seconds into it, file } or null.
 */
export function videoAt(rec, key) {
  if (!rec?.log?.events || !rec.parts?.length) return null;
  let ev = null;
  for (const e of rec.log.events) {
    if (key === 0 ? e.type === 'start' : e.type === 'lap' && e.lap === key) ev = e;
  }
  if (!ev) return null;
  let part = null;
  for (const p of rec.parts) if (p.startMs <= ev.ms) part = p;
  part ||= rec.parts[0];
  return { n: part.n, sec: Math.max(0, (ev.ms - part.startMs) / 1000), file: part.file || null };
}

/** "This week", "Last week", then "November 2026", newest first. */
export function groupSessions(list, now = Date.now()) {
  const d = new Date(now);
  const monday = new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7)).getTime();
  const lastMonday = monday - 7 * 86400_000;
  const groups = [];
  for (const s of list) {
    const t = s.startedAt ?? s.createdAt;
    const label = t >= monday ? 'This week' : t >= lastMonday ? 'Last week'
      : new Date(t).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
    let g = groups[groups.length - 1];
    if (!g || g.label !== label) { g = { label, items: [] }; groups.push(g); }
    g.items.push(s);
  }
  return groups;
}

/** For each rider id: in how many saved sessions they were, and when last. */
export function riderSeen(sessions) {
  const out = new Map();
  for (const s of sessions) {
    const ids = new Set((s.riders?.riders || []).map((r) => r.id));
    const t = s.startedAt ?? s.createdAt;
    for (const id of ids) {
      const o = out.get(id) || { sessions: 0, last: 0 };
      o.sessions++;
      o.last = Math.max(o.last, t);
      out.set(id, o);
    }
  }
  return out;
}
