// Quick lap time (detector quickFrom) and the teams behind (teamsBehind):
// a crossing counts at its first wheel when a team is due, a lone rider is
// taken back, and the teams behind are found at their first wheels.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSampler, LineDetector, LapCounter } from '../js/detector.js';
import { SecondTeam, leadCrossings, teamsBehind, teamsSpanMs, secondLaps } from '../js/secondTeam.js';
import { VoiceQueue } from '../js/workoutVoice.js';

const S = buildSampler(540, 960);
const CLEAR = new Uint8Array(S.sampleCount).fill(200);
const COVERED = CLEAR.map((v, i) => (S.rowIsApron[S.rowOf[i]] ? v : 40));
const FPS = 60, STEP = 1000 / FPS;
/** n riders `every` ms apart, each covering the line 150 ms. */
const riders = (at, n = 4, every = 250) => [...Array(n).keys()].map((i) => [at + i * every, at + i * every + 150]);
const lone = (at) => [[at, at + 150]];

/** Runs the wheels the way app.js does: quickFrom = last crossing + target - early; a retracted lap is undone. */
function ride(wheels, until, { targetMs = null, early = 2000, teams = 1 } = {}) {
  const det = new LineDetector(S), counter = new LapCounter(14000), team2 = new SecondTeam();
  const shown = [], retracted = [], seen = [];
  for (let t = 0; t < until; t += STEP) {
    det.quickFrom = targetMs && counter.lastTime !== null ? counter.lastTime + targetMs - early : Infinity;
    const nr = det.retracted.length;
    const hit = det.push(wheels.some(([a, b]) => t >= a && t < b) ? COVERED : CLEAR, t);
    if (det.retracted.length !== nr) {
      const at = det.retracted[det.retracted.length - 1];
      if (counter.laps.at(-1)?.at === at) { counter.undoLast(); retracted.push({ at, t }); }
    }
    if (hit !== null) { const r = counter.crossing(hit); if (r.type === 'lap') shown.push({ ms: r.ms, at: r.at, t }); }
    if (teams > 1 && counter.lastTime !== null && det.quickChecking === null) {
      const behind = teamsBehind(det.passes, counter.lastTime, teams - 1);
      for (const at of behind) if (!seen.includes(at)) seen.push(at);
      if (behind[0] !== undefined) team2.take(behind[0], leadCrossings(counter));
    }
  }
  return { counter, shown, retracted, seen, team2 };
}
const near = (a, b, tol = STEP + 1) => assert.ok(Math.abs(a - b) <= tol, `${a} vs ${b}`);

test('quick: with a target due, the lap shows at the first wheel; without, after the team check', () => {
  const wheels = [...riders(2000), ...riders(25000)];
  const slow = ride(wheels, 30000);
  const quick = ride(wheels, 30000, { targetMs: 23000 });
  assert.equal(slow.counter.laps.length, 1);
  assert.deepEqual(quick.counter.laps.map((l) => Math.round(l.ms)), slow.counter.laps.map((l) => Math.round(l.ms)));
  near(quick.shown[0].t - 25000, 50, 2 * STEP);     // the look-ahead only
  assert.ok(slow.shown[0].t - 25000 >= 300, `team check took ${slow.shown[0].t - 25000} ms`);
});

test('quick: before the window opens, the team check still applies', () => {
  // Target 30 s: the window opens at 28 s; a lone rider at 24 s stays ignored.
  const r = ride([...riders(2000), ...lone(24000), ...riders(32000)], 36000, { targetMs: 30000 });
  assert.deepEqual(r.counter.laps.map((l) => Math.round(l.ms)), [30000]);
  assert.equal(r.retracted.length, 0);
});

test('quick: a lone rider in the window is taken back, the team counts, the laps match the slow way', () => {
  const wheels = [...riders(2000), ...lone(23500), ...riders(25500), ...riders(48000)];
  const slow = ride(wheels, 52000);
  const quick = ride(wheels, 52000, { targetMs: 23000 });
  assert.equal(quick.retracted.length, 1);
  near(quick.retracted[0].at, 23500);
  near(quick.retracted[0].t - 23500, 1500, 2 * STEP); // the team check's window
  assert.equal(quick.shown[0].ms < 22000, true);       // shown, then taken back
  assert.deepEqual(quick.counter.laps.map((l) => Math.round(l.ms)), slow.counter.laps.map((l) => Math.round(l.ms)));
  near(quick.counter.laps[0].at, 25500);
});

test('quick: a lone rider just ahead of the team counts like before (the team check sees them as one)', () => {
  const wheels = [...riders(2000), ...lone(24300), ...riders(25000)];
  const slow = ride(wheels, 30000);
  const quick = ride(wheels, 30000, { targetMs: 23000 });
  assert.equal(quick.retracted.length, 0);
  assert.deepEqual(quick.counter.laps.map((l) => Math.round(l.ms)), slow.counter.laps.map((l) => Math.round(l.ms)));
});

test('teamsBehind: each team at its first wheel once the one in front has passed', () => {
  // Team 1 at 2 s, team 2 at 4.5 s, team 3 at 7 s, the next lap at 25 s.
  const wheels = [...riders(2000), ...riders(4500), ...riders(7000), ...riders(25000), ...riders(27500)];
  const r = ride(wheels, 30000, { teams: 3, targetMs: 23000 });
  assert.equal(r.seen.length, 3); // two behind the start, one behind lap 1
  [4500, 7000, 27500].forEach((at, i) => near(r.seen[i], at, 2 * STEP));
  const laps = secondLaps(leadCrossings(r.counter), r.team2.crossings);
  assert.equal(laps.length, 1);
  near(laps[0].ms, 23000, 2 * STEP);
});

test('teamsBehind: gaps inside a team, a straggler 0.4 s behind, and n limit', () => {
  const p = (time, last) => ({ time, last, covered: 0 });
  const lead = 1000;
  // Team 1 with a 0.4 s hole inside it, team 2 after 1.2 s of quiet line, then a third group.
  const passes = [p(1000, 1500), p(1900, 2200), p(3400, 4100), p(5600, 6000)];
  assert.deepEqual(teamsBehind(passes, lead, 1), [3400]);
  assert.deepEqual(teamsBehind(passes, lead, 2), [3400, 5600]);
  // Under 1 s behind the team's first wheel is still the same team.
  assert.deepEqual(teamsBehind([p(1000, 1100), p(1700, 1800)], lead, 1), []);
  // Too late to be a team behind (the span).
  assert.deepEqual(teamsBehind([p(1000, 1500), p(1000 + teamsSpanMs(2) + 100, 9999)], lead, 1), []);
  assert.equal(teamsSpanMs(1), 0);
  assert.equal(teamsSpanMs(3), teamsSpanMs(2) + 4000);
});

test('voice: a cue from a quick crossing waits until the check is done', async () => {
  const said = [];
  const q = new VoiceQueue({ play: async (parts) => { said.push(parts); }, clock: () => 24000 });
  const snap = { cues: [{ id: 'lap:1', type: 'lap', t: 23500, lap: 1, ms: 23500 }], laps: [{ n: 1, ms: 23500 }] };
  q.sync(snap, { intervals: [] }, { holdFrom: 23500 });
  assert.equal(q.seen.has('lap:1'), false);
  q.sync(snap, { intervals: [] });
  assert.equal(q.seen.has('lap:1'), true);
});
