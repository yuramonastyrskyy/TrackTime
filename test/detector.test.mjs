// Unit tests for the lap logic, plus regression tests on the club's footage.
// Footage tests run only when CLIPS_DIR points at a folder with trimmed_01..03.mp4.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { LapCounter, formatLap, buildSampler, LineDetector, DEFAULT_TUNING, inRestWindow, restEnd, RESUME_EARLY_MS } from '../js/detector.js';
import { runClip } from './run-clip.mjs';

test('first crossing starts, then laps, with the following team ignored', () => {
  const c = new LapCounter(14000);
  assert.equal(c.crossing(1000).type, 'start');
  assert.equal(c.crossing(2500).type, 'ignored');
  const lap = c.crossing(19000);
  assert.equal(lap.type, 'lap');
  assert.equal(lap.ms, 18000);
  assert.equal(c.crossing(20500).type, 'ignored');
});

test('undo removes the last lap and restores the clock', () => {
  const c = new LapCounter(14000);
  c.crossing(0); c.crossing(18000);
  c.undoLast();
  assert.equal(c.laps.length, 0);
  assert.equal(c.crossing(17500).type, 'lap');
});

test('lap formatting', () => {
  assert.equal(formatLap(17430), '17.4');
  assert.equal(formatLap(17430, 2), '17.43');
  assert.equal(formatLap(65200), '1:05.2');
});

test('sampler covers the track and the neutral zone', () => {
  const s = buildSampler(540, 960);
  assert.ok(s.rowCount > 600);
  const apronRows = s.rowIsApron.reduce((a, b) => a + b, 0);
  assert.ok(apronRows > 100 && apronRows < 200);
});

const dir = process.env.CLIPS_DIR;
const expected = {
  // trimmed_01 laps 3-4 and trimmed_03 lap 4 used to be lone riders or a pair
  // crossing first; checked frame by frame, they are ignored now.
  'trimmed_01.mp4': [21.08, 18.25],
  'trimmed_02.mp4': [25.25, 22.72, 17.85, 17.13],
  'trimmed_03.mp4': [24.78, 22.93, 19.28, 23.35],
};
for (const [name, laps] of Object.entries(expected)) {
  const file = dir && join(dir, name);
  test(`footage: ${name}`, { skip: !file || !existsSync(file) ? 'set CLIPS_DIR to run' : false }, async () => {
    const events = await runClip(file);
    const got = events.filter((e) => e.type === 'lap').map((e) => e.ms / 1000);
    assert.equal(got.length, laps.length, `laps: ${got.map((x) => x.toFixed(2))}`);
    got.forEach((g, i) => assert.ok(Math.abs(g - laps[i]) < 0.05, `lap ${i + 1}: ${g.toFixed(2)} vs ${laps[i]}`));
  });
}

// Synthetic frames: a flat grey line, optionally with a dark "rider" over some rows.
function frame(sampler, base, { trackRows = 0, apron = false } = {}) {
  const out = new Uint8Array(sampler.sampleCount).fill(base);
  for (let i = 0; i < sampler.sampleCount; i++) {
    const r = sampler.rowOf[i];
    if (sampler.rowIsApron[r] ? apron : r < trackRows) out[i] = 20;
  }
  return out;
}

const ANYONE = { ...DEFAULT_TUNING, groupMinCoverMs: 0 };

test('recovers when the camera shifts after learning (07:03 session)', () => {
  const s = buildSampler(540, 960);
  const det = new LineDetector(s, ANYONE);
  let t = 0;
  const step = 1000 / 13; // the phone processed ~13 frames a second while recording
  for (let i = 0; i < 45; i++, t += step) det.push(frame(s, 200), t);
  // The picture changes for good: every sample now differs from the learned line.
  const moved = new Uint8Array(s.sampleCount).map((_, i) => (i % 2 ? 120 : 250));
  let hits = 0;
  for (let i = 0; i < 13 * 6; i++, t += step) if (det.push(moved, t) !== null) hits++;
  assert.equal(det.relearns, 1);
  assert.equal(hits, 0, 'a moved camera must not count as crossings');
  // After relearning, a rider on the track is seen again.
  let hit = null;
  for (let i = 0; i < 13; i++, t += step) {
    const f = Uint8Array.from(moved);
    if (i === 5) for (let k = 0; k < s.sampleCount; k++) if (!s.rowIsApron[s.rowOf[k]] && s.rowOf[k] < 200) f[k] = 20;
    hit = det.push(f, t) ?? hit;
  }
  assert.ok(hit !== null);
});

