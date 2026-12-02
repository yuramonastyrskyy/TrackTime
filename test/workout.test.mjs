// Tests for the workout model (js/workout.js): rounding, shorthand, target
// validation, tolerance, positions, voice settings and the Warm-up preset.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  roundTenths, formatTenths, shorthand, checkTolerance, parseTargetSeconds, parseToleranceSeconds,
  parseWorkout, parseInterval, warmupPreset, estimatedDurationMs, effectiveVoice, parseVoice,
  VOICE_FEATURES, TRACK_POSITIONS, positionLabel, positionById,
} from '../js/workout.js';
import { LapCounter } from '../js/detector.js';
import { coachDigitsFor } from '../js/speech.js';

test('rounds a lap to tenths half up', () => {
  assert.equal(formatTenths(24510), '24.5');
  assert.equal(formatTenths(24550), '24.6');
  assert.equal(formatTenths(24000), '24.0');
  assert.equal(formatTenths(24570), '24.6');
  assert.equal(formatTenths(24549), '24.5');
  assert.equal(formatTenths(65249), '1:05.2');
  assert.equal(formatTenths(59960), '1:00.0');
  assert.equal(roundTenths(-1), null);
  assert.equal(roundTenths(NaN), null);
});

test('every x.x5 rounds up, unlike toFixed', () => {
  for (let ms = 10050; ms < 40000; ms += 100) {
    assert.equal(roundTenths(ms), Math.floor(ms / 100) + 1, `${ms} ms`);
  }
  // Camera-clock float noise just under or over the half still rounds up.
  assert.equal(formatTenths(10350 - 1e-7), '10.4');
  assert.equal(formatTenths(10350 + 1e-7), '10.4');
  assert.equal(formatTenths(10349.9), '10.3');
});

test('shorthand: round first, then units and tenths (addendum table)', () => {
  const cases = [
    [24000, '4.0'], [24510, '4.5'], [24540, '4.5'], [24550, '4.6'], [24570, '4.6'],
    [16500, '6.5'], [26500, '6.5'], [19980, '0.0'], [20000, '0.0'], [27000, '7.0'],
    [14000, '4.0'], [28000, '8.0'], [24549.99999, '4.6'],
  ];
  for (const [ms, want] of cases) assert.equal(shorthand(ms), want, `${ms} ms`);
  assert.equal(shorthand(NaN), '');
});

test('the coach call is the shorthand digits', () => {
  assert.deepEqual(coachDigitsFor(shorthand(24000)), [4, 0]); // чотири-нуль
  assert.deepEqual(coachDigitsFor(shorthand(24550)), [4, 6]); // чотири-шість
  assert.deepEqual(coachDigitsFor(shorthand(16500)), [6, 5]); // шість-п'ять
  assert.deepEqual(coachDigitsFor(shorthand(26500)), [6, 5]);
  assert.deepEqual(coachDigitsFor(shorthand(20000)), [0, 0]); // нуль-нуль
  assert.deepEqual(coachDigitsFor(shorthand(23200)), [3, 2]); // три-два
});

test('target input: 13.0–27.0 s inclusive, one decimal, refused never clamped', () => {
  assert.deepEqual(parseTargetSeconds('13.0'), { ms: 13000 });
  assert.deepEqual(parseTargetSeconds('24.0'), { ms: 24000 });
  assert.deepEqual(parseTargetSeconds(24), { ms: 24000 });
  assert.deepEqual(parseTargetSeconds(24.5), { ms: 24500 });
  assert.deepEqual(parseTargetSeconds(' 24,5 '), { ms: 24500 });
  assert.deepEqual(parseTargetSeconds('27.0'), { ms: 27000 });
  assert.match(parseTargetSeconds('12.9').error, /between 13\.0–27\.0 s/);
  assert.match(parseTargetSeconds('27.1').error, /between 13\.0–27\.0 s/);
  assert.match(parseTargetSeconds('24.05').error, /one decimal/);
  assert.match(parseTargetSeconds(24.05).error, /one decimal/);
  for (const bad of ['-24', -24, 'abc', '', '24.', '.5', null, undefined, NaN, Infinity, {}, '2e1']) {
    assert.match(parseTargetSeconds(bad).error, /number of seconds/, String(bad));
  }
});

