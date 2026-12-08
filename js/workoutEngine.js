// The workout engine: where a workout stands, worked out from what happened.
// No browser APIs (like workout.js), so it is tested in Node with made-up
// times and no waiting. Rules: docs/workouts.md.
//
// The engine keeps no hidden state. The app keeps a list of events, and
// runWorkout(workout, events, now) replays them from the start every time.
// So the same events always give the same answer, an event that arrives late
// still lands in its place, and undoing or editing the latest lap is just a
// changed list (which also rolls back a transition that lap caused).
//
// Events, each with t in ms on the detector clock (the clock crossings come
// on, see onCrossing in app.js; it only moves forward):
//   { type: 'start',    t }  Start tapped: wait for the first crossing.
//   { type: 'crossing', t }  A counted crossing from the lap timing (the
//                             14 s window and any undo or edit happen
//                             before this; see crossingEvents).
//   { type: 'skip',     t }  End the current interval at the next crossing.
//   { type: 'pause',    t }
//   { type: 'resume',   t }
//   { type: 'finish',   t }  Ends the workout (manual Finish).
// Events are taken in time order. At the same t: start, crossing, skip,
// pause, resume, finish, then the order they were given in.
//
// States: idle (not started) -> waiting (started, no crossing yet) ->
// running <-> paused -> completed. waiting can also be paused.
//
// Clocks:
//   workout active time: from the first crossing, without pauses.
//   interval active time: from the interval's start, without pauses.
//   lap: between two counted crossings. A pause drops the lap in progress:
//     the first crossing after resume starts a new lap and records none.
// A paused clock stands still, so it can never newly reach an interval's
// length; a length reached before the pause stays reached.
//
// Intervals and transitions:
//   The first interval starts at the first crossing. An interval's length is
//   a minimum: once reached (or once Skip is tapped), the interval ends at the
//   next counted crossing, never mid-lap; that crossing starts the next
//   interval. The lap it completes belongs to the interval that ends. After
//   the last interval the workout is completed and the clocks stop.
//   Advance notice: at each crossing the engine predicts the next one from the
//   mean of the last 3 laps. If that lands at or after the interval's length,
//   the next interval's instruction is cued now, one lap ahead. If the notice
//   was missed (laps varied, or Skip mid-lap), it is cued at the transition,
//   after the lap. A prediction never delays a transition.
//
// Pace and targets (all raw ms; the shorthand is only for showing/saying):
//   current pace: the latest completed lap. No averaging.
//   deviation: every lap of a steady interval with a target and a tolerance
//     is checked on its own (|lap - target| > tolerance is out). Each lap
//     out gives its own deviation event. Progressive intervals give none.
//   progression: a progressive interval's target moves linearly from fromMs
//     to toMs over the interval's active time, starting at the crossing that
//     starts its first lap (its start), and reaches toMs at its length. It
//     stands still while paused. It is never shown or said. Each build-up lap
//     is checked against it (target at the middle of the lap, or lap i of n
//     in a laps-long block) with ±0.3 s, for the lap's colour only: the check
//     is marked quiet and gives no deviation event (Yuriy, 2026-12-08).
//
// Completion countdown (intervals with countdown: true, the final
// progressive one): «Три хвилини!» and «Дві хвилини!» when that much active
// time is left (on the clock; one already passed when the interval starts is
// skipped), then at crossings the laps left, predicted from the time left and
// the mean of the last 3 laps: «Чотири кола!», «Три кола!», «Два кола!»,
// «Останнє!». The lap countdown only moves down: no repeats, and if the
// prediction jumps (4 to 2), only the newer one is said. «Закінчили!» is the
// completed cue.
//
// Cues: what happened, in time order, for the voice and the screen. Each has
// a stable id, so a cue already said is never said again, and one whose lap
// was undone disappears:
//   lap, deviation, nextInterval { interval, early }, transition,
//   countdown { unit: 'min'|'laps', n }, completed { reason: 'done'|'finish' }.