test('apron check spans the same time at 12 fps as at 60 fps', () => {
  const s = buildSampler(540, 960);
  for (const fps of [12, 60]) {
    const det = new LineDetector(s, ANYONE);
    const step = 1000 / fps;
    let t = 0;
    for (let i = 0; i < 45; i++, t += step) det.push(frame(s, 200), t);
    for (let i = 0; i < fps; i++, t += step) det.push(frame(s, 200), t);
    // Someone on the apron 0.6 s before the lead rider: that must not block the lead rider.
    const apronAt = t;
    det.push(frame(s, 200, { apron: true }), t); t += step;
    while (t < apronAt + 600) { det.push(frame(s, 200), t); t += step; }
    const at = t;
    let hit = null;
    hit = det.push(frame(s, 200, { trackRows: 300 }), t) ?? hit; t += step;
    for (let i = 0; i < fps; i++, t += step) hit = det.push(frame(s, 200), t) ?? hit;
    assert.equal(hit, at, `${fps} fps`);
  }
});

test('a lone rider is ignored, a team is counted at its first wheel', () => {
  const s = buildSampler(540, 960);
  for (const fps of [12, 60]) {
    const det = new LineDetector(s);
    const step = 1000 / fps;
    let t = 0;
    const run = (ms, f) => { let hit = null; const end = t + ms; for (; t < end; t += step) hit = det.push(f(t), t) ?? hit; return hit; };
    run(5000, () => frame(s, 200));
    // One rider: line covered for 0.2 s.
    const lone = t;
    const h1 = run(3000, (x) => frame(s, 200, { trackRows: x - lone < 200 ? 300 : 0 }));
    assert.equal(h1, null, `${fps} fps: lone rider`);
    // Four riders in a line: 0.15 s covered, 0.1 s clear, four times.
    const team = t;
    const h2 = run(3000, (x) => frame(s, 200, { trackRows: (x - team) % 250 < 150 && x - team < 1000 ? 300 : 0 }));
    assert.ok(h2 !== null && Math.abs(h2 - team) < step + 1, `${fps} fps: team at ${h2} vs ${team}`);
  }
});

test('resting between laps: skipped frames give the same laps, no false relearn', () => {
  const s = buildSampler(540, 960);
  const fps = 30, step = 1000 / fps;
  // Teams cross every 17 s; the following team 3 s later; someone stands on the
  // line for a moment just as detection resumes.
  const teams = [3000, 20000, 37000, 54000];
  const covered = (x) => teams.some((at) => [at, at + 3000].some((a) => x >= a && x - a < 1000 && (x - a) % 250 < 150))
    || teams.some((at) => x >= at + 12450 && x < at + 12700);
  for (const rest of [false, true]) {
    const det = new LineDetector(s);
    const laps = new LapCounter(14000);
    const out = [];
    let skipped = 0, resting = false;
    for (let t = 0; t < 60000; t += step) {
      if (rest && !det.learning && inRestWindow(laps, t)) {
        if (!resting) { resting = true; det.skipGap(); }
        skipped++;
        continue;
      }
      resting = false;
      const hit = det.push(frame(s, 200, { trackRows: covered(t) ? 300 : 0 }), t);
      if (hit !== null) out.push(laps.crossing(hit).type);
    }
    assert.equal(det.relearns, 0, `rest=${rest}`);
    assert.deepEqual(laps.laps.map((l) => Math.round(l.ms / 100)), [170, 170, 170], `rest=${rest}`);
    if (rest) assert.ok(skipped > 0.6 * (60000 / step), `skipped ${skipped}`);
  }
});

