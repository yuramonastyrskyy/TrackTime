// Pacemaker-style blocks in workouts: laps-long blocks, rests, "between"
// ranges, repeats, and plans from a Pacemaker link. Rules: docs/workouts.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseWorkout, unrollWorkout, workoutFromPlan, estimate, kmh, DEFAULT_TOLERANCE_MS } from '../js/workout.js';
import { runWorkout, progressionAt } from '../js/workoutEngine.js';
import { phraseFor } from '../js/workoutVoice.js';

const S = 1000, MIN = 60 * S;
const ev = (type, t) => ({ type, t });
const cross = (...ts) => ts.map((t) => ev('crossing', t));
const every = (lap, n, from = 0) => Array.from({ length: n + 1 }, (_, i) => from + i * lap);
const work = (intervals) => unrollWorkout(parseWorkout({ name: 'T', intervals }).workout);
const said = (snap, w) => snap.cues.map((c) => phraseFor(c, snap, w)).filter(Boolean).map((p) => p.map((x) => x.text).join(' '));

test('a laps block ends at the crossing that completes its last lap', () => {
  const W = work([
    { laps: 3, position: 'corridor', targetMs: 20000, toleranceMs: 300 },
    { durationMs: 5 * MIN, position: 'blue', targetMs: 24000 },
  ]);
  const s = runWorkout(W, [ev('start', 0), ...cross(...every(20 * S, 4))]);
  assert.equal(s.laps.filter((l) => l.interval === 0).length, 3);
  assert.equal(s.laps[3].interval, 1); // the fourth lap is in the next block
  assert.equal(s.intervals[0].endT, 60 * S);
  assert.equal(s.interval.index, 1);
});

test('a laps block gives its notice one lap before and counts down the real laps', () => {
  const W = work([
    { laps: 5, position: 'corridor', targetMs: 20000, countdown: true },
    { durationMs: 5 * MIN, position: 'blue', targetMs: 24000 },
  ]);
  const s = runWorkout(W, [ev('start', 0), ...cross(...every(20 * S, 5))]);
  const next = s.cues.find((c) => c.type === 'nextInterval');
  assert.equal(next.t, 80 * S); // after lap 4 of 5
  assert.equal(next.early, true);
  const counts = s.cues.filter((c) => c.type === 'countdown').map((c) => [c.unit, c.n, c.t / S]);
  assert.deepEqual(counts, [['laps', 4, 20], ['laps', 3, 40], ['laps', 2, 60], ['laps', 1, 80]]);
  assert.ok(said(s, W).includes('Останнє!'));
  // While riding it, laps left instead of time left.
  const mid = runWorkout(W, [ev('start', 0), ...cross(...every(20 * S, 2))], 50 * S);
  assert.equal(mid.interval.remainingLaps, 3);
  assert.equal(mid.interval.remainingMs, null);
});

test('a laps build-up moves its hidden target lap by lap', () => {
  const iv = parseWorkout({ intervals: [{ laps: 4, type: 'progressive', fromMs: 23000, toMs: 20000 }] }).workout.intervals[0];
  assert.deepEqual([0, 1, 2, 3, 9].map((i) => progressionAt(iv, 0, i)), [23000, 22000, 21000, 20000, 20000]);
  const one = parseWorkout({ intervals: [{ laps: 1, type: 'progressive', fromMs: 23000, toMs: 20000 }] }).workout.intervals[0];
  assert.equal(progressionAt(one, 0, 0), 20000);
});

test('a rest has no target and no warnings, but its laps are still called', () => {
  const W = work([
    { durationMs: 1 * MIN, position: 'corridor', targetMs: 24000, toleranceMs: 300 },
    { kind: 'rest', durationMs: 2 * MIN },
    { durationMs: 1 * MIN, position: 'blue', targetMs: 24000, toleranceMs: 300 },
  ]);
  assert.equal(W.intervals[1].targetMs, null);
  assert.equal(W.intervals[1].position, null);
  const s = runWorkout(W, [ev('start', 0), ...cross(0, 24 * S, 48 * S, 72 * S, 110 * S, 150 * S, 190 * S)]);
  const restLaps = s.laps.filter((l) => l.interval === 1);
  assert.ok(restLaps.length > 0);
  assert.ok(restLaps.every((l) => l.check === null));
  assert.ok(!s.deviations.some((d) => d.interval === 1));
  const words = said(s, W);
  assert.ok(words.includes('Наступне під синю!')); // the block after the rest is announced
  assert.ok(words.includes('вісім-нуль'));             // a 38 s rest lap is still called
});

