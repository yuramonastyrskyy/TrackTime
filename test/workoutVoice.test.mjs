// Tests for the workout voice (js/workoutVoice.js) and the completion
// countdown cues (js/workoutEngine.js). A fake player and clock; nothing waits
// on real time.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runWorkout } from '../js/workoutEngine.js';
import { phraseFor, callFor, VoiceQueue, STALE_MS, standardInstruction } from '../js/workoutVoice.js';
import { warmupPreset, parseWorkout } from '../js/workout.js';

const S = 1000, MIN = 60 * S;
const W = warmupPreset();
const ev = (type, t) => ({ type, t });
const cross = (...ts) => ts.map((t) => ev('crossing', t));
const every = (lapMs, from, to) => { const out = []; for (let t = from; t <= to; t += lapMs) out.push(t); return out; };
const text = (parts) => parts && parts.map((p) => p.text).join(' ');
const said = (snap, workout, muted = false) => snap.cues.map((c) => text(phraseFor(c, snap, workout, muted))).filter(Boolean);

test('lap calls are the two shorthand digits', () => {
  assert.deepEqual(callFor(23200), { key: 'coach/32', text: 'три-два' });
  assert.deepEqual(callFor(24550), { key: 'coach/46', text: 'чотири-шість' });
  assert.deepEqual(callFor(20000), { key: 'coach/00', text: 'нуль-нуль' });
  assert.deepEqual(callFor(16500), { key: 'coach/65', text: "шість-п'ять" });
});

test('the coach example: «Три-вісім.» then the warning for 23.2', () => {
  const snap = runWorkout(W, [ev('start', 0), ...cross(0, 23.8 * S, 47 * S)]);
  assert.deepEqual(said(snap, W), ['три-вісім', 'три-два', 'Треба чотири-нуль!']);
  const dev = phraseFor(snap.cues.find((c) => c.type === 'deviation'), snap, W);
  assert.deepEqual(dev.map((p) => p.key), ['coach/need', 'coach/40']);
});

test('the next instruction: by position, and instead of the lap time', () => {
  assert.deepEqual(standardInstruction(W.intervals[1]), [{ key: 'coach/next-blue', text: 'Наступне під синю!' }]);
  assert.equal(text(standardInstruction({ position: 'corridor' })), 'Наступне вниз!');
  assert.deepEqual(standardInstruction({ position: 'middle' }), [{ key: 'coach/next-middle', text: 'Наступне на середину!' }]);
  assert.equal(text(standardInstruction({ position: 'above' })), 'Наступне вгору!');
  assert.equal(standardInstruction({ kind: 'rest' }), null); // nothing before a rest
  // Without a command: the label or the name, by the phone's voice.
  assert.deepEqual(standardInstruction({ position: 'lap_zone', name: null }), [{ key: null, text: 'Наступне lap_zone!' }]);
  assert.equal(text(standardInstruction({ position: null, name: 'Спринт' })), 'Наступне Спринт!');
  assert.equal(text(standardInstruction({ position: null, name: null })), 'Наступне!');
  const ts = every(24 * S, 43 * S, 9 * MIN + 55 * S);
  const snap = runWorkout(W, [ev('start', 0), ...cross(0, ...ts)]);
  assert.equal(snap.cues.at(-1).type, 'nextInterval');
  // The lap before is called; the last one only gives the command, though it has a lap cue too.
  assert.deepEqual(said(snap, W).slice(-2), ['чотири-нуль', 'Наступне під синю!']);
  const last = snap.cues.filter((c) => c.type === 'lap').at(-1);
  assert.equal(last.t, snap.cues.at(-1).t);
  assert.equal(phraseFor(last, snap, W), null);
  // A custom instruction saved in an older workout is ignored.
  const old = parseWorkout({ ...W, intervals: W.intervals.map((iv) => ({ ...iv, instruction: 'Своє' })) }).workout;
  assert.equal(said(runWorkout(old, [ev('start', 0), ...cross(0, ...ts)]), old).at(-1), 'Наступне під синю!');
});

test('the next instruction replaces that lap\'s call and warning, early or at the change', () => {
  const iv = (o) => ({ laps: 2, type: 'steady', targetMs: 24000, toleranceMs: 300, position: 'corridor', ...o });
  const two = (second, voice = {}) => parseWorkout({ voice, intervals: [iv(), second] }).workout;
  const ride = (w, ...more) => said(runWorkout(w, [ev('start', 0), ...cross(0, 26 * S, ...more)]), w);
  const blue = iv({ position: 'blue' });
  // Lap 1 is slow (26.0), one lap before the change: only the command.
  assert.deepEqual(ride(two(blue)), ['Наступне під синю!']);
  // The laps after it are called again, with their warnings.
  assert.deepEqual(ride(two(blue), 52 * S), ['Наступне під синю!', 'шість-нуль', 'Треба чотири-нуль!']);
  // Nothing said for the next one: the lap is called.
  assert.deepEqual(ride(two(blue, { nextInterval: false })), ['шість-нуль', 'Треба чотири-нуль!']);
  assert.deepEqual(ride(two({ kind: 'rest', laps: 2 })), ['шість-нуль', 'Треба чотири-нуль!']);
  // Notice missed (Skip mid-lap): said at the change, instead of that lap.
  const w = parseWorkout({ intervals: [iv({ laps: 5 }), blue] }).workout;
  const snap = runWorkout(w, [ev('start', 0), ...cross(0), ev('skip', 10 * S), ...cross(26 * S)]);
  assert.deepEqual(said(snap, w), ['Наступне під синю!']);
});

