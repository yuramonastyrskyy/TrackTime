// The second team (js/secondTeam.js): found behind the first one, its gap
// measured and followed, its laps timed on their own.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSampler, LineDetector, LapCounter, inRestWindow, DEFAULT_TUNING } from '../js/detector.js';
import { SecondTeam, leadCrossings, secondLaps } from '../js/secondTeam.js';
import { runWorkout } from '../js/workoutEngine.js';
import { parseWorkout } from '../js/workout.js';
import { secondTeamPhrase, VoiceQueue } from '../js/workoutVoice.js';

const S = buildSampler(540, 960);
const CLEAR = new Uint8Array(S.sampleCount).fill(200);
const COVERED = CLEAR.map((v, i) => (S.rowIsApron[S.rowOf[i]] ? v : 40));
const FPS = 60, STEP = 1000 / FPS;

/** Wheels as [from, to] times: n riders `every` ms apart, each covering the line 150 ms. */
const riders = (at, n = 4, every = 250) => [...Array(n).keys()].map((i) => [at + i * every, at + i * every + 150]);

/** Runs the wheels the way app.js does, with "Rest between laps" on. */
function ride(wheels, until, { ignoreMs = 14000 } = {}) {
  const det = new LineDetector(S), counter = new LapCounter(ignoreMs), team = new SecondTeam();
  const found = [];
  let rested = 0, resting = false;
  for (let t = 0; t < until; t += STEP) {
    const leads = leadCrossings(counter);
    if (!det.learning && !team.waiting(leads, t) && inRestWindow(counter, t)) {
      if (!resting) { resting = true; det.skipGap(); }
      rested++;
      continue;
    }
    resting = false;
    const hit = det.push(wheels.some(([a, b]) => t >= a && t < b) ? COVERED : CLEAR, t);
    if (hit !== null) counter.crossing(hit);
    const f = team.look(det.passes, leadCrossings(counter), t, DEFAULT_TUNING.groupMinCoverMs);
    if (f) found.push({ ...f, saidAfter: t - f.at });
  }
  return { counter, team, found, rested, laps: secondLaps(leadCrossings(counter), team.crossings) };
}
const near = (a, b, tol = STEP + 1) => assert.ok(Math.abs(a - b) <= tol, `${a} vs ${b}`);

test('measures the gap, then times the second team on its own laps', () => {
  const lead = [3000, 27000, 51000, 75000], second = [6000, 30500, 54000, 78200];
  const r = ride([...lead, ...second].flatMap((t) => riders(t)), 90000);
  assert.equal(r.counter.laps.length, 3); // the first team's laps are untouched
  r.counter.laps.forEach((l) => near(l.ms, 24000));
  assert.equal(r.found.length, 4);
  assert.equal(r.found[0].lap, null); // its first crossing only starts its clock
  near(r.found[0].gap, 3000);
  assert.deepEqual(r.laps.map((l) => l.lap), [1, 2, 3]);
  [24500, 23500, 24200].forEach((ms, i) => near(r.laps[i].ms, ms));
  near(r.team.gap(leadCrossings(r.counter)), 3200);
  r.found.forEach((f) => assert.ok(f.saidAfter < 1000, `${f.saidAfter} ms`)); // said as it passes
  assert.ok(r.rested > 0, 'still rests once it has passed');
});

test('nobody behind, or only a lone rider: nothing is found', () => {
  const lead = [3000, 27000, 51000];
  const r = ride([...lead.flatMap((t) => riders(t)), ...lead.map((t) => [t + 3000, t + 3200])], 60000);
  assert.equal(r.found.length, 0);
  assert.equal(r.counter.laps.length, 2);
});

test('a straggler of the first team just ahead does not move its time', () => {
  const wheels = [3000, 27000, 51000].flatMap((t) => [...riders(t), [t + 1700, t + 1850], ...riders(t + 3000)]);
  const r = ride(wheels, 60000);
  assert.equal(r.laps.length, 2);
  r.laps.forEach((l) => { near(l.ms, 24000); near(l.gap, 3000); });
});

test('two stragglers of the first team are not taken for it', () => {
  const tail = (t) => [[t + 1600, t + 1800], [t + 2150, t + 2350]];
  const r = ride([...riders(3000), ...riders(6500), ...riders(27000), ...tail(27000), ...riders(30500)], 40000);
  assert.equal(r.laps.length, 1);
  near(r.laps[0].gap, 3500);
});

test('a gap inside the second team: its first wheel still counts', () => {
  // Lap 2: the front rider is 0.6 s clear of the other three.
  const r = ride([...riders(3000), ...riders(6000), ...riders(27000), [30000, 30150], ...riders(30600, 3)], 40000);
  assert.equal(r.laps.length, 1);
  near(r.laps[0].ms, 24000);
});

