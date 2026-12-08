// Auto ignore time (autoIgnoreMs in js/detector.js, fastTargetMs in js/workoutEngine.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { autoIgnoreMs, LapCounter } from '../js/detector.js';
import { runWorkout, crossingEvents, fastTargetMs } from '../js/workoutEngine.js';
import { unrollWorkout, parseWorkout } from '../js/workout.js';

const laps = (...s) => s.map((x) => ({ ms: x * 1000 }));
const base = 14000;

test('no lap and no target: the set ignore time', () => {
  assert.equal(autoIgnoreMs({ baseMs: base }), base);
});

test('free riding: shortens for fast laps, never above the set time', () => {
  assert.equal(autoIgnoreMs({ baseMs: base, laps: laps(16, 16.4) }), 12000);
  assert.equal(autoIgnoreMs({ baseMs: base, laps: laps(25, 25) }), base);
  // the faster of the last two laps counts, so one slow lap does not stretch it
  assert.equal(autoIgnoreMs({ baseMs: base, laps: laps(30, 17, 40) }), 12700);
});

test('a 13 s target is not missed (fixed 14 s would skip it)', () => {
  const ms = autoIgnoreMs({ baseMs: base, targetMs: 13000 });
  assert.equal(ms, 9700);
  assert.ok(ms < 13000);
});

test('slow target stretches only once a lap has been seen', () => {
  assert.equal(autoIgnoreMs({ baseMs: base, targetMs: 25000 }), base); // first lap
  assert.equal(autoIgnoreMs({ baseMs: base, targetMs: 25000, laps: laps(25.2, 24.9) }), 18600);
  // riders faster than the plan pull it down
  assert.equal(autoIgnoreMs({ baseMs: base, targetMs: 25000, laps: laps(25, 20) }), 15000);
  // stretch off: never above the set time
  assert.equal(autoIgnoreMs({ baseMs: base, targetMs: 25000, laps: laps(25, 25), stretch: false }), base);
});

test('floor keeps the team behind out, a lower set time still wins', () => {
  assert.equal(autoIgnoreMs({ baseMs: base, laps: laps(9) }), 8000); // a false short lap
  assert.equal(autoIgnoreMs({ baseMs: 5000, laps: laps(20) }), 5000);
});

test('every lap of the 17 Nov field session still counts with the auto window', () => {
  // Lead-team laps from the 2026-11-17 08:04 run (free riding, 25 s and 20 s blocks).
  const real = [25.0, 25.2, 24.9, 24.7, 25.0, 24.9, 24.2, 20.3, 19.9, 20.2, 20.0, 20.0, 20.2, 22.8, 24.8, 24.5, 24.0, 24.6,
    24.6, 24.8, 23.7, 20.2, 20.3, 20.5, 20.6, 20.3, 20.4, 23.3, 25.2, 24.9, 25.0, 25.5, 25.3, 24.4, 24.7, 24.2, 19.8, 20.0,
    20.5, 20.8, 20.4, 18.6, 22.1, 29.0];
  // Even as a workout with matching targets (stretching), a 2-4 s second team is skipped and every lap counts.
  const c = new LapCounter(base);
  let t = 0;
  c.crossing(t);
  for (const s of real) {
    c.ignoreMs = autoIgnoreMs({ baseMs: base, laps: c.laps, targetMs: s >= 23 ? 25000 : 20000 });
    for (const behind of [2000, 4000]) assert.equal(c.crossing(t + behind).type, 'ignored');
    t += s * 1000;
    assert.equal(c.crossing(t).type, 'lap');
  }
  assert.equal(c.laps.length, real.length);
});

test('fastTargetMs: steady less tolerance, range fast end, build-up, rest', () => {
  const parsed = parseWorkout({
    name: 't', intervals: [
      { kind: 'ride', laps: 2, type: 'steady', targetMs: 18000, toleranceMs: 300 },
      { kind: 'ride', laps: 2, type: 'steady', rangeMs: [16000, 17000] },
      { kind: 'rest', laps: 1 },
      { kind: 'ride', laps: 3, type: 'progressive', fromMs: 20000, toMs: 16000 },
    ],
  });
  assert.ok(!parsed.error, parsed.error);
  const w = unrollWorkout(parsed.workout);
  const c = new LapCounter(8000);
  const at = (s) => fastTargetMs(runWorkout(w, [{ type: 'start', t: 0 }, ...crossingEvents(c)], s));
  assert.equal(at(0), 17700); // waiting for the first crossing: first block
  let t = 1000;
  const cross = (s) => { t += s * 1000; c.crossing(t); };
  c.crossing(t);
  assert.equal(at(t), 17700);
  cross(18); cross(18);
  assert.equal(at(t), 16000);
  cross(16.5); cross(16.5);
  assert.equal(at(t), null); // rest
  cross(30);
  assert.equal(at(t), 20000);
  cross(20);
  assert.equal(at(t), 18000);
  assert.equal(fastTargetMs(null), null);
});
