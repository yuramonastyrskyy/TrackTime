// Tests for correcting the latest lap (LapCounter in js/detector.js) and how
// the correction feeds the workout engine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { LapCounter } from '../js/detector.js';
import { runWorkout, crossingEvents } from '../js/workoutEngine.js';
import { warmupPreset, shorthand } from '../js/workout.js';

const S = 1000;

test('edit changes only the latest lap and times the next from there', () => {
  const c = new LapCounter(14000);
  c.crossing(0); c.crossing(24 * S); c.crossing(48.4 * S);
  const r = c.editLast(24.1 * S);
  assert.deepEqual([r.lap, r.ms, r.at, r.was], [2, 24.1 * S, 48.1 * S, { ms: 24.4 * S, at: 48.4 * S }]);
  assert.equal(c.laps[0].ms, 24 * S); // older lap untouched
  assert.equal(c.laps[1].edited, true);
  assert.equal(c.lastTime, 48.1 * S);
  assert.equal(c.crossing(72.1 * S).ms, 24 * S);
});

test('edit refuses what cannot be a lap', () => {
  const c = new LapCounter(14000);
  assert.equal(c.editLast(24 * S), null); // no lap yet
  c.crossing(0); c.crossing(24 * S);
  assert.equal(c.editLast(0), null);
  assert.equal(c.editLast(-1), null);
  assert.equal(c.editLast(NaN), null);
  assert.equal(c.editLast(30 * S, 25 * S), null); // would end after now
  assert.equal(c.laps[0].ms, 24 * S);
  assert.ok(c.editLast(23 * S, 25 * S));
});

test('undo after an edit restores the clock', () => {
  const c = new LapCounter(14000);
  c.crossing(0); c.crossing(24 * S); c.editLast(25 * S);
  c.undoLast();
  assert.equal(c.lastTime, 0);
  assert.equal(c.laps.length, 0);
  assert.equal(c.crossing(24 * S).ms, 24 * S);
});

test('the workout engine follows edits and undos (latest lap only)', () => {
  const W = warmupPreset();
  const c = new LapCounter(14000);
  c.crossing(0); c.crossing(24 * S); c.crossing(47.2 * S);
  const snap = () => runWorkout(W, [{ type: 'start', t: -1 }, ...crossingEvents(c)], 50 * S);
  assert.equal(shorthand(snap().lastLap.ms), '3.2');
  c.editLast(23.9 * S);
  assert.deepEqual(snap().laps.map((l) => l.ms), [24 * S, 23.9 * S]);
  assert.equal(shorthand(snap().lastLap.ms), '3.9'); // current pace follows the edit
  c.undoLast();
  assert.equal(snap().laps.length, 1);
  assert.equal(snap().lapStartT, 24 * S);
  assert.deepEqual(crossingEvents(new LapCounter()), []);
});

test('pause: the lap counter restarts the lap, like the workout engine', async () => {
  const { LapCounter } = await import('../js/detector.js');
  const { runWorkout, crossingEvents } = await import('../js/workoutEngine.js');
  const { parseWorkout, unrollWorkout } = await import('../js/workout.js');
  const c = new LapCounter(14000);
  c.crossing(0); c.crossing(24000);
  c.restartNext();                        // Pause tapped at 30 s
  assert.equal(c.crossing(90000).type, 'restart');
  assert.equal(c.crossing(114000).type, 'lap');
  assert.deepEqual(c.laps.map((l) => l.ms), [24000, 24000]);
  assert.deepEqual(c.restarts, [90000]);
  const W = unrollWorkout(parseWorkout({ intervals: [{ durationMs: 600000, targetMs: 24000 }] }).workout);
  const s = runWorkout(W, [{ type: 'start', t: 0 }, { type: 'pause', t: 30000 }, { type: 'resume', t: 80000 }, ...crossingEvents(c)]);
  assert.deepEqual(s.laps.map((l) => l.ms), [24000, 24000]); // both sides agree
  // Undo the lap, then the restart: the next crossing restarts again.
  assert.equal(c.undoLast().lap, 2);
  assert.deepEqual(c.undoLast(), { restart: true, at: 90000 });
  assert.equal(c.lastTime, 24000);
  assert.equal(c.crossing(95000).type, 'restart');
  // Nothing to restart before the first crossing.
  const d = new LapCounter(14000);
  d.restartNext();
  assert.equal(d.crossing(0).type, 'start');
  assert.equal(d.crossing(20000).type, 'lap');
});