test('voice settings: features off say nothing, interval overrides win', () => {
  const ts = every(23 * S, 23 * S, 2 * MIN);
  const evs = [ev('start', 0), ...cross(0, ...ts)];
  const off = parseWorkout({ ...W, voice: { lapTime: false, deviation: false } }).workout;
  assert.deepEqual(said(runWorkout(off, evs), off), []);
  const back = parseWorkout({ ...off, intervals: [{ ...off.intervals[0], voice: { deviation: true } }, ...off.intervals.slice(1)] }).workout;
  const s = said(runWorkout(back, evs), back);
  assert.ok(s.length > 0 && s.every((x) => x.startsWith('Треба')));
  assert.deepEqual(back.voice, { lapTime: false, deviation: false }); // defaults untouched
});

test('mute says nothing but the engine still sees every deviation', () => {
  const snap = runWorkout(W, [ev('start', 0), ...cross(0, 23 * S, 46 * S)]);
  assert.equal(snap.deviations.length, 2);
  assert.deepEqual(said(snap, W, true), []);
});

// The whole Warm-up at steady 24 s laps: interval 3 runs 20:00 -> 25:12.
const fullRide = () => runWorkout(W, [ev('start', 0), ...cross(0, ...every(24 * S, 24 * S, 26 * MIN))]);

test('countdown in the final interval, in the coach\'s order', () => {
  const snap = fullRide();
  const cd = snap.cues.filter((c) => c.type === 'countdown' || c.type === 'completed');
  assert.deepEqual(cd.map((c) => [c.type, c.unit ?? c.reason, c.n ?? null, c.t / S]), [
    ['countdown', 'min', 3, 1320], ['countdown', 'min', 2, 1380],
    ['countdown', 'laps', 4, 1416], ['countdown', 'laps', 3, 1440], ['countdown', 'laps', 2, 1464],
    ['countdown', 'laps', 1, 1488], ['completed', 'done', null, 1512],
  ]);
  const words = cd.map((c) => text(phraseFor(c, snap, W)));
  assert.deepEqual(words, ['Три хвилини!', 'Дві хвилини!', 'Чотири кола!', 'Три кола!', 'Два кола!', 'Останнє!', 'Закінчили!']);
  // The steady intervals have no countdown.
  assert.ok(cd.every((c) => c.type === 'completed' || c.interval === 2));
});

test('countdown only goes down: a jump says the newer count, a rise says nothing', () => {
  const one = parseWorkout({ intervals: [{ durationMs: 5 * MIN, type: 'progressive', fromMs: 23000, toMs: 20000, countdown: true }] }).workout;
  // 24 s laps to 3:36 (84 s left -> 4 laps), one 40 s lap (44 s left, forecast
  // 29.3 -> 2 laps), then a 15 s lap (29 s left, forecast 26.3 -> 2: no repeat).
  const ts = [...every(24 * S, 24 * S, 216 * S), 256 * S, 271 * S, 295 * S, 319 * S];
  const snap = runWorkout(one, [ev('start', 0), ...cross(0, ...ts)]);
  const laps = snap.cues.filter((c) => c.type === 'countdown' && c.unit === 'laps').map((c) => c.n);
  assert.deepEqual(laps, [4, 2, 1]);
});

test('minute cues follow the interval clock across a pause', () => {
  const one = parseWorkout({ intervals: [{ durationMs: 5 * MIN, type: 'progressive', fromMs: 23000, toMs: 20000, countdown: true }] }).workout;
  const base = [ev('start', 0), ...cross(0), ev('pause', 1 * MIN)];
  let snap = runWorkout(one, base, 30 * MIN);
  assert.equal(snap.cues.filter((c) => c.type === 'countdown').length, 0); // frozen before 3 min left
  snap = runWorkout(one, [...base, ev('resume', 10 * MIN)], 11.5 * MIN);
  assert.deepEqual(snap.cues.filter((c) => c.unit === 'min').map((c) => [c.n, c.t / MIN]), [[3, 11]]);
  // Less than 3 minutes when it starts: that one is skipped.
  const short = parseWorkout({ intervals: [{ durationMs: 150 * S, type: 'progressive', fromMs: 23000, toMs: 20000, countdown: true }] }).workout;
  snap = runWorkout(short, [ev('start', 0), ...cross(0)], MIN);
  assert.deepEqual(snap.cues.filter((c) => c.unit === 'min').map((c) => c.n), [2]);
});