test('a missed crossing gives no lap, not a double one; the gap is forgotten after two', () => {
  const lead = [3000, 27000, 51000, 75000, 99000, 123000];
  // Missing behind laps 2-3, then back with another gap.
  const r = ride([...lead.flatMap((t) => riders(t)), ...[6000, 30000, 104500, 128500].flatMap((t) => riders(t))], 135000);
  assert.deepEqual(r.laps.map((l) => l.lap), [1, 5]);
  r.laps.forEach((l) => near(l.ms, 24000));
  near(r.laps[1].gap, 5500);
});

test('laps follow Undo, and none is timed across a pause', () => {
  const c = new LapCounter(14000);
  [0, 24000, 48000].forEach((t) => c.crossing(t));
  const at = [3000, 27100, 51000];
  assert.deepEqual(secondLaps(leadCrossings(c), at).map((l) => l.ms), [24100, 23900]);
  c.undoLast();
  assert.deepEqual(secondLaps(leadCrossings(c), at).map((l) => l.ms), [24100]);
  c.crossing(48000);
  c.restartNext();
  c.crossing(100000);
  c.crossing(124000);
  const more = secondLaps(leadCrossings(c), [...at, 103000, 127500]);
  assert.deepEqual(more.map((l) => [l.lap, l.ms]), [[1, 24100], [2, 23900], [3, 24500]]);
});

const iv = (o) => ({ laps: 3, type: 'steady', targetMs: 24000, toleranceMs: 300, position: 'corridor', ...o });
const words = (p) => p && p.map((x) => x.text).join(' ');

const cross = (w, ...ts) => runWorkout(w, [{ type: 'start', t: 0 }, ...ts.map((t) => ({ type: 'crossing', t }))]);

test('it hears its own lap, and the correction against the same target', () => {
  const w = parseWorkout({ intervals: [iv({ laps: 9 })] }).workout;
  const snap = cross(w, 0, 24000);
  const say = (ms, workout = w, muted = false) => words(secondTeamPhrase(24000, { lap: 1, ms }, snap, workout, muted));
  assert.equal(say(24200), 'чотири-два');
  assert.equal(say(23200), 'три-два Треба чотири-нуль!');
  assert.equal(say(23200, w, true), null);
  assert.equal(say(23200, parseWorkout({ voice: { deviation: false }, intervals: [iv({ laps: 9 })] }).workout), 'три-два');
  // The first team was off the target, the second was not: no correction for it.
  assert.equal(words(secondTeamPhrase(26000, { lap: 1, ms: 24000 }, cross(w, 0, 26000), w)), 'чотири-нуль');
  assert.equal(secondTeamPhrase(0, null, snap, w), null); // its first crossing
});

test('it hears the same instructions as the first team', () => {
  const w = parseWorkout({ intervals: [iv(), iv({ position: 'blue', laps: 1 })] }).workout;
  const own = (lap) => ({ lap, ms: 23200 });
  // One lap before the change: the next block instead of the lap and the correction.
  assert.equal(words(secondTeamPhrase(48000, own(2), cross(w, 0, 24000, 48000), w)), 'Наступне під синю!');
  // Also when its own lap is not known.
  assert.equal(words(secondTeamPhrase(48000, null, cross(w, 0, 24000, 48000), w)), 'Наступне під синю!');
  // The finish, after its last lap.
  const end = cross(w, 0, 24000, 48000, 72000, 96000);
  assert.equal(words(secondTeamPhrase(96000, { lap: 4, ms: 24000 }, end, w)), 'чотири-нуль Закінчили!');
  // Laps left.
  const c = parseWorkout({ intervals: [iv({ laps: 5, countdown: true })] }).workout;
  const snap = cross(c, 0, 24000, 48000);
  assert.equal(words(secondTeamPhrase(48000, { lap: 2, ms: 24100 }, snap, c)), 'чотири-один Три кола!');
});

test('its phrase waits for the first team\'s, is said once, and Mute drops it', async () => {
  const w = parseWorkout({ intervals: [iv({ laps: 9 })] }).workout;
  const snap = runWorkout(w, [0, 0, 24000].map((t, i) => ({ type: i ? 'crossing' : 'start', t })));
  const played = [];
  let end = null;
  const q = new VoiceQueue({ play: (p) => { played.push(words(p)); return new Promise((ok) => { end = ok; }); }, clock: () => 26000 });
  const tick = () => new Promise((ok) => setTimeout(ok, 0));
  q.sync(snap, w);
  const phrase = secondTeamPhrase(24000, { lap: 1, ms: 24500 }, snap, w);
  q.add('second:27000', 26000, phrase);
  q.add('second:27000', 26000, phrase);
  q.sync(snap, w); // a tick in between must not drop it
  assert.deepEqual(played, ['чотири-нуль']);
  end(); await tick();
  assert.deepEqual(played, ['чотири-нуль', "чотири-п'ять Треба чотири-нуль!"]);
  q.add('second:51000', 26000, phrase);
  q.sync(snap, w, { muted: true });
  end(); await tick();
  assert.equal(played.length, 2);
});
