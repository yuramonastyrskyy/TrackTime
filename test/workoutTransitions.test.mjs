// Tests for interval transitions, advance notice, skip, pause across a
// transition and completion in the workout engine (js/workoutEngine.js).
// Includes the brief's required integration scenarios. Made-up times; nothing waits.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runWorkout, crossingEvents } from '../js/workoutEngine.js';
import { warmupPreset, parseWorkout } from '../js/workout.js';
import { LapCounter } from '../js/detector.js';

const S = 1000, MIN = 60 * S;
const W = warmupPreset(); // 10 min steady, 10 min steady, 5 min progressive
const ev = (type, t) => ({ type, t });
const cross = (...ts) => ts.map((t) => ev('crossing', t));
/** Crossings every `lapMs` from `from`, up to and including `to`. */
const every = (lapMs, from, to) => { const out = []; for (let t = from; t <= to; t += lapMs) out.push(t); return out; };
const cueList = (s) => s.cues.filter((c) => c.type !== 'lap' && c.type !== 'deviation').map((c) => [c.type, c.t, c.interval ?? c.to ?? c.reason]);

test('brief: 9:55 then 10:19 — notice at 9:55, transition at 10:19', () => {
  // 24 s laps from 0:43, so crossings at ... 9:31, 9:55, 10:19.
  const ts = every(24 * S, 43 * S, 10 * MIN + 19 * S);
  assert.deepEqual(ts.slice(-3), [9 * MIN + 31 * S, 9 * MIN + 55 * S, 10 * MIN + 19 * S]);
  const s = runWorkout(W, [ev('start', 0), ...cross(0, ...ts)], 10 * MIN + 20 * S);
  assert.deepEqual(cueList(s), [
    ['nextInterval', 9 * MIN + 55 * S, 1],
    ['transition', 10 * MIN + 19 * S, 1],
  ]);
  assert.equal(s.cues.find((c) => c.type === 'nextInterval').early, true);
  // At 9:55 the lap time comes first, then the instruction.
  const at955 = s.cues.filter((c) => c.t === 9 * MIN + 55 * S).map((c) => c.type);
  assert.deepEqual(at955, ['lap', 'nextInterval']);
  assert.equal(s.interval.index, 1);
  assert.equal(s.interval.startT, 10 * MIN + 19 * S);
  // The 9:55 -> 10:19 lap belongs to the interval that ended.
  assert.equal(s.lastLap.interval, 0);
  assert.equal(s.intervals[0].status, 'done');
  assert.equal(s.intervals[0].endT, 10 * MIN + 19 * S);
  // Before 10:19, the interval is eligible but has not moved on.
  const before = runWorkout(W, [ev('start', 0), ...cross(0, ...ts.slice(0, -1))], 10 * MIN + 10 * S);
  assert.equal(before.interval.index, 0);
  assert.equal(before.interval.status, 'eligible');
  assert.equal(before.interval.remainingMs, 0);
});

test('never mid-lap: the length passing between crossings moves nothing', () => {
  const s = runWorkout(W, [ev('start', 0), ...cross(0, ...every(24 * S, 24 * S, 9 * MIN + 48 * S))], 10 * MIN + 11 * S);
  assert.equal(s.interval.index, 0);
  assert.equal(s.interval.status, 'eligible');
  assert.equal(s.cues.filter((c) => c.type === 'transition').length, 0);
});

test('missed notice (a fast lap) is cued at the transition, after the lap', () => {
  // 20 s laps: at 9:36 the forecast says 9:56, before the length, so no
  // notice; the rider then takes 26 s and crosses at 10:02.
  const ts = [...every(20 * S, 20 * S, 9 * MIN + 36 * S), 10 * MIN + 2 * S];
  const s = runWorkout(W, [ev('start', 0), ...cross(0, ...ts)], 10 * MIN + 3 * S);
  const atEnd = s.cues.filter((c) => c.t === 10 * MIN + 2 * S && c.type !== 'deviation').map((c) => [c.type, c.early]);
  assert.deepEqual(atEnd, [['lap', undefined], ['nextInterval', false], ['transition', undefined]]);
  assert.equal(s.cues.filter((c) => c.type === 'nextInterval').length, 1);
});