import { checkTolerance, shorthand, DEFAULT_TOLERANCE_MS } from './workout.js';
// The workout given to runWorkout is the unrolled one (unrollWorkout in
// workout.js): repeats are written out round by round, so the engine only
// sees plain intervals. An interval is time-long (durationMs, a minimum) or
// laps-long (laps): a laps interval ends at the crossing that completes its
// last lap, gives its advance notice one lap before, and counts down from the
// laps actually left. A rest interval has no target, so no checks.
import { targetAt } from './plan.js';

export const STATES = ['idle', 'waiting', 'running', 'paused', 'completed'];

/** Laps used to predict the next crossing. */
export const FORECAST_LAPS = 3;
/** Countdown: minutes said on the clock, and the most laps counted down. */
export const COUNTDOWN_MINUTES = [3, 2];
export const COUNTDOWN_LAPS = 4;

/**
 * The counted crossings of the lap timing (a LapCounter: startTime and laps,
 * already corrected) as crossing events. After an undo or an edit the list
 * simply changes, and replaying it updates everything that follows.
 */
export function crossingEvents({ startTime, laps, restarts = [] }) {
  if (startTime === null || startTime === undefined) return [];
  return [{ type: 'crossing', t: startTime }, ...laps.map((l) => ({ type: 'crossing', t: l.at })),
    ...restarts.map((t) => ({ type: 'crossing', t }))];
}
const ORDER = { start: 0, crossing: 1, skip: 2, pause: 3, resume: 4, finish: 5 };

/**
 * Replays the events and returns a snapshot for time `now` (detector clock,
 * ms; leave out to read it at the newest event).
 */
