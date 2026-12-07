// Tests for pace, deviation and progression in the workout engine
// (js/workoutEngine.js). Made-up times on the detector clock; nothing waits.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runWorkout, crossingEvents, progressionAt } from '../js/workoutEngine.js';
import { warmupPreset, parseWorkout, shorthand } from '../js/workout.js';
import { LapCounter } from '../js/detector.js';

const S = 1000, MIN = 60 * S;
const W = warmupPreset(); // interval 1: steady 24.0 ± 0.5
const PROG = parseWorkout({ intervals: [{ durationMs: 5 * MIN, type: 'progressive', fromMs: 23000, toMs: 20000 }] }).workout;
const NO_TOL = parseWorkout({ intervals: [{ durationMs: 10 * MIN, targetMs: 24500 }] }).workout;

/** Start at 0, first crossing at 0, then laps of the given lengths. */
function ride(workout, lapMs, extra = [], now = null) {
  let t = 0;
  const evs = [{ type: 'start', t: 0 }, { type: 'crossing', t: 0 }];
  for (const ms of lapMs) { t += ms; evs.push({ type: 'crossing', t }); }
  return runWorkout(workout, [...evs, ...extra], now ?? t);
}

test('current pace is the latest lap only', () => {
  const s = ride(W, [24200, 23900, 23300]);
  assert.deepEqual(s.pace, { ms: 23300, shorthand: '3.3' });
  // Earlier laps make no difference.
  assert.deepEqual(ride(W, [30000, 18000, 23300]).pace, s.pace);
  assert.equal(ride(W, []).pace, null);
  assert.equal(ride(W, [24550]).pace.shorthand, '4.6');
});

test('deviation: both tolerance edges are inside, just outside is out', () => {
  const s = ride(W, [23490, 23500, 24000, 24500, 24510]);
  assert.deepEqual(s.laps.map((l) => l.check.ok), [false, true, true, true, false]);
  assert.deepEqual(s.deviations.map((d) => [d.lap, d.side, d.diffMs]), [[1, 'fast', -510], [5, 'slow', 510]]);
});

test('every lap out of tolerance gives its own event, also in a row', () => {
  const s = ride(W, [25000, 25200, 23000, 24000, 22900]);
  assert.deepEqual(s.deviations.map((d) => [d.lap, d.side]), [[1, 'slow'], [2, 'slow'], [3, 'fast'], [5, 'fast']]);
});

test('the coach example: 23.2 against 24.0 ± 0.5', () => {
  const s = ride(W, [23800, 23200]);
  assert.equal(s.laps[0].check.ok, true); // «Три-вісім.»
  const d = s.deviations[0];
  assert.deepEqual([d.lap, d.side, shorthand(d.lapMs), shorthand(s.interval.targetMs)], [2, 'fast', '3.2', '4.0']);
  assert.equal(s.pace.shorthand, '3.2'); // the same lap that gave the warning
});

test('no tolerance: laps are not checked', () => {
  const s = ride(NO_TOL, [20000, 30000]);
  assert.deepEqual(s.laps.map((l) => l.check), [null, null]);
  assert.deepEqual(s.deviations, []);
  assert.equal(s.interval.targetMs, 24500);
  assert.equal(s.interval.toleranceMs, null);
});

test('progressive intervals give no deviation events and show no target', () => {
  const s = ride(PROG, [26000, 15000, 23000]);
  assert.deepEqual(s.deviations, []);
  assert.ok(!s.cues.some((c) => c.type === 'deviation'));
  assert.ok(s.laps.every((l) => l.check.quiet)); // checked for the colour only
  assert.equal(s.interval.targetMs, null);
  assert.equal(s.pace.shorthand, '3.0'); // lap times still count
});

test('build-up laps are coloured against the target at the middle of the lap, ±0.3 s', () => {
  // 23.0 -> 20.0 over 5 min: mid-lap targets 22.87, 22.665, 22.475
  const s = ride(PROG, [26000, 15000, 22700, 22200]);
  assert.deepEqual(s.laps.map((l) => (l.check.ok ? 'ok' : l.check.side)), ['slow', 'fast', 'ok', 'ok']);
  assert.ok(Math.abs(s.laps[0].check.targetMs - 22870) < 1e-6);
});

test('build-up laps in a laps-long block: lap i of n', () => {
  const w = parseWorkout({ intervals: [{ laps: 4, type: 'progressive', fromMs: 22000, toMs: 19000 }] }).workout;
  const s = ride(w, [22300, 21400, 20500, 18600]); // targets 22, 21, 20, 19
  assert.deepEqual(s.laps.map((l) => (l.check.ok ? 'ok' : l.check.side)), ['ok', 'slow', 'slow', 'fast']);
});

test('progression: linear from the first lap start to the interval length', () => {
  const iv = PROG.intervals[0];
  assert.equal(progressionAt(iv, 0), 23000);
  assert.equal(progressionAt(iv, 2.5 * MIN), 21500);
  assert.equal(progressionAt(iv, 5 * MIN), 20000);
  assert.equal(progressionAt(iv, 7 * MIN), 20000); // stays at the end until the interval ends
  assert.equal(progressionAt(iv, -5), 23000);
  assert.equal(progressionAt(W.intervals[0], 1000), null);
  // In the engine: anchored at the first crossing (the start of the first lap).
  const evs = [{ type: 'start', t: 0 }, { type: 'crossing', t: 10 * S }];
  assert.equal(runWorkout(PROG, evs, 5 * S).interval.progressionMs, 23000); // not started yet
  assert.equal(runWorkout(PROG, evs, 10 * S).interval.progressionMs, 23000);
  assert.equal(runWorkout(PROG, evs, 10 * S + 2.5 * MIN).interval.progressionMs, 21500);
  assert.equal(runWorkout(W, evs, MIN).interval.progressionMs, null);
});

test('progression stands still while paused and goes on after resume', () => {
  const evs = [{ type: 'start', t: 0 }, { type: 'crossing', t: 0 }, { type: 'pause', t: 1 * MIN }];
  const paused = runWorkout(PROG, evs, 1 * MIN).interval.progressionMs;
  assert.equal(paused, 22400);
  assert.equal(runWorkout(PROG, evs, 30 * MIN).interval.progressionMs, paused);
  const resumed = [...evs, { type: 'resume', t: 10 * MIN }];
  assert.equal(runWorkout(PROG, resumed, 10 * MIN).interval.progressionMs, paused);
  assert.equal(runWorkout(PROG, resumed, 11 * MIN).interval.progressionMs, 21800);
});

test('editing the latest lap updates the pace and its deviation', () => {
  const c = new LapCounter(14000);
  c.crossing(0); c.crossing(24 * S); c.crossing(47.2 * S); // 24.0, then 23.2 (out)
  const snap = () => runWorkout(W, [{ type: 'start', t: -1 }, ...crossingEvents(c)], 50 * S);
  assert.equal(snap().pace.shorthand, '3.2');
  assert.equal(snap().deviations.length, 1);
  c.editLast(23.6 * S);
  assert.equal(snap().pace.shorthand, '3.6');
  assert.deepEqual(snap().deviations, []);
  c.undoLast();
  assert.equal(snap().pace.shorthand, '4.0');
});
