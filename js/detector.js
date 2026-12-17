// Finish-line crossing detector and lap counter.
//
// The camera looks along the finish line (like a photo-finish camera), so the
// white line runs from the top of the picture (outer edge of the track) to the
// bottom (inner edge). We watch two thin strips of white just beside the black
// centre line. A wheel crossing covers them; the empty line never changes.
//
// Rows below the inner edge belong to the neutral zone (the blue apron). Riders
// there are ignored: a crossing only counts when the apron part of the strip
// stays clear around it.
//
// Everything here is plain math on grey values, so it runs the same in the
// browser and in Node tests.

export const DEFAULT_LINE = {
  // Normalised (0..1) picture coordinates, measured on the club's footage.
  top: { x: 272 / 540, y: 250 / 960 },    // where the finish line meets the top of the track
  inner: { x: 280 / 540, y: 808 / 960 },  // where it meets the inner edge (start of the neutral zone)
};

export const DEFAULT_TUNING = {
  procLongSide: 960,     // frames are scaled so their long side is this many pixels
  refLineLength: 558,    // line length (px) the offsets below were tuned for
  rightOffsets: [6, 7, 8, 9, 10, 11],
  leftOffsets: [-8, -9, -10, -11, -12, -13],
  apronMargin: 7,        // px below the inner edge before the neutral zone starts
  apronLengthRatio: 0.27,// neutral-zone strip length, as a share of the line length
  diffThreshold: 40,     // grey-level change that counts as "covered"
  rowFraction: 0.5,      // share of a row's samples that must be covered
  trackTrigger: 0.08,    // share of track rows covered to call it a crossing
  apronClear: 0.05,      // apron must stay below this share to count
  apronLookbackMs: 250,  // apron must have been clear this long before a crossing...
  lookaheadMs: 50,       // ...and this long after it (time-based, so it works at any frame rate)
  groupMinCoverMs: 360,  // a team keeps the line covered at least this long in total... (0 = count anyone)
  groupWindowMs: 1500,   // ...within this long after its first wheel. One rider: ~0.1-0.33 s.
  groupLevel: 0.03,      // share of track rows that counts as "covered" for the team check
                         // (low, so small riders high up on the track still count)
  // A team also counts when this many riders cross one after another (0 = off).
  // With a short shutter a sharp rider covers the line only ~70-100 ms, so a
  // team of 3 riders a bike length apart stays under groupMinCoverMs; between
  // its riders the line goes quiet for ~150 ms. Blurred 30 fps riders run into
  // one long cover instead, which groupMinCoverMs catches.
  groupMinRiders: 3,
  riderGapMs: 100,       // covered frames this far apart (or more) are two riders, not one
  teamGapMs: 600,        // ...and riders further apart than this are not one team
  stuckMs: 4000,         // line "covered" this long without a break = the picture changed; relearn
  stuckFrames: 9,        // recent frames whose median becomes the new empty-line image
  passGapMs: 333,        // a new pass needs this much quiet time on the line
  learnFrames: 45,       // frames used to learn the empty line
  bgAlpha: 0.02,         // how fast the empty-line image adapts to light changes
  subFrame: false,       // place the crossing between frames (see _crossingTime); on in the app
};

/**
 * Builds the list of pixels to sample for a given picture size and line.
 * Returns pixel coordinates plus, for each sample, which row it belongs to.
 */
export function buildSampler(width, height, line = DEFAULT_LINE, tuning = DEFAULT_TUNING) {
  const p1 = { x: line.top.x * width, y: line.top.y * height };
  const p2 = { x: line.inner.x * width, y: line.inner.y * height };
  const dx = p2.x - p1.x, dy = p2.y - p1.y;
  const len = Math.hypot(dx, dy);
  if (len < 20) throw new Error('The finish line markers are too close together.');
  const ux = dx / len, uy = dy / len;      // along the line, outer -> inner
  const nx = uy, ny = -ux;                  // perpendicular
  const scale = len / tuning.refLineLength;
  const offsets = [...tuning.rightOffsets, ...tuning.leftOffsets].map((o) => -o * scale);
  // For a line drawn downwards, n points to +x, so "right" offsets land right of the line.

  const apronStart = len + tuning.apronMargin * scale;
  const apronEnd = len + tuning.apronLengthRatio * len;
  const rows = [];
  const step = Math.max(1, scale); // about one processed pixel per row
  for (let d = 0; d <= apronEnd; d += step) {
    if (d > len && d < apronStart) continue;
    const cx = p1.x + ux * d, cy = p1.y + uy * d;
    if (cy >= height || cy < 0) break;
    rows.push({ cx, cy, apron: d >= apronStart });
  }

  const xs = [], ys = [], rowOf = [];
  rows.forEach((r, ri) => {
    for (const o of offsets) {
      const x = Math.round(r.cx - nx * o), y = Math.round(r.cy - ny * o);
      if (x < 0 || y < 0 || x >= width || y >= height) continue;
      xs.push(x); ys.push(y); rowOf.push(ri);
    }
  });
  const minX = Math.min(...xs), maxX = Math.max(...xs);
  const minY = Math.min(...ys), maxY = Math.max(...ys);
  return {
    width, height,
    box: { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 },
    xs: Int32Array.from(xs), ys: Int32Array.from(ys),
    rowOf: Int32Array.from(rowOf),
    rowIsApron: Uint8Array.from(rows.map((r) => (r.apron ? 1 : 0))),
    rowCount: rows.length,
    sampleCount: xs.length,
  };
}

