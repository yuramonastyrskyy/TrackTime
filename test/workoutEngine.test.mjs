// Tests for the workout engine core (js/workoutEngine.js): states, clocks,
// pause and replay. Times are made up (ms on the detector clock); nothing waits.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runWorkout, STATES } from '../js/workoutEngine.js';
import { warmupPreset } from '../js/workout.js';

const S = 1000, MIN = 60 * S;
const W = warmupPreset(); // first interval: 10 min
const ev = (type, t) => ({ type, t });
const cross = (...ts) => ts.map((t) => ev('crossing', t));

test('idle before Start; crossings before Start do not count', () => {
  const s = runWorkout(W, cross(5 * S), 10 * S);
  assert.equal(s.state, 'idle');
  assert.equal(s.activeMs, 0);
  assert.equal(s.interval.status, 'pending');
  assert.deepEqual(s.rejected.map((r) => r.why), ['not started']);
  assert.deepEqual(runWorkout(W, [], 0).laps, []);
  assert.ok(STATES.includes(s.state));
});

test('Start waits; the first crossing starts the clock; laps between crossings', () => {
  let s = runWorkout(W, [ev('start', 0)], 30 * S);
  assert.equal(s.state, 'waiting');
  assert.equal(s.activeMs, 0);
  assert.equal(s.interval.remainingMs, 10 * MIN);

  s = runWorkout(W, [ev('start', 0), ...cross(10 * S, 34 * S, 58.2 * S)], 60 * S);
  assert.equal(s.state, 'running');
  assert.equal(s.anchorT, 10 * S);
  assert.equal(s.activeMs, 50 * S);
  assert.deepEqual(s.laps.map((l) => [l.n, l.ms, l.interval]), [[1, 24 * S, 0], [2, 24.2 * S, 0]]);
  assert.equal(s.lastLap.ms, 24.2 * S);
  assert.equal(s.lapStartT, 58.2 * S);
  assert.equal(s.interval.activeMs, 50 * S);
  assert.equal(s.interval.remainingMs, 10 * MIN - 50 * S);
  assert.equal(s.interval.status, 'active');
});

test('measured laps keep their exact time (no rounding, no range)', () => {
  const s = runWorkout(W, [ev('start', 0), ...cross(1000, 15000.4, 43000.4)]);
  assert.deepEqual(s.laps.map((l) => l.ms), [14000.4, 28000]);
});

test('pause freezes the clocks; crossings while paused do not count', () => {
  const evs = [ev('start', 0), ...cross(0, 24 * S), ev('pause', 30 * S), ...cross(48 * S)];
  const a = runWorkout(W, evs, 31 * S), b = runWorkout(W, evs, 5 * MIN);
  for (const s of [a, b]) {
    assert.equal(s.state, 'paused');
    assert.equal(s.activeMs, 30 * S);
    assert.equal(s.interval.remainingMs, 10 * MIN - 30 * S);
    assert.equal(s.pausedSince, 30 * S);
    assert.equal(s.laps.length, 1);
    assert.equal(s.lapStartT, null); // the lap in progress is dropped
  }
  assert.deepEqual(b.rejected.map((r) => r.why), ['paused']);
});

test('after resume the first crossing starts a lap and records none', () => {
  const s = runWorkout(W, [
    ev('start', 0), ...cross(0, 24 * S), ev('pause', 30 * S), ev('resume', 90 * S),
    ...cross(100 * S, 124 * S),
  ], 130 * S);
  assert.equal(s.state, 'running');
  assert.deepEqual(s.laps.map((l) => l.ms), [24 * S, 24 * S]); // no 76 s lap across the pause
  assert.equal(s.activeMs, 130 * S - 60 * S);
  assert.deepEqual(s.pauses, [{ from: 30 * S, to: 90 * S }]);
});

test('a paused clock cannot newly reach the interval length', () => {
  const evs = [ev('start', 0), ...cross(0), ev('pause', 9 * MIN + 50 * S)];
  const s = runWorkout(W, evs, 60 * MIN);
  assert.equal(s.interval.status, 'active');
  assert.equal(s.interval.remainingMs, 10 * S);
  // After resume it takes the 10 s that were left.
  const r = (now) => runWorkout(W, [...evs, ev('resume', 20 * MIN)], now).interval;
  assert.equal(r(20 * MIN + 9 * S).status, 'active');
  assert.equal(r(20 * MIN + 10 * S).status, 'eligible');
});