test('tolerance input: 0.0–5.0 s, one decimal, empty means none', () => {
  assert.deepEqual(parseToleranceSeconds('0.5'), { ms: 500 });
  assert.deepEqual(parseToleranceSeconds('0'), { ms: 0 });
  assert.deepEqual(parseToleranceSeconds('5.0'), { ms: 5000 });
  assert.deepEqual(parseToleranceSeconds(''), { ms: null });
  assert.deepEqual(parseToleranceSeconds(null), { ms: null });
  assert.match(parseToleranceSeconds('5.1').error, /between 0\.0–5\.0 s/);
  assert.match(parseToleranceSeconds('0.25').error, /one decimal/);
  assert.match(parseToleranceSeconds('-0.5').error, /number of seconds/);
});

test('measured laps outside the target range are still recorded', () => {
  const c = new LapCounter(14000);
  c.crossing(0);
  assert.equal(c.crossing(14000).type, 'lap');
  assert.equal(c.crossing(42000).type, 'lap');
  assert.deepEqual(c.laps.map((l) => l.ms), [14000, 28000]);
  assert.equal(shorthand(c.laps[0].ms), '4.0');
  assert.equal(checkTolerance(c.laps[1].ms, 24000, 500).side, 'slow');
});

test('deviation: |lap − target| > tolerance, raw time, both edges inside', () => {
  const t = (ms) => checkTolerance(ms, 24000, 500);
  assert.equal(t(23490).side, 'fast');
  assert.equal(t(23500).ok, true);
  assert.equal(t(24000).ok, true);
  assert.equal(t(24500).ok, true);
  assert.equal(t(24510).side, 'slow');
  // Just outside even though it rounds to 24.5 for the voice.
  assert.equal(t(24500.5).side, 'slow');
  assert.equal(t(23499.9).side, 'fast');
  assert.deepEqual(t(23200), { ok: false, side: 'fast', diffMs: -800 });
  assert.equal(checkTolerance(24000, 24000, 0).ok, true);
  assert.equal(checkTolerance(24001, 24000, 0).ok, false);
});

test('no target or no tolerance means nothing is checked', () => {
  assert.equal(checkTolerance(24000, null, 500), null);
  assert.equal(checkTolerance(24000, 24000, null), null);
  assert.equal(checkTolerance(NaN, 24000, 500), null);
});

test('track positions keep the Ukrainian spoken labels', () => {
  assert.deepEqual(TRACK_POSITIONS.map((p) => p.uk),
    ['Під бортом', 'Під синьою', 'Коридор']); // Pacemaker's three lines, top to bottom
  assert.equal(new Set(TRACK_POSITIONS.map((p) => p.id)).size, TRACK_POSITIONS.length);
  assert.equal(positionLabel('blue', 'uk'), 'Під синьою');
  assert.equal(positionLabel('above'), 'Above blue');
  assert.equal(positionLabel('blue'), 'Below blue');
  assert.equal(positionLabel('lap_zone'), 'lap_zone'); // unknown kept as it came
  assert.equal(positionLabel(null), '');
  assert.equal(positionById('nope'), null);
});

test('the Warm-up preset uses full lap times', () => {
  const w = warmupPreset();
  assert.equal(w.name, 'Розминка');
  assert.equal(w.intervals.length, 3);
  const [a, b, c] = w.intervals;
  assert.deepEqual([a.durationMs, a.type, a.position, a.targetMs, a.toleranceMs], [600000, 'steady', 'corridor', 24000, 500]);
  assert.deepEqual([b.durationMs, b.type, b.position, b.targetMs, b.toleranceMs], [600000, 'steady', 'blue', 24500, null]);
  assert.deepEqual([c.durationMs, c.type, c.position, c.fromMs, c.toMs, c.countdown], [300000, 'progressive', 'corridor', 23000, 20000, true]);
  assert.equal(c.toleranceMs, null);
  assert.equal(a.countdown || b.countdown, false);
  assert.equal(shorthand(a.targetMs), '4.0');
  assert.equal(formatTenths(a.targetMs), '24.0');
  assert.equal(estimatedDurationMs(w), 1500000);
  // A fresh copy each time, so editing one cannot change the seed.
  w.intervals[0].targetMs = 25000;
  assert.equal(warmupPreset().intervals[0].targetMs, 24000);
});