test('between two times: the middle is the target, half the gap the tolerance', () => {
  const W = work([{ durationMs: 5 * MIN, position: 'blue', rangeMs: [25000, 24000] }]);
  const iv = W.intervals[0];
  assert.deepEqual([iv.rangeMs, iv.targetMs, iv.toleranceMs], [[24000, 25000], 24500, 500]);
  const s = runWorkout(W, [ev('start', 0), ...cross(0, 24 * S, 49.01 * S, 74 * S)]);
  assert.deepEqual(s.laps.map((l) => l.check.ok), [true, false, true]); // 24.00 ok, 25.01 out, 24.99 ok
  assert.ok(said(s, W).includes('Треба чотири-п\'ять!'));
  assert.match(parseWorkout({ intervals: [{ durationMs: MIN, rangeMs: [24000, 24000] }] }).error, /differ/);
});

test('repeats unroll round by round, with where they are', () => {
  const w = parseWorkout({ name: 'R', intervals: [
    { durationMs: 10 * MIN, position: 'corridor', targetMs: 23000 },
    { kind: 'set', times: 4, intervals: [
      { durationMs: 3 * MIN, position: 'blue', rangeMs: [24000, 25000] },
      { laps: 6, position: 'corridor', targetMs: 20000 },
      { kind: 'rest', durationMs: 2 * MIN },
    ] },
  ] }).workout;
  const u = unrollWorkout(w);
  assert.equal(u.intervals.length, 13);
  const r2b1 = u.intervals[4];
  assert.deepEqual([r2b1.round, r2b1.rounds, r2b1.inRound, r2b1.ofRound, r2b1.step], [2, 4, 1, 3, 1]);
  assert.equal(u.intervals[0].round, null);
  const e = estimate(w);
  assert.ok(e.ms > 0 && e.laps > 0);
});

test('repeat limits as in Pacemaker', () => {
  const ride = { durationMs: MIN, targetMs: 23000 };
  assert.match(parseWorkout({ intervals: [{ kind: 'set', times: 1, intervals: [ride] }] }).error, /2–20 times/);
  assert.match(parseWorkout({ intervals: [{ kind: 'set', times: 21, intervals: [ride] }] }).error, /2–20 times/);
  assert.match(parseWorkout({ intervals: [{ kind: 'set', times: 2, intervals: [{ kind: 'rest', durationMs: MIN }] }] }).error, /no block to ride/);
  assert.match(parseWorkout({ intervals: [{ kind: 'set', times: 2, intervals: [{ kind: 'set', times: 2, intervals: [ride] }] }] }).error, /repeat inside a repeat/);
  assert.match(parseWorkout({ intervals: [{ kind: 'rest', durationMs: MIN }] }).error, /no block to ride/);
  assert.match(parseWorkout({ intervals: [{ laps: 501 }] }).error, /1–500 laps/);
});

test('a Pacemaker plan rides as a workout, with Pacemaker limits', () => {
  const plan = { id: 'p1', name: 'Plan', blocks: [
    { kind: 'ride', min: 10, where: 'corridor', target: 23 },
    { kind: 'rest', min: 3 },
    { kind: 'ride', laps: 6, where: 'blue', range: [24, 25] },
    { kind: 'ride', laps: 8, where: 'red', target: 11.25 },
    { kind: 'ride', min: 5, where: 'any', from: 23, to: 20 },
  ] };
  const r = workoutFromPlan(plan);
  assert.ok(r.workout, r.error);
  const [a, b, c, d, e] = r.workout.intervals;
  assert.deepEqual([a.durationMs, a.position, a.targetMs, a.toleranceMs], [600000, 'corridor', 23000, DEFAULT_TOLERANCE_MS]);
  assert.equal(b.kind, 'rest');
  assert.deepEqual([c.laps, c.position, c.targetMs, c.toleranceMs], [6, 'blue', 24500, 500]);
  assert.deepEqual([d.position, d.targetMs], ['corridor', 11250]); // outside the editor's 13–27, fine in a plan
  assert.deepEqual([e.type, e.position, e.countdown], ['progressive', null, true]);
});

test('km/h on Pacemaker\'s lap lengths', () => {
  assert.equal(kmh(23000, 'corridor').toFixed(1), '39.3');
  assert.equal(kmh(20000, 'corridor').toFixed(1), '45.2');
  assert.equal(kmh(24000, 'blue').toFixed(1), '38.9');
  assert.equal(kmh(24000, 'middle').toFixed(1), '38.3');
  assert.equal(kmh(22000, 'above').toFixed(1), '43.9');
  assert.equal(kmh(23000, null), null);
});