test('an early notice is not repeated and does not delay the transition', () => {
  // Slow laps predict the end early; then the rider speeds up.
  const ts = [...every(30 * S, 30 * S, 9 * MIN + 30 * S), 9 * MIN + 50 * S, 10 * MIN + 10 * S];
  const s = runWorkout(W, [ev('start', 0), ...cross(0, ...ts)], 10 * MIN + 11 * S);
  const notices = s.cues.filter((c) => c.type === 'nextInterval');
  assert.deepEqual(notices.map((c) => [c.t, c.early]), [[9 * MIN + 30 * S, true]]);
  assert.deepEqual(s.cues.filter((c) => c.type === 'transition').map((c) => c.t), [10 * MIN + 10 * S]);
});

test('no notice without laps to predict from; it then comes at the transition', () => {
  const short = parseWorkout({ intervals: [{ durationMs: 20 * S }, { durationMs: MIN }] }).workout;
  const s = runWorkout(short, [ev('start', 0), ...cross(0, 24 * S)], 25 * S);
  assert.deepEqual(cueList(s), [['nextInterval', 24 * S, 1], ['transition', 24 * S, 1]]);
  assert.equal(s.cues[1].early, false);
});

test('brief: skip does not move mid-lap; it moves at the next crossing', () => {
  const evs = [ev('start', 0), ...cross(0, 24 * S, 48 * S), ev('skip', 60 * S)];
  let s = runWorkout(W, evs, 70 * S);
  assert.equal(s.interval.index, 0);
  assert.equal(s.interval.skipRequested, true);
  assert.equal(s.interval.status, 'eligible');
  s = runWorkout(W, [...evs, ...cross(72 * S)], 73 * S);
  assert.equal(s.interval.index, 1);
  assert.equal(s.intervals[0].status, 'skipped');
  assert.equal(s.lastLap.interval, 0);
  // Skipped mid-lap: the notice is said at the transition, after the lap.
  assert.deepEqual(s.cues.filter((c) => c.t === 72 * S).map((c) => c.type), ['lap', 'nextInterval', 'transition']);
  // A skip applies once, to that interval only.
  s = runWorkout(W, [...evs, ...cross(72 * S, 96 * S)], 97 * S);
  assert.equal(s.interval.index, 1);
  assert.equal(s.interval.skipRequested, false);
});

test('skip is refused before the first crossing and twice in one interval', () => {
  const s = runWorkout(W, [ev('skip', 0), ev('start', 1), ev('skip', 2), ...cross(3), ev('skip', 4), ev('skip', 5)], 6);
  assert.deepEqual(s.rejected.map((r) => r.why), ['not running (idle)', 'not running (waiting)', 'already skipping']);
});

test('skip while paused applies at the first crossing after resume', () => {
  const s = runWorkout(W, [
    ev('start', 0), ...cross(0, 24 * S), ev('pause', 30 * S), ev('skip', 40 * S), ...cross(48 * S),
    ev('resume', 60 * S), ...cross(70 * S),
  ], 71 * S);
  assert.equal(s.interval.index, 1);
  assert.equal(s.interval.startT, 70 * S);
  assert.equal(s.laps.length, 1); // the crossing after resume records no lap
});

test('brief: length reached before pause stays eligible; resume moves at the next crossing', () => {
  // A crossing exactly at 10:00 is "at or after" the length: it moves on.
  const at10 = [ev('start', 0), ...cross(0, ...every(24 * S, 24 * S, 9 * MIN + 36 * S), 10 * MIN)];
  assert.equal(runWorkout(W, at10).interval.index, 1);
  // Last crossing at 9:58, length reached at 10:00, paused at 10:02.
  const evs2 = [ev('start', 0), ...cross(0, ...every(23 * S, 23 * S, 9 * MIN + 58 * S)), ev('pause', 10 * MIN + 2 * S)];
  let s = runWorkout(W, evs2, 20 * MIN);
  assert.equal(s.interval.index, 0);
  assert.equal(s.interval.status, 'eligible');
  s = runWorkout(W, [...evs2, ev('resume', 15 * MIN), ...cross(15 * MIN + 10 * S)], 15 * MIN + 11 * S);
  assert.equal(s.interval.index, 1);
  assert.equal(s.intervals[0].status, 'done');
  // A paused clock cannot newly reach it.
  const evs3 = [ev('start', 0), ...cross(0), ev('pause', 9 * MIN + 59 * S)];
  s = runWorkout(W, [...evs3, ...cross(30 * MIN)], 30 * MIN);
  assert.equal(s.interval.index, 0);
  assert.equal(s.interval.status, 'active');
});