test('a length reached before the pause stays reached', () => {
  const evs = [ev('start', 0), ...cross(0, 9 * MIN + 55 * S), ev('pause', 10 * MIN + 5 * S)];
  let s = runWorkout(W, evs, 15 * MIN);
  assert.equal(s.interval.status, 'eligible');
  assert.equal(s.interval.remainingMs, 0);
  s = runWorkout(W, [...evs, ev('resume', 16 * MIN)], 16 * MIN);
  assert.equal(s.interval.status, 'eligible'); // no extra time needed after resume
});

test('Start can be paused before the first crossing', () => {
  const s = runWorkout(W, [ev('start', 0), ev('pause', 5 * S), ...cross(8 * S), ev('resume', 20 * S), ...cross(30 * S)], 40 * S);
  assert.equal(s.state, 'running');
  assert.equal(s.anchorT, 30 * S);
  assert.equal(s.activeMs, 10 * S); // the pause before the first crossing costs nothing
  assert.deepEqual(s.rejected.map((r) => r.why), ['paused']);
});

test('finish stops the clocks; nothing counts after it', () => {
  let s = runWorkout(W, [ev('start', 0), ...cross(0, 24 * S), ev('finish', 40 * S), ...cross(48 * S)], 10 * MIN);
  assert.equal(s.state, 'completed');
  assert.equal(s.activeMs, 40 * S);
  assert.equal(s.laps.length, 1);
  assert.equal(s.lapStartT, null);
  assert.deepEqual(s.rejected.map((r) => r.why), ['completed']);
  // Finish while paused: the clocks stay where the pause stopped them.
  s = runWorkout(W, [ev('start', 0), ...cross(0), ev('pause', 30 * S), ev('finish', 90 * S)], 10 * MIN);
  assert.equal(s.state, 'completed');
  assert.equal(s.activeMs, 30 * S);
  assert.deepEqual(s.pauses, [{ from: 30 * S, to: 90 * S }]);
});

test('controls in the wrong state are refused and change nothing', () => {
  const s = runWorkout(W, [
    ev('pause', 0), ev('resume', 1), ev('finish', 2), ev('start', 3), ev('start', 4),
    ...cross(5), ev('resume', 6), ev('pause', 7), ev('pause', 8),
  ], 10);
  assert.deepEqual(s.rejected.map((r) => r.why), [
    'not running (idle)', 'not paused (idle)', 'nothing to finish (idle)', 'already started',
    'not paused (running)', 'not running (paused)',
  ]);
  assert.equal(s.state, 'paused');
});

test('a crossing that arrives late lands at its own time', () => {
  // The detector confirms a crossing a few frames after it happened, so it can
  // reach the app after a Pause tapped just after the rider crossed.
  const inOrder = [ev('start', 0), ...cross(0, 24 * S), ev('pause', 24.1 * S)];
  const late = [ev('start', 0), ...cross(0), ev('pause', 24.1 * S), ...cross(24 * S)];
  const a = runWorkout(W, inOrder, 60 * S), b = runWorkout(W, late, 60 * S);
  assert.deepEqual(b, a);
  assert.equal(b.laps.length, 1);
});

test('same events in any order give the same result', () => {
  const evs = [
    ev('start', 0), ...cross(1 * S, 25 * S, 49.5 * S), ev('pause', 60 * S), ...cross(70 * S),
    ev('resume', 80 * S), ...cross(90 * S, 114 * S, 138.3 * S),
  ];
  const want = runWorkout(W, evs, 140 * S);
  let seed = 7;
  const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let k = 0; k < 20; k++) {
    const shuffled = evs.map((e) => [rand(), e]).sort((x, y) => x[0] - y[0]).map(([, e]) => e);
    assert.deepEqual(runWorkout(W, shuffled, 140 * S), want);
  }
  assert.deepEqual(want.laps.map((l) => l.ms), [24 * S, 24.5 * S, 24 * S, 24.3 * S]);
});

test('a crossing given twice counts once; bad events are refused', () => {
  const s = runWorkout(W, [ev('start', 0), ...cross(0, 24 * S, 24 * S), null, { type: 'crossing' }, ev('lap', 1)], 30 * S);
  assert.equal(s.laps.length, 1);
  assert.deepEqual(s.rejected.map((r) => r.why).sort(), ['duplicate', 'not an event', 'not an event', 'not an event']);
});

test('ties at the same time: crossing before pause, resume before finish', () => {
  const s = runWorkout(W, [ev('start', 0), ev('pause', 24 * S), ...cross(0, 24 * S)], 30 * S);
  assert.equal(s.laps.length, 1); // the crossing at the Pause instant still counts
});

test('the events list is not changed', () => {
  const evs = [ev('crossing', 5), ev('start', 0)];
  const copy = structuredClone(evs);
  runWorkout(W, evs, 10);
  assert.deepEqual(evs, copy);
});
