// Runs the detector over a video file and prints what the app would announce.
// Usage: node test/run-clip.mjs path/to/clip.mp4 [ignoreSeconds] [--log session-log.json] [--fps 12] [--rest]
// Needs ffmpeg on the PATH. The clip should be filmed along the finish line.
// With --log (a log saved by "Record + time"), the markers and ignore time from
// that session are used, so a recording replays exactly as it was set up.
// Phone recordings have a variable frame rate; frames are resampled to 60 fps,
// or to --fps N to mimic a phone that could only process N frames a second live.
// --rest skips frames inside the ignore window, like the app's "Rest between laps".
// --auto adjusts the ignore time to the pace after each lap, like the app's
// "Adjust to the pace" (free riding); --target S adds a workout target of S s,
// and with it the quick lap time (a lap counts at its first wheel from 2 s
// before the target; a lone rider is taken back, shown as "taken back").
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { buildSampler, readSamplesGray, LineDetector, LapCounter, formatLap, inRestWindow, autoIgnoreMs } from '../js/detector.js';

export async function runClip(file, ignoreMs = 14000, line = undefined, size = [540, 960], fps = 60, rest = false, auto = null) {
  const [W, H] = size;
  const sampler = buildSampler(W, H, line);
  const det = new LineDetector(sampler);
  const laps = new LapCounter(ignoreMs);
  const samples = new Uint8Array(sampler.sampleCount);
  const events = [];
  let resting = false, skipped = 0;
  const ff = spawn('ffmpeg', ['-v', 'error', '-i', file, '-vf', `fps=${fps},scale=${W}:${H},format=gray`, '-f', 'rawvideo', '-']);
  let buf = Buffer.alloc(0), frame = 0;
  for await (const chunk of ff.stdout) {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    while (buf.length >= W * H) {
      const t = (frame++ * 1000) / fps;
      if (rest && !det.learning && det.quickChecking === null && inRestWindow(laps, t)) {
        if (!resting) { resting = true; det.skipGap(); }
        skipped++;
        buf = buf.subarray(W * H);
        continue;
      }
      resting = false;
      if (auto?.targetMs) det.quickFrom = laps.lastTime === null ? Infinity : laps.lastTime + auto.targetMs - 2000;
      const singles = det.singles.length, retracted = det.retracted.length;
      const hit = det.push(readSamplesGray(sampler, buf.subarray(0, W * H), samples), t);
      buf = buf.subarray(W * H);
      if (det.singles.length !== singles) events.push({ type: 'single', at: det.singles[det.singles.length - 1] });
      if (det.retracted.length !== retracted && laps.laps.at(-1)?.at === det.retracted.at(-1)) events.push({ type: 'retract', ...laps.undoLast() });
      if (hit !== null) {
        const r = laps.crossing(hit);
        if (auto && r.type !== 'ignored') {
          laps.ignoreMs = autoIgnoreMs({ baseMs: ignoreMs, laps: laps.laps, targetMs: auto.targetMs });
          r.ignoreMs = laps.ignoreMs;
        }
        events.push(r);
      }
    }
  }
  events.frames = frame;
  events.skipped = skipped;
  return events;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const fi = args.indexOf('--fps');
  let fps = 60;
  const ri = args.indexOf('--rest');
  const rest = ri >= 0;
  if (rest) args.splice(ri, 1);
  const ai = args.indexOf('--auto');
  let auto = null;
  if (ai >= 0) { auto = { targetMs: null }; args.splice(ai, 1); }
  const ti = args.indexOf('--target');
  if (ti >= 0) { auto = { targetMs: Number(args[ti + 1]) * 1000 || null }; args.splice(ti, 2); }
  if (fi >= 0) { fps = Number(args[fi + 1]) || 60; args.splice(fi, 2); }
  const li = args.indexOf('--log');
  let ignore = Number(args[1]) || 14, line, size;
  if (li >= 0) {
    const log = JSON.parse(readFileSync(args[li + 1], 'utf8'));
    line = log.info?.line;
    if (!(Number(args[1]) > 0)) ignore = log.info?.settings?.ignoreSec || ignore;
    const v = log.info?.video;
    if (v?.width && v?.height) {
      const s = 960 / Math.max(v.width, v.height);
      size = [Math.round(v.width * s / 2) * 2, Math.round(v.height * s / 2) * 2];
    }
    args.splice(li, 2);
  }
  const events = await runClip(args[0], ignore * 1000, line, size, fps, rest, auto);
  for (const e of events) {
    const at = (e.at / 1000).toFixed(2).padStart(7);
    if (e.type === 'start') console.log(`${at}  start`);
    else if (e.type === 'lap') console.log(`${at}  lap ${e.lap}: ${formatLap(e.ms, 2)}${e.ignoreMs ? `  (ignore next ${(e.ignoreMs / 1000).toFixed(1)} s)` : ''}`);
    else if (e.type === 'single') console.log(`${at}  single rider, not a team (ignored)`);
    else if (e.type === 'retract') console.log(`${at}  lap ${e.lap} taken back (quick lap was one rider)`);
    else console.log(`${at}  ignored (${(e.since / 1000).toFixed(2)} s after)`);
  }
  if (rest) console.log(`rest: skipped ${events.skipped} of ${events.frames} frames (${Math.round((100 * events.skipped) / events.frames)}%)`);
}