test('parseWorkout requires only the fields that apply', () => {
  const r = parseWorkout({ name: '  Sprint  ', intervals: [{ durationMs: 60000 }] });
  assert.ok(r.workout, r.error);
  assert.equal(r.workout.name, 'Sprint');
  assert.equal(r.workout.intervals[0].type, 'steady');
  assert.equal(r.workout.intervals[0].targetMs, null);
  assert.equal(r.workout.intervals[0].instruction, null);
  assert.deepEqual(r.workout.voice, {});
  assert.equal(parseWorkout({ intervals: [{ durationMs: 60000 }] }).workout.name, 'Workout');
});

test('stored targets outside the range or off the 0.1 s grid are refused', () => {
  assert.ok(parseInterval({ durationMs: 60000, targetMs: 13000 }).interval);
  assert.ok(parseInterval({ durationMs: 60000, targetMs: 27000 }).interval);
  assert.match(parseInterval({ durationMs: 60000, targetMs: 12900 }).error, /target must be/);
  assert.match(parseInterval({ durationMs: 60000, targetMs: 27100 }).error, /target must be/);
  assert.match(parseInterval({ durationMs: 60000, targetMs: 24050 }).error, /target must be/);
  assert.match(parseInterval({ durationMs: 60000, targetMs: '24000' }).error, /target must be/);
  // A shorthand value from an older draft is refused, never turned into 24.0 s.
  assert.match(parseInterval({ durationMs: 60000, targetMs: 4 }).error, /target must be/);
  assert.match(parseInterval({ durationMs: 60000, type: 'progressive', fromMs: 23000, toMs: 12000 }).error, /progressive targets/);
  assert.match(parseInterval({ durationMs: 60000, toleranceMs: 5100 }).error, /tolerance/);
  assert.match(parseInterval({ durationMs: 60000, toleranceMs: -100 }).error, /tolerance/);
});

test('parseWorkout refuses what it cannot use', () => {
  assert.match(parseWorkout(null).error, /could not be read/);
  assert.match(parseWorkout({ v: 2, intervals: [{ durationMs: 1 }] }).error, /newer/);
  assert.match(parseWorkout({ intervals: [] }).error, /no blocks/);
  assert.match(parseWorkout({ intervals: [{ durationMs: 0 }] }).error, /block 1: it has no length/);
  assert.match(parseInterval({ durationMs: 1.5 }).error, /no length/);
  assert.match(parseInterval({ durationMs: 60000, type: 'sprint' }).error, /not an interval type/);
  assert.match(parseInterval({ durationMs: 60000, type: 'progressive', fromMs: 23000 }).error, /start and an end/);
});

test('progressive intervals drop steady-only fields; custom text is kept', () => {
  const { interval } = parseInterval({
    durationMs: 300000, type: 'progressive', fromMs: 23000, toMs: 20000, targetMs: 24000, toleranceMs: 500,
    instruction: ' Наступне — під синю! ',
  });
  assert.equal(interval.targetMs, null);
  assert.equal(interval.toleranceMs, null);
  assert.equal(interval.instruction, 'Наступне — під синю!');
});

test('voice: intervals inherit the workout, overrides win, mute beats all', () => {
  const w = parseWorkout({
    voice: { minutesLeft: false, deviation: true, bogus: false, lapTime: 'yes' },
    intervals: [
      { durationMs: 60000 },
      { durationMs: 60000, voice: { deviation: false, minutesLeft: true } },
    ],
  }).workout;
  assert.deepEqual(w.voice, { deviation: true, minutesLeft: false }); // unknown and non-boolean dropped
  const v0 = effectiveVoice(w, 0);
  assert.equal(v0.lapTime, true);       // default on
  assert.equal(v0.minutesLeft, false);  // from the workout
  assert.equal(v0.deviation, true);
  const v1 = effectiveVoice(w, 1);
  assert.equal(v1.deviation, false);    // interval override
  assert.equal(v1.minutesLeft, true);
  // The override did not change the workout's defaults.
  assert.deepEqual(w.voice, { deviation: true, minutesLeft: false });
  assert.equal(effectiveVoice(w, 0).deviation, true);
  for (const i of [0, 1]) {
    const m = effectiveVoice(w, i, true);
    assert.deepEqual(Object.keys(m), VOICE_FEATURES);
    assert.ok(Object.values(m).every((x) => x === false));
  }
  assert.deepEqual(parseVoice(null), {});
});