export function runWorkout(workout, events = [], now = null) {
  const rejected = [];
  const reject = (e, why) => rejected.push({ ...e, why });
  const sorted = [];
  events.forEach((e, i) => {
    if (!e || !Object.hasOwn(ORDER, e.type) || !Number.isFinite(e.t)) reject(e ?? {}, 'not an event');
    else sorted.push({ e, i });
  });
  sorted.sort((a, b) => a.e.t - b.e.t || ORDER[a.e.type] - ORDER[b.e.type] || a.i - b.i);

  const ivs = workout.intervals;
  let state = 'idle';
  let anchorT = null;      // first crossing: the workout clock starts
  let pausedAt = null, resumeTo = null;
  let pausedMs = 0;        // paused time after the anchor
  let endT = null;         // completed: where the clocks stopped
  let lapFrom = null;      // the crossing the lap in progress started at
  let lastCrossT = null, lastT = null;
  const laps = [], pauses = [], cues = [];
  // The current interval.
  let index = 0, ivStartT = null, ivPausedMs = 0, skipAt = null, noticeGiven = false;
  let ivPauses = [], lapsSaid = Infinity; // this interval's pauses; lowest lap count said
  const done = [];         // intervals that ended: { index, startT, endT, activeMs, skipped }

  const lapsInInterval = () => laps.reduce((k, l) => k + (l.interval === index ? 1 : 0), 0);
  // Has the current interval reached its length (time, or laps ridden)?
  const lengthReached = (t) => (ivs[index].laps ? lapsInInterval() >= ivs[index].laps : ivActiveAt(t) >= ivs[index].durationMs);
  const ivActiveAt = (t) => (ivStartT === null ? 0 : t - ivStartT - ivPausedMs);
  const forecastMs = () => {
    const recent = laps.slice(-FORECAST_LAPS);
    return recent.length ? recent.reduce((n, l) => n + l.ms, 0) / recent.length : null;
  };
  const startInterval = (t) => { ivStartT = t; ivPausedMs = 0; skipAt = null; noticeGiven = false; ivPauses = []; lapsSaid = Infinity; };
  // Laps left in a countdown interval, said at a crossing when it goes down.
  const lapCountdown = (t) => {
    const iv = ivs[index];
    if (!iv.countdown) return;
    let n = null;
    if (skipAt !== null) n = 1;
    else if (iv.laps) n = iv.laps - lapsInInterval(); // the laps actually left
    else {
      const f = forecastMs(), left = iv.durationMs - ivActiveAt(t);
      if (f !== null && f > 0) n = Math.max(1, Math.ceil(left / f));
    }
    if (n === null || n > COUNTDOWN_LAPS || n >= lapsSaid) return;
    lapsSaid = n;
    cues.push({ id: `laps:${index}:${n}`, type: 'countdown', t, unit: 'laps', n, interval: index });
  };
  // Minutes left in a countdown interval, on its clock, up to time `untilT`.
  const minuteCues = (untilT, openPauseFrom = null) => {
    const iv = ivs[index];
    if (!iv.countdown || ivStartT === null || !iv.durationMs) return; // minutes only on time-long intervals
    for (const m of COUNTDOWN_MINUTES) {
      const at = iv.durationMs - m * 60000; // interval active time when m minutes are left
      if (at < 0) continue;                 // already less left when it started
      let t = ivStartT + at;
      for (const p of ivPauses) if (p.from < t) t += p.to - p.from;
      if (openPauseFrom !== null && openPauseFrom < t) continue; // frozen before it
      if (t <= untilT) cues.push({ id: `min:${index}:${m}`, type: 'countdown', t, unit: 'min', n: m, interval: index });
    }
  };
  const cueNext = (t, early) => {
    if (noticeGiven || index + 1 >= ivs.length) return;
    noticeGiven = true;
    cues.push({ id: `next:${index + 1}`, type: 'nextInterval', t, interval: index + 1, early });
  };

  for (const { e } of sorted) {
    lastT = e.t;
    switch (e.type) {
      case 'start':
        if (state !== 'idle') { reject(e, 'already started'); break; }
        state = 'waiting';
        break;
      case 'crossing': {
        if (state === 'idle') { reject(e, 'not started'); break; }
        if (state === 'paused') { reject(e, 'paused'); break; }
        if (state === 'completed') { reject(e, 'completed'); break; }
        if (e.t === lastCrossT) { reject(e, 'duplicate'); break; }
        lastCrossT = e.t;
        if (state === 'waiting') {
          state = 'running';
          anchorT = lapFrom = e.t;
          startInterval(e.t);
          break;
        }
        // 1. The lap this crossing completes, in the interval it was ridden in.
        if (lapFrom !== null) {
          const ms = e.t - lapFrom, iv = ivs[index];
          // Steady rides are checked against their tolerance. A build-up lap is
          // checked against the moving target with the default ±0.3 s, for its
          // colour only (quiet: no deviation warning). A rest is not checked.
          let check = null;
          if (iv.kind !== 'rest' && iv.type === 'steady') check = checkTolerance(ms, iv.targetMs, iv.toleranceMs);
          else if (iv.kind !== 'rest' && iv.type === 'progressive') {
            const target = progressionAt(iv, ivActiveAt(e.t) - ms / 2, lapsInInterval());
            check = checkTolerance(ms, target, DEFAULT_TOLERANCE_MS);
            if (check) Object.assign(check, { targetMs: target, quiet: true });
          }
          const lap = { n: laps.length + 1, ms, at: e.t, interval: index, check };
          laps.push(lap);
          cues.push({ id: `lap:${lap.n}`, type: 'lap', t: e.t, lap: lap.n, ms });
          if (check && !check.ok && !check.quiet) cues.push({ id: `deviation:${lap.n}`, type: 'deviation', t: e.t, lap: lap.n, side: check.side });
        }
        lapFrom = e.t; // after a resume: just starts the lap
        // 2. Does the interval end here?
        const activeAtT = ivActiveAt(e.t);
        const reachedHere = lengthReached(e.t);
        if (reachedHere || skipAt !== null) {
          minuteCues(e.t);
          cueNext(e.t, false); // the notice was missed: say it now, after the lap
          done.push({ index, startT: ivStartT, endT: e.t, activeMs: activeAtT, skipped: skipAt !== null && !reachedHere });
          cues.push({ id: `transition:${index + 1}`, type: 'transition', t: e.t, from: index, to: index + 1 < ivs.length ? index + 1 : null });
          if (index + 1 >= ivs.length) {
            state = 'completed';
            endT = e.t;
            lapFrom = null;
            cues.push({ id: 'completed', type: 'completed', t: e.t, reason: 'done' });
            break;
          }
          index++;
          startInterval(e.t);
          lapCountdown(e.t);
          break;
        }
        // 3. Advance notice: will the next crossing end the interval?
        if (ivs[index].laps) {
          if (lapsInInterval() + 1 >= ivs[index].laps) cueNext(e.t, true);
        } else {
          const f = forecastMs();
          if (f !== null && activeAtT + f >= ivs[index].durationMs) cueNext(e.t, true);
        }
        lapCountdown(e.t);
        break;
      }
      case 'skip':
        if (state !== 'running' && state !== 'paused') { reject(e, `not running (${state})`); break; }
        if (ivStartT === null) { reject(e, 'not started'); break; }
        if (skipAt !== null) { reject(e, 'already skipping'); break; }
        skipAt = e.t;
        break;
      case 'pause':
        if (state !== 'running' && state !== 'waiting') { reject(e, `not running (${state})`); break; }
        resumeTo = state;
        state = 'paused';
        pausedAt = e.t;
        lapFrom = null; // the lap in progress is dropped
        break;
      case 'resume':
        if (state !== 'paused') { reject(e, `not paused (${state})`); break; }
        if (anchorT !== null) { pausedMs += e.t - pausedAt; ivPausedMs += e.t - pausedAt; ivPauses.push({ from: pausedAt, to: e.t }); }
        pauses.push({ from: pausedAt, to: e.t });
        state = resumeTo;
        pausedAt = null;
        break;
      case 'finish':
        if (state === 'idle' || state === 'completed') { reject(e, `nothing to finish (${state})`); break; }
        if (state === 'paused') pauses.push({ from: pausedAt, to: e.t });
        endT = state === 'paused' ? pausedAt : e.t;
        minuteCues(endT);
        state = 'completed';
        lapFrom = null;
        cues.push({ id: 'completed', type: 'completed', t: e.t, reason: 'finish' });
        break;
    }
  }

  // Where the clocks stand: stopped while paused or completed, else now.
  let clockT;
  if (state === 'paused') clockT = pausedAt;
  else if (state === 'completed') clockT = endT;
  else clockT = Math.max(now ?? lastT ?? 0, lastT ?? 0);
  const activeMs = anchorT === null ? 0 : Math.max(0, clockT - anchorT - pausedMs);
  // Minutes passed in the current interval up to now (frozen while paused).
  if (state === 'running') minuteCues(clockT);
  else if (state === 'paused') minuteCues(clockT, pausedAt);
  // Time order; at the same time, the order they happened in.
  cues.forEach((c, i) => { c.i = i; });
  cues.sort((a, b) => a.t - b.t || a.i - b.i);
  cues.forEach((c) => { delete c.i; });

  // The interval to show: the current one, or the last one once completed.
  const finishedAll = done.length === ivs.length;
  const shown = finishedAll ? done[done.length - 1] : null;
  const curIndex = finishedAll ? ivs.length - 1 : index;
  const iv = ivs[curIndex];
  const intervalActiveMs = shown ? shown.activeMs : Math.max(0, ivActiveAt(clockT));
  const lapsHere = laps.filter((l) => l.interval === curIndex).length;
  const reached = ivStartT !== null && (iv.laps ? lapsHere >= iv.laps : intervalActiveMs >= iv.durationMs);
  let status;
  if (shown) status = 'done';
  else if (ivStartT === null) status = 'pending';
  else if (state === 'completed') status = 'partial';
  else status = reached ? 'eligible' : 'active';
  const lastLap = laps.length ? laps[laps.length - 1] : null;

  // Every interval for the summary: done, partial (Finish tapped) or not started.
  const intervals = ivs.map((_, i) => {
    const d = done.find((x) => x.index === i);
    const lapsIn = laps.filter((l) => l.interval === i).length;
    if (d) return { index: i, status: d.skipped ? 'skipped' : 'done', startT: d.startT, endT: d.endT, activeMs: d.activeMs, laps: lapsIn };
    if (i === index && ivStartT !== null) {
      return { index: i, status: state === 'completed' ? 'partial' : 'current', startT: ivStartT, endT: state === 'completed' ? endT : null, activeMs: intervalActiveMs, laps: lapsIn };
    }
    return { index: i, status: 'not started', startT: null, endT: null, activeMs: 0, laps: 0 };
  });

  return {
    state,
    anchorT,
    activeMs,
    pausedSince: state === 'paused' ? pausedAt : null,
    pauses,
    interval: {
      index: curIndex,
      total: ivs.length,
      startT: shown ? shown.startT : ivStartT,
      activeMs: intervalActiveMs,
      // Time-long: time left; laps-long: laps left (the other is null).
      remainingMs: iv.laps ? null : Math.max(0, iv.durationMs - intervalActiveMs),
      remainingLaps: iv.laps ? Math.max(0, iv.laps - lapsHere) : null,
      laps: lapsHere,
      kind: iv.kind ?? 'ride',
      round: iv.round ?? null, rounds: iv.rounds ?? null, inRound: iv.inRound ?? null, ofRound: iv.ofRound ?? null,
      // 'eligible': the length is reached (or Skip tapped); it ends at the next crossing.
      status: !shown && skipAt !== null && status === 'active' ? 'eligible' : status,
      skipRequested: !shown && skipAt !== null,
      type: iv.type,
      position: iv.position,
      // Steady target and tolerance, shown as "4.0 · 24.0 s"; null for progressive.
      targetMs: iv.type === 'steady' ? iv.targetMs : null,
      toleranceMs: iv.type === 'steady' ? iv.toleranceMs : null,
      rangeMs: iv.type === 'steady' ? iv.rangeMs ?? null : null,
      // Progressive: the moving target. Kept for the engine; never shown or said.
      progressionMs: progressionAt(iv, intervalActiveMs, lapsHere),
    },
    next: !finishedAll && index + 1 < ivs.length ? { index: index + 1, interval: ivs[index + 1] } : null,
    intervals,
    laps,
    lastLap,
    // Current pace: the latest completed lap, as its shorthand ("3.3").
    pace: lastLap ? { ms: lastLap.ms, shorthand: shorthand(lastLap.ms) } : null,
    // One event per lap outside the tolerance, also several in a row.
    deviations: laps.filter((l) => l.check && !l.check.ok && !l.check.quiet)
      .map((l) => ({ lap: l.n, interval: l.interval, side: l.check.side, diffMs: l.check.diffMs, lapMs: l.ms })),
    forecastMs: forecastMs(),
    cues,
    lapStartT: lapFrom,
    rejected,
  };
}