test('Finish says no «Закінчили!»', () => {
  const snap = runWorkout(W, [ev('start', 0), ...cross(0, 24 * S), ev('finish', 30 * S)]);
  assert.equal(phraseFor(snap.cues.at(-1), snap, W), null);
});

/** A player whose phrases finish when the test says so. */
function fakePlayer() {
  const p = { started: [], stops: 0, pending: [] };
  p.play = (parts) => { p.started.push(text(parts)); return new Promise((ok) => p.pending.push(ok)); };
  p.stop = () => { p.stops++; };
  p.finish = async () => { p.pending.shift()?.(); await new Promise((r) => setImmediate(r)); };
  return p;
}

test('queue: one phrase at a time, lap time before the warning, never twice', async () => {
  let now = 47 * S;
  const p = fakePlayer();
  const q = new VoiceQueue({ play: p.play, stop: p.stop, clock: () => now });
  q.prime(runWorkout(W, [ev('start', 0), ...cross(0, 23.8 * S)]).cues);
  const snap = runWorkout(W, [ev('start', 0), ...cross(0, 23.8 * S, 47 * S)]);
  q.sync(snap, W);
  assert.deepEqual(p.started, ['три-два']); // the warning waits for the lap call
  q.sync(snap, W);                           // same snapshot again: nothing new
  await p.finish();
  assert.deepEqual(p.started, ['три-два', 'Треба чотири-нуль!']);
  await p.finish();
  q.sync(snap, W);
  assert.deepEqual(q.said, ['lap:2', 'deviation:2']);
});

test('queue: muted cues are not replayed after unmute', async () => {
  let now = 24 * S;
  const p = fakePlayer();
  const q = new VoiceQueue({ play: p.play, stop: p.stop, clock: () => now });
  q.sync(runWorkout(W, [ev('start', 0), ...cross(0, 24 * S)]), W, { muted: true });
  assert.deepEqual(p.started, []);
  now = 48 * S;
  q.sync(runWorkout(W, [ev('start', 0), ...cross(0, 24 * S, 48 * S)]), W);
  assert.deepEqual(p.started, ['чотири-нуль']); // only the new lap
  assert.deepEqual(q.said, ['lap:2']);
});

test('queue: pause cuts off and drops what waits; nothing replays on resume', async () => {
  let now = 47 * S;
  const p = fakePlayer();
  const q = new VoiceQueue({ play: p.play, stop: p.stop, clock: () => now });
  const evs = [ev('start', 0), ...cross(0, 23.8 * S, 47 * S)];
  q.prime(runWorkout(W, evs.slice(0, 3)).cues);
  q.sync(runWorkout(W, evs), W);
  const paused = runWorkout(W, [...evs, ev('pause', 47.5 * S)]);
  q.sync(paused, W, { paused: true });
  assert.equal(p.stops, 1);
  await p.finish();
  q.sync(runWorkout(W, [...evs, ev('pause', 47.5 * S), ev('resume', 60 * S)]), W);
  assert.deepEqual(p.started, ['три-два']); // the warning was dropped, not replayed
});

test('queue: stale and undone cues are dropped', async () => {
  let now = 48 * S;
  const p = fakePlayer();
  const q = new VoiceQueue({ play: p.play, stop: p.stop, clock: () => now });
  const evs = [ev('start', 0), ...cross(0, 23 * S, 48 * S)];
  q.sync(runWorkout(W, evs), W);
  // lap:1 (ended at 23 s) and its warning are older than STALE_MS: skipped;
  // lap:2 (25.0 s, ended now) plays.
  assert.ok(48 * S - 23 * S > STALE_MS);
  assert.deepEqual(p.started, ["п'ять-нуль"]);
  assert.deepEqual(q.said, ['lap:2']);
  // A cue whose lap is undone while it waits is not said.
  now = 72 * S;
  const p2 = fakePlayer();
  const q2 = new VoiceQueue({ play: p2.play, stop: p2.stop, clock: () => now });
  const evs2 = [ev('start', 0), ...cross(0, 24 * S, 48 * S, 71 * S)];
  q2.prime(runWorkout(W, evs2.slice(0, 4)).cues);
  q2.sync(runWorkout(W, evs2), W);              // lap:3 call playing, its warning waiting
  q2.sync(runWorkout(W, evs2.slice(0, 4)), W);  // lap 3 undone
  await p2.finish();
  assert.deepEqual(q2.said, ['lap:3']);
});

test('queue: a failing sound does not stop the next one', async () => {
  const now = 47 * S;
  const started = [];
  const q = new VoiceQueue({
    play: (parts) => { started.push(text(parts)); if (started.length === 1) throw new Error('no audio'); return Promise.resolve(); },
    clock: () => now,
  });
  const evs = [ev('start', 0), ...cross(0, 23.8 * S, 47 * S)];
  q.prime(runWorkout(W, evs.slice(0, 3)).cues);
  q.sync(runWorkout(W, evs), W);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(started, ['три-два', 'Треба чотири-нуль!']);
});