/** Reads the sample grey values from an RGBA ImageData-like buffer of the sampler's box. */
export function readSamplesRGBA(sampler, data, out) {
  const { box, xs, ys } = sampler;
  for (let i = 0; i < xs.length; i++) {
    const p = ((ys[i] - box.y) * box.w + (xs[i] - box.x)) * 4;
    out[i] = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8;
  }
  return out;
}

/** Reads the sample grey values from a full-frame 8-bit grey buffer (used by tests). */
export function readSamplesGray(sampler, gray, out) {
  const { xs, ys, width } = sampler;
  for (let i = 0; i < xs.length; i++) out[i] = gray[ys[i] * width + xs[i]];
  return out;
}

/**
 * Turns per-frame samples into finish-line crossings.
 * push(samples, timeMs) returns a crossing time (ms) when one is confirmed,
 * a few frames later than the crossing itself, or null.
 */
export class LineDetector {
  constructor(sampler, tuning = DEFAULT_TUNING) {
    this.s = sampler;
    this.t = tuning;
    this.bg = null;
    this.learn = [];
    this.history = []; // {time, track, apron}, oldest first
    this.cand = 0;     // index in history of the next frame to judge
    this.lastOkTime = -Infinity;
    this.busySince = null; // when the line last went from clear to covered
    this.recent = [];      // last few raw sample frames, for relearning
    this.relearns = 0;     // how many times the empty-line image was rebuilt
    this.prevTime = null;
    this.pending = null;   // first crossing of a possible team, waiting for the rest
    this.singles = [];     // times of crossings dropped as single riders (for the log)
    this.passes = [];      // recent passes, teams or not: { time, covered, last } (for js/secondTeam.js)
    // Quick crossings: from this frame time on, a new pass counts at its first
    // wheel, without waiting for the team check (the app sets it when a team
    // is due: a workout's target lap is near). The check still runs; when it
    // finds a lone rider, the crossing goes into `retracted` and the app takes
    // the lap back. So the laps end up the same as without it, only sooner.
    this.quickFrom = Infinity;
    this.retracted = [];   // quick crossings that turned out to be one rider (times)
    this.covered = new Uint8Array(sampler.sampleCount);
    this.rowHits = new Uint16Array(sampler.rowCount);
    this.rowSize = new Uint16Array(sampler.rowCount);
    for (let i = 0; i < sampler.sampleCount; i++) this.rowSize[sampler.rowOf[i]]++;
    this.trackRows = 0;
    this.apronRows = 0;
    for (let r = 0; r < sampler.rowCount; r++) {
      if (this.rowSize[r] === 0) continue;
      if (sampler.rowIsApron[r]) this.apronRows++; else this.trackRows++;
    }
    this.level = { track: 0, apron: 0 }; // last frame's coverage, for the on-screen meter
  }

  get learning() { return this.bg === null; }

  /** Time of a quick crossing still being checked (riders may yet turn out to be one), or null. */
  get quickChecking() { return this.pending?.quick ? this.pending.time : null; }