/**
 * A progressive interval's target. Time-long: after `activeMs` of the
 * interval's active time, linear from fromMs to toMs, reaching toMs at the
 * interval's length and staying there. Laps-long: lap by lap, as in
 * Pacemaker: lap i of n (0-based, `lapsDone` = laps finished) gets
 * from + (to − from)·i/(n−1); a 1-lap interval uses toMs. null for a steady
 * interval or a rest.
 */
export function progressionAt(interval, activeMs, lapsDone = 0) {
  if (!interval || interval.type !== 'progressive') return null;
  if (interval.laps) {
    const n = interval.laps;
    if (n <= 1) return interval.toMs;
    const i = Math.min(n - 1, Math.max(0, lapsDone));
    return interval.fromMs + ((interval.toMs - interval.fromMs) * i) / (n - 1);
  }
  const f = interval.durationMs > 0 ? Math.max(0, activeMs) / interval.durationMs : 1;
  return targetAt({ kind: 'ride', from: interval.fromMs, to: interval.toMs }, f);
}

/**
 * The fastest lap the workout asks for in the lap being ridden (for the auto
 * ignore time, autoIgnoreMs in detector.js): a steady target less its
 * tolerance (a range's fast end), a build-up's moving target, or null (rest,
 * no target, not running).
 */
export function fastTargetMs(snap) {
  const iv = snap?.interval;
  if (!iv || snap.state === 'completed' || snap.state === 'idle' || iv.kind === 'rest') return null;
  if (iv.type === 'steady') return iv.targetMs == null ? null : iv.targetMs - (iv.toleranceMs || 0);
  if (iv.type === 'progressive') return iv.progressionMs ?? null;
  return null;
}