test('interval clocks start at the transition and leave out their own pauses', () => {
  const s = runWorkout(W, [
    ev('start', 0), ...cross(0, 10 * MIN + 5 * S), ev('pause', 11 * MIN), ev('resume', 13 * MIN),
  ], 14 * MIN);
  assert.equal(s.interval.index, 1);
  assert.equal(s.interval.activeMs, 14 * MIN - (10 * MIN + 5 * S) - 2 * MIN);
  assert.equal(s.activeMs, 12 * MIN);
});

test('progression in the last interval starts at its first crossing', () => {
  // Through both 10 min intervals with one long lap each, then into the ramp.
  const s = runWorkout(W, [ev('start', 0), ...cross(0, 10 * MIN, 20 * MIN)], 22.5 * MIN);
  assert.equal(s.interval.index, 2);
  assert.equal(s.interval.type, 'progressive');
  assert.equal(s.interval.progressionMs, 21500); // halfway through 23.0 -> 20.0
  assert.equal(s.interval.targetMs, null);       // never shown
});

test('brief: the final interval\'s crossing completes the workout and stops timing', () => {
  const ts = [10 * MIN + 5 * S, 20 * MIN + 10 * S, 25 * MIN + 12 * S];
  const s = runWorkout(W, [ev('start', 0), ...cross(0, ...ts, 26 * MIN)], 40 * MIN);
  assert.equal(s.state, 'completed');
  assert.equal(s.activeMs, 25 * MIN + 12 * S); // stopped at the last crossing
  assert.equal(s.laps.length, 3);              // the crossing after it does not count
  assert.deepEqual(s.rejected.map((r) => r.why), ['completed']);
  assert.deepEqual(s.intervals.map((i) => i.status), ['done', 'done', 'done']);
  assert.equal(s.interval.status, 'done');
  const end = s.cues.filter((c) => c.t === 25 * MIN + 12 * S).map((c) => c.type);
  assert.deepEqual(end, ['lap', 'transition', 'completed']); // no "next" after the last
  assert.equal(s.next, null);
});

test('Finish mid-interval: partial interval, the rest not started', () => {
  const s = runWorkout(W, [ev('start', 0), ...cross(0, 10 * MIN + 5 * S, 10 * MIN + 29 * S), ev('finish', 12 * MIN)], 30 * MIN);
  assert.equal(s.state, 'completed');
  assert.deepEqual(s.intervals.map((i) => [i.status, i.laps]), [['done', 1], ['partial', 1], ['not started', 0]]);
  assert.equal(s.intervals[1].endT, 12 * MIN);
  assert.equal(s.interval.status, 'partial');
  assert.deepEqual(s.cues.at(-1), { id: 'completed', type: 'completed', t: 12 * MIN, reason: 'finish' });
});

test('undoing the crossing that moved on rolls the transition back', () => {
  const c = new LapCounter(14000);
  c.crossing(0);
  for (let t = 24 * S; t <= 10 * MIN + 19 * S; t += 24 * S) c.crossing(t);
  const snap = () => runWorkout(W, [ev('start', -1), ...crossingEvents(c)], 10 * MIN + 30 * S);
  assert.equal(snap().interval.index, 1);
  c.undoLast();
  const s = snap();
  assert.equal(s.interval.index, 0);
  assert.equal(s.interval.status, 'eligible');
  assert.equal(s.cues.some((x) => x.type === 'transition'), false);
  // Editing the latest lap re-runs the forecast too.
  c.editLast(30 * S);
  assert.ok(snap().forecastMs > 24 * S);
});

test('cue ids are stable and unique', () => {
  const ts = every(24 * S, 24 * S, 26 * MIN);
  const s = runWorkout(W, [ev('start', 0), ...cross(0, ...ts)]);
  const ids = s.cues.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(runWorkout(W, [ev('start', 0), ...cross(0, ...ts)]).cues, s.cues);
  assert.equal(s.state, 'completed');
});