  push(samples, time) {
    const t = this.t;
    if (this.bg === null) {
      this.learn.push(Uint8Array.from(samples));
      if (this.learn.length >= t.learnFrames) this._finishLearning();
      return null;
    }

    const n = samples.length, bg = this.bg;
    // Compensate for whole-picture brightness changes (phone auto-exposure).
    const diffs = new Int16Array(n);
    for (let i = 0; i < n; i++) diffs[i] = samples[i] - bg[i];
    const shift = median(diffs);
    const offset = Math.abs(shift) < 30 ? shift : 0;

    this.rowHits.fill(0);
    for (let i = 0; i < n; i++) {
      const c = Math.abs(diffs[i] - offset) > t.diffThreshold ? 1 : 0;
      this.covered[i] = c;
      if (c) this.rowHits[this.s.rowOf[i]]++;
    }
    let trackCov = 0, apronCov = 0;
    for (let r = 0; r < this.s.rowCount; r++) {
      const size = this.rowSize[r];
      if (!size) continue;
      if (this.rowHits[r] / size > t.rowFraction) {
        if (this.s.rowIsApron[r]) apronCov++; else trackCov++;
      }
    }
    const track = this.trackRows ? trackCov / this.trackRows : 0;
    const apron = this.apronRows ? apronCov / this.apronRows : 0;
    if (!(track >= t.trackTrigger || apron >= t.apronClear)) {
      // Slowly adapt the empty-line image where nothing is covering it.
      const a = t.bgAlpha;
      for (let i = 0; i < n; i++) if (!this.covered[i]) bg[i] += a * (samples[i] - offset - bg[i]);
    }
    this.recent.push(Uint8Array.from(samples));
    if (this.recent.length > t.stuckFrames) this.recent.shift();
    return this.step(track, apron, time);
  }

  /**
   * The judging part of push(), from one frame's covered shares of the track
   * and apron strips. Tools replay saved shares through it (no pixels needed).
   */
  step(track, apron, time) {
    const t = this.t;
    this.level = { track, apron };
    const busy = track >= t.trackTrigger || apron >= t.apronClear;
    if (!busy) this.busySince = null;
    else if (this.busySince === null) this.busySince = time;

    // Riders pass in well under a second. If the line has looked covered for
    // several seconds, the camera moved or the exposure jumped: the old image
    // of the empty line is wrong and would block every crossing from now on.
    if (this.busySince !== null && time - this.busySince >= t.stuckMs) {
      this._rebuildBackground();
      return null;
    }

    const h = this.history;
    // How long this frame stands for, counted only while something is on the track.
    const frameMs = this.prevTime === null ? 0 : Math.min(time - this.prevTime, 100);
    this.prevTime = time;
    const cov = track > t.groupLevel ? frameMs : 0;
    h.push({ time, track, apron, cov });
    let hit = null;

    // A team is several riders in a line: together they keep the line covered
    // for about half a second. A lone rider, or someone walking past the
    // camera, covers it for well under 0.3 s. Wait until it is clearly a team.
    if (this.pending) {
      const p = this.pending;
      this._feed(p, h[h.length - 1]);
      if (this._isTeam(p)) { if (!p.quick) hit = p.time; this.pending = null; }
      else if (time - p.time > t.groupWindowMs) {
        this.singles.push(p.time);
        if (p.quick) { this.retracted.push(p.time); if (this.retracted.length > 50) this.retracted.splice(0, 25); }
        this.pending = null;
      }
    }

    while (this.cand < h.length && time - h[this.cand].time >= t.lookaheadMs) {
      const r = this._judge(this.cand);
      if (r !== null && hit === null && !this.pending) {
        const p = { time: r, covered: 0, riders: 0, lastOn: null, quick: false };
        for (let i = this.cand; i < h.length; i++) this._feed(p, h[i]);
        if (this._isTeam(p)) hit = r;
        else {
          // Not a team yet: wait for the rest (a quick crossing is counted now, and checked the same way).
          p.quick = r >= this.quickFrom;
          this.pending = p;
          if (p.quick) hit = r;
        }
      }
      this._notePass(h[this.cand], r);
      this.cand++;
    }
    // Drop frames that no future candidate can look back to (keep one frame
    // at or before the look-back edge, so _judge knows the history is long enough).
    const oldest = this.cand < h.length ? h[this.cand].time : time;
    let drop = 0;
    while (drop + 1 < this.cand && h[drop + 1].time <= oldest - t.apronLookbackMs) drop++;
    if (drop) { h.splice(0, drop); this.cand -= drop; }
    return hit;
  }

  /** Adds one frame to a possible team: its covered time, and its riders (covered stretches with quiet between). */
  _feed(p, frame) {
    p.covered += frame.cov;
    if (!frame.cov) return;
    const gap = p.lastOn === null ? Infinity : frame.time - p.lastOn;
    if (gap > this.t.teamGapMs) p.riders = 1;      // first rider, or the line was quiet too long: start again
    else if (gap >= this.t.riderGapMs) p.riders++;  // quiet in between: the next rider
    p.lastOn = frame.time;
  }

  /** A team: the line covered long enough, or enough riders close behind each other. */
  _isTeam(p) {
    const t = this.t;
    return p.covered >= t.groupMinCoverMs || (t.groupMinRiders > 0 && p.riders >= t.groupMinRiders);
  }

