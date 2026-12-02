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