test('restEnd: when the rest window after a lap ends, 0 outside it', () => {
  const laps = new LapCounter(14000);
  assert.equal(restEnd(laps, 1000), 0); // nothing counted yet
  laps.crossing(10000);                  // the start
  const end = 10000 + 14000 - RESUME_EARLY_MS;
  assert.equal(restEnd(laps, 9999), 0);
  assert.equal(restEnd(laps, 10000), end);
  assert.equal(restEnd(laps, end - 1), end);
  assert.equal(restEnd(laps, end), 0);   // detection is back
  for (const t of [9999, 10000, 15000, end - 1, end, 30000]) assert.equal(restEnd(laps, t) > 0, inRestWindow(laps, t), `t=${t}`);
  laps.crossing(27000);                  // a lap: the window moves on
  assert.equal(restEnd(laps, 27500), 27000 + 14000 - RESUME_EARLY_MS);
  laps.ignoreMs = 9000;                  // auto ignore time changed: at once
  assert.equal(restEnd(laps, 27500), 27000 + 9000 - RESUME_EARLY_MS);
});

test('subFrame places the crossing between frames (app, 60 fps)', () => {
  const s = buildSampler(540, 960);
  const trackRowCount = [...s.rowIsApron].filter((a) => !a).length;
  const step = 1000 / 60;
  // A wheel arrives 3 ms after a frame; the covered share of the line then
  // grows by 0.8 per 100 ms, so it passes the trigger (0.08) 10 ms later.
  const arrive = 2000 + 3;
  const trueCross = arrive + (DEFAULT_TUNING.trackTrigger / 0.8) * 100;
  const rows = (t) => Math.round(Math.max(0, Math.min(0.8, ((t - arrive) / 100) * 0.8)) * trackRowCount);
  const hits = {};
  for (const subFrame of [false, true]) {
    const det = new LineDetector(s, { ...ANYONE, subFrame });
    let hit = null;
    for (let i = 0; i < 240; i++) {
      const t = i * step;
      hit = det.push(frame(s, 200, { trackRows: t < arrive + 300 ? rows(t) : 0 }), t) ?? hit;
    }
    hits[subFrame] = hit;
  }
  const firstFrame = Math.ceil(trueCross / step) * step;
  assert.ok(Math.abs(hits.false - firstFrame) < 1e-6, `frame time ${hits.false} vs ${firstFrame}`);
  assert.ok(Math.abs(hits.true - trueCross) < 3, `sub-frame ${hits.true.toFixed(2)} vs ${trueCross.toFixed(2)}`);
  assert.ok(hits.true < hits.false);
});

test('sharp riders (short shutter): 3 close behind each other are a team, 1 or 2 are not', () => {
  // 17 Dec 2026, Shutter 1/1000 at 60 fps: each rider covers the line ~80 ms,
  // a bike length apart (~150 ms quiet), so a team of 3 covers only ~230 ms.
  const s = buildSampler(540, 960);
  const riders = (starts, dur, fps) => {
    const det = new LineDetector(s);
    det.bg = new Float32Array(s.sampleCount);
    const step = 1000 / fps, t0 = 5000;
    let hit = null;
    for (let t = 0; t < t0 + 3000; t += step) {
      const on = starts.some((a) => t >= t0 + a && t < t0 + a + dur);
      hit = det.step(on ? 0.3 : 0, 0, t) ?? hit;
    }
    return hit === null ? null : hit - t0;
  };
  for (const fps of [30, 60]) {
    const team = riders([0, 230, 460], 80, fps);
    assert.ok(team !== null && Math.abs(team) <= 1000 / fps, `${fps} fps: team of 3 at ${team}`);
    assert.equal(riders([0], 80, fps), null, `${fps} fps: lone rider`);
    assert.equal(riders([0, 230], 80, fps), null, `${fps} fps: two riders`);
    assert.equal(riders([0, 700, 1400], 80, fps), null, `${fps} fps: three lone riders far apart`);
  }
  // One sharp rider seen as wheel, body, wheel (short gaps) is still one rider.
  assert.equal(riders([0, 60, 120], 40, 60), null, 'one rider in pieces');
});