  /** Adds a judged frame to the passes: r starts a new one, coverage counts while the line is not quiet for long. */
  _notePass(frame, r) {
    const p = this.passes;
    if (r !== null) {
      p.push({ time: r, covered: 0, last: frame.time });
      if (p.length > 30) p.shift();
    }
    const now = p[p.length - 1];
    if (!now || !frame.cov || frame.time - now.last > this.t.passGapMs) return;
    now.covered += frame.cov;
    now.last = frame.time;
  }

  _judge(c) {
    const t = this.t, h = this.history, cand = h[c];
    if (cand.track <= t.trackTrigger) return null;
    if (cand.time - h[0].time < t.apronLookbackMs) return null; // not enough history yet
    for (let i = 0; i < h.length; i++) {
      const dt = h[i].time - cand.time;
      if (dt < -t.apronLookbackMs || dt > t.lookaheadMs) continue;
      if (h[i].apron >= t.apronClear) return null;
    }
    const isNewPass = cand.time - this.lastOkTime > t.passGapMs;
    this.lastOkTime = cand.time;
    return isNewPass ? this._crossingTime(c) : null;
  }

  /**
   * Time of the crossing at frame c. Normally that frame's time. With
   * subFrame, the moment between the previous frame and this one where the
   * covered share of the line passed trackTrigger (straight-line
   * interpolation): the wheel arrived somewhere inside that frame interval,
   * and the more of the line it already covers, the earlier it came.
   */
  _crossingTime(c) {
    const t = this.t, h = this.history, cand = h[c];
    if (!t.subFrame || c === 0) return cand.time;
    const prev = h[c - 1];
    const dt = cand.time - prev.time;
    if (!(dt > 0) || dt > 100 || prev.track >= t.trackTrigger || cand.track <= prev.track) return cand.time;
    const f = (t.trackTrigger - prev.track) / (cand.track - prev.track);
    return prev.time + Math.min(1, Math.max(0, f)) * dt;
  }

  /**
   * Call when frames are skipped on purpose (the app rests between laps).
   * Forgets everything that assumes frames arrive back to back, so the jump in
   * time is not taken for a stuck line and old frames are not judged again.
   * The learned empty-line image is kept.
   */
  skipGap() {
    this.history = [];
    this.cand = 0;
    this.pending = null;
    this.busySince = null;
    this.prevTime = null;
    this.recent = [];
    this.level = { track: 0, apron: 0 };
  }

  _rebuildBackground() {
    const frames = this.recent, n = frames.length ? frames[0].length : 0, m = frames.length;
    const col = new Uint8Array(m);
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < m; k++) col[k] = frames[k][i];
      col.sort();
      this.bg[i] = col[m >> 1];
    }
    this.busySince = null;
    this.history = [];
    this.cand = 0;
    this.pending = null;
    this.relearns++;
  }

  _finishLearning() {
    const frames = this.learn, n = frames[0].length, m = frames.length;
    const bg = new Float32Array(n), col = new Uint8Array(m);
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < m; k++) col[k] = frames[k][i];
      col.sort();
      bg[i] = col[m >> 1];
    }
    this.bg = bg;
    this.learn = [];
  }
}

function median(arr) {
  // Histogram median for values in -255..255.
  const hist = new Uint32Array(511);
  for (let i = 0; i < arr.length; i++) hist[arr[i] + 255]++;
  let acc = 0;
  const half = arr.length / 2;
  for (let v = 0; v < 511; v++) {
    acc += hist[v];
    if (acc >= half) return v - 255;
  }
  return 0;
}

/**
 * Lap logic: the first crossing starts the clock; after each counted crossing
 * the line is ignored for `ignoreMs` so the following team is not counted.
 */
export class LapCounter {
  constructor(ignoreMs = 14000) {
    this.ignoreMs = ignoreMs;
    this.reset();
  }
  reset() {
    this.startTime = null;
    this.lastTime = null;
    this.laps = []; // {lap, ms, at}
    this.restarts = []; // crossings that restarted the lap after a workout pause
    this.restartPending = false;
  }
  /**
   * A workout was paused: the next counted crossing starts a new lap and
   * records none (type 'restart'), so the lap across the pause counts nowhere.
   */
  restartNext() {
    if (this.lastTime !== null) this.restartPending = true;
  }
  crossing(time) {
    if (this.lastTime === null) {
      this.startTime = this.lastTime = time;
      return { type: 'start', at: time };
    }
    const since = time - this.lastTime;
    if (since < this.ignoreMs) return { type: 'ignored', at: time, since };
    if (this.restartPending) {
      this.restartPending = false;
      this.lastTime = time;
      this.restarts.push(time);
      return { type: 'restart', at: time };
    }
    const lap = { lap: this.laps.length + 1, ms: since, at: time };
    this.laps.push(lap);
    this.lastTime = time;
    return { type: 'lap', ...lap };
  }
  /**
   * Sets the latest lap to `ms` by moving the crossing that ended it (the
   * next lap is then timed from there). Only the latest lap, and not past
   * `now` when given. Returns the lap with `was` { ms, at }, or null.
   */
  editLast(ms, now = null) {
    const last = this.laps[this.laps.length - 1];
    if (!last || !Number.isFinite(ms) || ms <= 0) return null;
    const from = last.at - last.ms;
    if (now !== null && from + ms > now) return null;
    const was = { ms: last.ms, at: last.at };
    last.ms = ms;
    last.at = from + ms;
    last.edited = true;
    this.lastTime = last.at;
    return { ...last, was };
  }
  undoLast() {
    // Removes the most recent crossing, as if it never happened.
    const lastRestart = this.restarts[this.restarts.length - 1];
    const lastLap = this.laps[this.laps.length - 1];
    if (lastRestart !== undefined && (!lastLap || lastRestart > lastLap.at)) {
      // The latest crossing restarted the lap: undo that, and wait for it again.
      this.restarts.pop();
      this.lastTime = lastLap ? lastLap.at : this.startTime;
      this.restartPending = true;
      return { restart: true, at: lastRestart };
    }
    const last = this.laps.pop();
    if (!last) {
      if (this.startTime !== null) this.reset();
      return null;
    }
    this.lastTime = last.at - last.ms;
    return last;
  }
}

/**
 * True while the line is inside the ignore window after a counted crossing and
 * more than `resumeEarlyMs` from its end. Nothing seen then can count, so the
 * app skips detection to save power. Resuming early gives the detector fresh
 * frames (it looks 0.25 s back) before a lap can count again.
 */
export const RESUME_EARLY_MS = 1500;
export function inRestWindow(counter, time, resumeEarlyMs = RESUME_EARLY_MS) {
  if (counter.lastTime === null) return false;
  return time >= counter.lastTime && time < counter.lastTime + counter.ignoreMs - resumeEarlyMs;
}

/**
 * When the rest window `time` is in ends (detection starts again; frame
 * clock), or 0 outside it. The Android app does its heavy work (rider
 * identification, the stitched photo-finish) before then, so it never slows
 * the camera while riders cross.
 */
export function restEnd(counter, time, resumeEarlyMs = RESUME_EARLY_MS) {
  return inRestWindow(counter, time, resumeEarlyMs) ? counter.lastTime + counter.ignoreMs - resumeEarlyMs : 0;
}

/**
 * Auto ignore time: the window after a counted crossing follows the pace.
 * It is a share (`ratio`) of the expected lap, the faster of the target for
 * the lap being ridden (fast end of its range) and the faster of the last
 * `recent` laps, so a lap a quarter faster than both still counts. Never under
 * `minMs` (the team behind comes 2-4 s later). It goes above `baseMs` (the
 * ignore time set by hand) only when `stretch` is on, there is a target and at
 * least one lap has been seen; free riding, rests and the first lap stay at or
 * under it. No lap and no target: `baseMs`.
 *   laps: [{ ms }] counted laps, oldest first; targetMs: ms or null.
 */
export const AUTO_IGNORE = { ratio: 0.75, minMs: 8000, maxMs: 30000, recent: 2 };
export function autoIgnoreMs({ baseMs, laps = [], targetMs = null, stretch = true }, opts = AUTO_IGNORE) {
  const recent = laps.slice(-opts.recent).map((l) => l.ms).filter((ms) => Number.isFinite(ms) && ms > 0);
  const lapMs = recent.length ? Math.min(...recent) : null;
  const target = Number.isFinite(targetMs) && targetMs > 0 ? targetMs : null;
  const known = [target, lapMs].filter((x) => x !== null);
  if (!known.length) return baseMs;
  const cap = stretch && target !== null && lapMs !== null ? Math.max(baseMs, opts.maxMs) : baseMs;
  const ms = Math.max(opts.minMs, Math.floor((opts.ratio * Math.min(...known)) / 100) * 100);
  return Math.min(cap, ms);
}

/** "17.4" style text for a lap in milliseconds. */
export function formatLap(ms, decimals = 1) {
  const s = ms / 1000;
  if (s < 60) return s.toFixed(decimals);
  const m = Math.floor(s / 60);
  const rest = (s - m * 60).toFixed(decimals).padStart(decimals ? decimals + 3 : 2, '0');
  return `${m}:${rest}`;
}
