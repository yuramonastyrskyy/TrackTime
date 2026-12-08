// Rider identification: which rider crossed the finish line, and who led
// each lap. No tags: riders are told apart by the colours of their jersey,
// legs and bike, backed up by an appearance (re-ID) vector.
//
// The Android app (TrackCameraPlugin + RiderEngine) looks at the frames around
// each lap's crossing and reports, per frame, the riders near the line with
// their features. Here, with no browser APIs (tested in Node):
//   pickCrossings  frames -> one crossing per rider (where they were closest to the line)
//   RiderBook      the riders seen so far; matches a lap's crossings to them,
//                  learns new riders, takes corrections, and says how sure it is.

export const RIDER_TUNING = {
  bandFrac: 0.125,     // crossing: rider centre within this share of the frame width from the line
  minHeight: 0.12,     // rider box at least this share of the frame height (far or tiny: not a rider)
  trackMargin: 0.06,   // ...instead the wheels must be on the track: box bottom between line top and inner end, give or take this
  maxHeight: 0.5,      // taller than this share of the frame: someone right by the camera
  needBike: false,     // blurred bikes are often missed, so a bike is not required...
  maxGapMs: 90,        // same rider in frames at most this far apart...
  maxStepFrac: 0.4,    // ...moving at most this share of the frame width per 33 ms
  colourWeight: 1,     // weights of the two features in the similarity
  regionWeights: [1, 0.8, 1.5], // colour of the upper body, legs, bike (the bike tells riders in the same kit apart)
  reidWeight: 0.5,   // re-ID counts half as much as colour (blur hurts it more)
  newRider: 0.2,       // best similarity below this: a rider not seen before
  sure: 0.5,           // best similarity at least this...
  sureMargin: 0.08,    // ...and this far ahead of the next rider: sure
  leadBeforeMs: 400,   // lap leader: first rider at most this long before the lap's crossing time...
  leadAfterMs: 1500,   // ...or this long after it
  centreK: 8,          // centring grows with what was seen: weight n / (n + centreK) after n crossings...
  centreMax: 60,       // ...the centre is the mean of about the last this many crossings
  maxSamples: 12,      // samples kept per look (the most recent and the confirmed ones)
  maxLooks: 8,         // looks kept per rider (another kit or bike is another look; the oldest unused goes)
  newLook: 0.5,        // a correction less like the rider's looks than this starts a new look
  nameMin: 0.5,        // after a session: a session rider takes a kept rider's name when their closest look is at least this alike...
  nameSure: 0.7,       // ...sure when at least this alike...
  nameMargin: 0.1,     // ...and this far ahead of the next kept rider
  sameLook: 0.8,       // a session rider this like one of the kept rider's looks adds to it; less alike: a new look
  minNewCrossings: 6,  // a session rider not like anyone kept becomes a kept rider from this many crossings (fewer: this session only)
};

// ---------- crossings ----------

const lineXAt = (line, w, h, y) => {
  const x1 = line.top.x * w, y1 = line.top.y * h, x2 = line.inner.x * w, y2 = line.inner.y * h;
  if (Math.abs(y2 - y1) < 1e-3) return (x1 + x2) / 2;
  return x1 + ((x2 - x1) * (y - y1)) / (y2 - y1);
};

/** Is this detection a rider on the track (not a runner, a coach on the apron, or someone by the camera)? */
export function isRider(p, frame, line, tuning = RIDER_TUNING) {
  const [x1, y1, x2, y2] = p.box;
  const h = frame.h, w = frame.w;
  if (y2 - y1 < tuning.minHeight * h || y2 - y1 > tuning.maxHeight * h) return false;
  if (tuning.needBike && !p.bike) return false;
  const bottom = Math.max(y2, p.bike ? p.bike[3] : y2) / h;
  const lo = Math.min(line.top.y, line.inner.y) - tuning.trackMargin, hi = Math.max(line.top.y, line.inner.y) + tuning.trackMargin;
  if (bottom < lo || bottom > hi) return false;
  const cx = (x1 + x2) / 2;
  return Math.abs(cx - lineXAt(line, w, h, (y1 + y2) / 2)) <= tuning.bandFrac * w;
}

/**
 * Frames ({ t, w, h, people: [{ box, bike, col, emb, thumb }] }) to crossings:
 * one per rider, from the frame where the rider was closest to the line.
 * A rider shows in a few frames in a row, moving the same way; the next rider
 * in a paceline starts again on the far side of the line.
 */
export function pickCrossings(frames, line, tuning = RIDER_TUNING) {
  const dets = [];
  for (const f of [...frames].sort((a, b) => a.t - b.t)) {
    for (const p of f.people || []) {
      if (!isRider(p, f, line, tuning)) continue;
      const cx = (p.box[0] + p.box[2]) / 2;
      const lx = lineXAt(line, f.w, f.h, (p.box[1] + p.box[3]) / 2);
      dets.push({ t: f.t, w: f.w, h: f.h, cx, off: cx - lx, p, fv: f.fv || 1 });
    }
  }
  // Riding direction: the way most riders move from frame to frame.
  let dirVotes = 0;
  for (let i = 1; i < dets.length; i++) {
    const a = dets[i - 1], b = dets[i];
    if (b.t > a.t && b.t - a.t <= tuning.maxGapMs) dirVotes += Math.sign(b.cx - a.cx);
  }
  const dir = dirVotes < 0 ? -1 : 1;
  const tracks = [];
  for (const d of dets) {
    let best = null;
    for (const tr of tracks.slice(-4)) {
      const last = tr[tr.length - 1];
      const dt = d.t - last.t;
      if (dt === 0) {
        if (Math.abs(d.cx - last.cx) < 0.06 * d.w) best = tr; // same rider twice in one frame
        continue;
      }
      if (dt < 0 || dt > tuning.maxGapMs) continue;
      const step = (d.cx - last.cx) * dir;
      if (step > 0.03 * d.w && step < tuning.maxStepFrac * d.w * (dt / 33.3)) best = tr;
    }
    if (best) best.push(d); else tracks.push([d]);
  }
  return tracks.map((tr) => {
    const c = tr.reduce((a, b) => (Math.abs(b.off) < Math.abs(a.off) ? b : a));
    return { t: c.t, box: c.p.box, bike: c.p.bike, col: c.p.col, emb: c.p.emb, thumb: c.p.thumb || null, fv: c.fv };
  });
}

// ---------- maths ----------

const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
const norm = (a) => { const n = Math.sqrt(dot(a, a)); return n > 0 ? a.map((v) => v / n) : a.map(() => 0); };
const meanOf = (vs) => {
  const m = new Array(vs[0].length).fill(0);
  for (const v of vs) for (let i = 0; i < m.length; i++) m[i] += v[i];
  return m.map((x) => x / vs.length);
};
const sub = (a, b) => a.map((v, i) => v - b[i]);

/**
 * Minimum-cost assignment (Hungarian algorithm) for a rows x cols cost
 * matrix with rows <= cols. Returns the column of each row.
 */
export function assign(cost) {
  const n = cost.length, m = cost[0]?.length || 0;
  if (!n) return [];
  const INF = 1e18, u = new Array(n + 1).fill(0), v = new Array(m + 1).fill(0), p = new Array(m + 1).fill(0), way = new Array(m + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    p[0] = i; let j0 = 0;
    const minv = new Array(m + 1).fill(INF), used = new Array(m + 1).fill(false);
    do {
      used[j0] = true; const i0 = p[j0]; let delta = INF, j1 = 0;
      for (let j = 1; j <= m; j++) {
        if (used[j]) continue;
        const cur = cost[i0 - 1][j - 1] - u[i0] - v[j];
        if (cur < minv[j]) { minv[j] = cur; way[j] = j0; }
        if (minv[j] < delta) { delta = minv[j]; j1 = j; }
      }
      for (let j = 0; j <= m; j++) {
        if (used[j]) { u[p[j]] += delta; v[j] -= delta; } else minv[j] -= delta;
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do { const j1 = way[j0]; p[j0] = p[j1]; j0 = j1; } while (j0);
  }
  const out = new Array(n).fill(-1);
  for (let j = 1; j <= m; j++) if (p[j]) out[p[j] - 1] = j - 1;
  return out;
}

// ---------- riders ----------

/**
 * Riders and how they look. A rider has one or more looks (a kit and a bike:
 * the same person in another jersey or on another bike is another look);
 * each look keeps a few samples (colour and re-ID vectors). A crossing is
 * compared with the mean of each look's samples, and a rider scores as their
 * closest look. Features are centred on the running mean of the crossings
 * seen (see centreShare), so colours every rider shares (the track, the
 * hall's light) count for little.
 *
 * Two books are in use: during timing a fresh one per session (see RiderRun:
 * riders are only matched to riders of the same session, one look each), and
 * the kept one, the riders' profiles, which names a session's riders after
 * Stop (nameRiders) and takes the corrections.
 */
export class RiderBook {
  constructor(tuning = RIDER_TUNING, prefix = 'r') {
    this.tuning = tuning;
    this.prefix = prefix; // ids: r1, r2, ... (a session's own riders: s1, s2, ...)
    this.riders = [];   // { id, name, looks: [{ samples: [{ col, emb, sure }], centroid }], thumb }
    this.centre = null; // { col, emb, n }: mean of the crossings seen so far
    this.nextId = 1;
    this.fv = null;     // colour features version (the app's RiderVision.FEATURES); riders learnt with another are dropped
  }

  /** Comparable vector of a crossing (centred, both parts scaled to length 1, weighted). */
  vec(c) {
    const t = this.tuning;
    const rw = t.regionWeights || [1, 1, 1], n = c.col.length / 3;
    const a = this.centreShare(), cc = this.centre.col;
    const col = norm(c.col.map((v, i) => v - a * cc[i]).map((v, i) => v * rw[Math.min(2, Math.floor(i / n))])).map((v) => v * t.colourWeight);
    const ce = this.centre.emb;
    const emb = c.emb ? norm(ce ? c.emb.map((v, i) => v - a * ce[i]) : c.emb).map((v) => v * t.reidWeight) : [];
    return norm(col.concat(emb));
  }

  /**
   * How much of the centre to take away. Centring makes colours every rider
   * shares (the track, the light) count for little, but with only a few
   * crossings seen the "centre" is those riders themselves, and one rider
   * seen alone would look like no one at all, so it starts small.
   */
  centreShare() {
    const n = this.centre?.n ?? 0, k = this.tuning.centreK ?? 8;
    return n / (n + k);
  }

  /** Adds crossings to the running centre (the riders' centroids follow). */
  updateCentre(crossings) {
    const max = this.tuning.centreMax ?? 60;
    for (const c of crossings) {
      if (!this.centre) { this.centre = { col: [...c.col], emb: c.emb ? [...c.emb] : null, n: 1 }; continue; }
      const n = Math.min(this.centre.n + 1, max), w = 1 / n;
      this.centre.col = this.centre.col.map((v, i) => v + (c.col[i] - v) * w);
      if (this.centre.emb && c.emb) this.centre.emb = this.centre.emb.map((v, i) => v + (c.emb[i] - v) * w);
      this.centre.n = n;
    }
    for (const r of this.riders) for (const l of r.looks) l.centroid = null;
  }

  /** A colour features version; riders learnt with another one are dropped. */
  useFeatures(fv) {
    if (this.fv === fv) return;
    if (this.fv !== null || this.riders.length) { this.riders = []; this.centre = null; }
    this.fv = fv;
  }

  addRider(c, name = null) {
    const id = `${this.prefix}${this.nextId++}`;
    const r = { id, name: name || `Rider ${this.riders.length + 1}`, looks: [], thumb: c.thumb || null };
    this.riders.push(r);
    this.learn(r, c, true);
    return r;
  }

  /** A new look for rider r (oldest dropped past maxLooks); returns it. */
  addLook(r) {
    const look = { samples: [], centroid: null };
    r.looks.push(look);
    while (r.looks.length > (this.tuning.maxLooks ?? 8)) r.looks.shift();
    return look;
  }

  /** The look of r closest to crossing c ({ look, sim }), or null when r has none. */
  nearestLook(r, c) {
    if (!r.looks.length) return null;
    const v = this.vec(c);
    let best = null;
    for (const look of r.looks) {
      const sim = dot(v, this.lookCentroid(look));
      if (!best || sim > best.sim) best = { look, sim };
    }
    return best;
  }

  /** Adds crossing c to a look of r (the closest unless given), keeping at most maxSamples; `from` tags the session it came from. */
  learn(r, c, sure, look = null, from = null) {
    look ||= this.nearestLook(r, c)?.look || this.addLook(r);
    look.samples.push(from ? { col: c.col, emb: c.emb, sure, from } : { col: c.col, emb: c.emb, sure });
    if (look.samples.length > this.tuning.maxSamples) {
      const drop = look.samples.findIndex((s) => !s.sure);
      look.samples.splice(drop >= 0 ? drop : 0, 1);
    }
    if (!r.thumb && c.thumb) r.thumb = c.thumb;
    if (!look.thumb && c.thumb) look.thumb = c.thumb; // one picture per look, for the rider's profile
    look.centroid = null;
  }

  lookCentroid(look) {
    if (!look.centroid) look.centroid = norm(meanOf(look.samples.map((s) => this.vec(s))));
    return look.centroid;
  }

  /** Similarity of a crossing to every rider (same order as this.riders): their closest look. */
  scores(c) {
    const v = this.vec(c);
    return this.riders.map((r) => {
      let best = -1;
      for (const look of r.looks) best = Math.max(best, dot(v, this.lookCentroid(look)));
      return best;
    });
  }

  /**
   * Names the crossings of one lap. Each rider at most once per lap (a
   * rider cannot cross twice within a few seconds); a crossing too unlike
   * everyone becomes a new rider. Returns, per crossing, { rider, sim,
   * margin, sure, isNew }.
   */
  addLap(crossings) {
    if (!crossings.length) return [];
    this.useFeatures(crossings[0].fv || 1);
    this.updateCentre(crossings);
    const t = this.tuning, R = this.riders.length;
    const S = crossings.map((c) => this.scores(c));
    // Columns: the known riders, then one "new rider" slot per crossing.
    const cost = S.map((row, i) => {
      const r = row.map((s) => -s);
      for (let k = 0; k < crossings.length; k++) r.push(k === i ? -t.newRider : 1e6);
      return r;
    });
    const cols = R + crossings.length;
    const pad = cost.map((r) => (r.length < cols ? r.concat(new Array(cols - r.length).fill(1e6)) : r));
    const pick = assign(pad);
    const out = crossings.map((c, i) => {
      const row = S[i];
      const sorted = [...row].sort((a, b) => b - a);
      const j = pick[i];
      if (j < R) {
        const sim = row[j];
        const others = row.filter((_, k) => k !== j);
        const margin = sim - (others.length ? Math.max(...others) : -1);
        const best = sorted[0] === sim;
        return { rider: this.riders[j], sim, margin, sure: best && sim >= t.sure && margin >= t.sureMargin, isNew: false };
      }
      return { rider: null, sim: sorted[0] ?? -1, margin: 0, sure: !R || (sorted[0] ?? -1) < t.newRider - 0.1, isNew: true };
    });
    // Learn: new riders first, then add the sure matches as samples.
    out.forEach((o, i) => {
      if (o.isNew) o.rider = this.addRider(crossings[i]);
      else if (o.sure) this.learn(o.rider, crossings[i], false);
    });
    return out.map((o) => ({ ...o, rider: o.rider.id }));
  }

  /**
   * A correction: this crossing is rider id (or a new rider when id is
   * null). It joins the rider's closest look, or starts a new look when it
   * is unlike all of them (another kit or bike). Returns the rider.
   */
  correct(crossing, id) {
    let r = id ? this.riders.find((x) => x.id === id) : null;
    if (!r) return this.addRider(crossing);
    const near = this.centre ? this.nearestLook(r, crossing) : null;
    this.learn(r, crossing, true, near && near.sim < (this.tuning.newLook ?? 0.5) ? this.addLook(r) : null);
    return r;
  }

  /**
   * After a session: names its riders from these profiles. `group` is one
   * entry per rider of the session ({ crossings: [{ col, emb, thumb }] },
   * crossings in time order). Each group is compared with every look of
   * every profile; one profile per group at most (Hungarian), and only when
   * close enough (nameMin). A named group adds its look to the profile (to
   * the look it matches, or as a new look); an unnamed group with at least
   * minNewCrossings crossings becomes a new profile, a smaller one stays
   * nameless (null: the session keeps it as a rider of its own).
   * Returns per group { id, sim, margin, sure, isNew }.
   */
  nameRiders(groups, fv = 1, from = null) {
    const t = this.tuning;
    this.useFeatures(fv);
    if (!groups.length) return [];
    this.updateCentre(groups.flatMap((g) => g.crossings));
    const R = this.riders.length;
    const means = groups.map((g) => norm(meanOf(g.crossings.map((c) => this.vec(c)))));
    const S = means.map((m) => this.riders.map((r) => {
      let best = -1;
      for (const look of r.looks) best = Math.max(best, dot(m, this.lookCentroid(look)));
      return best;
    }));
    const nameMin = t.nameMin ?? 0.5;
    const cost = S.map((row, i) => {
      const r = row.map((s) => -s);
      for (let k = 0; k < groups.length; k++) r.push(k === i ? -nameMin : 1e6);
      return r;
    });
    const pick = R ? assign(cost) : groups.map((_, i) => i);
    const out = groups.map((g, i) => {
      const j = pick[i], row = S[i];
      if (j < R) {
        const sim = row[j], others = row.filter((_, k) => k !== j);
        const margin = sim - (others.length ? Math.max(...others) : -1);
        return { r: this.riders[j], sim, margin, sure: sim >= (t.nameSure ?? 0.7) && margin >= (t.nameMargin ?? 0.1), isNew: false };
      }
      return { r: null, sim: row.length ? Math.max(...row) : -1, margin: 0, sure: true, isNew: true };
    });
    out.forEach((o, i) => {
      const cr = groups[i].crossings;
      // Samples for the look: spread over the session.
      const n = Math.min(cr.length, t.maxSamples), take = [];
      for (let k = 0; k < n; k++) take.push(cr[Math.floor((k + 0.5) * cr.length / n)]);
      if (o.isNew) {
        if (cr.length < (t.minNewCrossings ?? 3)) return;
        o.r = this.addRider(take[0]);
        o.r.looks[0].samples[0].from = from;
        for (const c of take.slice(1)) this.learn(o.r, c, false, o.r.looks[0], from);
        return;
      }
      // Same look as one kept (close enough) or a new one.
      let bestLook = null, bestSim = -1;
      for (const look of o.r.looks) {
        const s = dot(means[i], this.lookCentroid(look));
        if (s > bestSim) { bestSim = s; bestLook = look; }
      }
      const look = bestSim >= (t.sameLook ?? 0.8) ? bestLook : this.addLook(o.r);
      if (look !== bestLook) o.newLook = true;
      // A look seen again takes a third of its samples from this session (the rest stay, so a wrong name can be taken back).
      const add = look === bestLook ? take.filter((_, k) => k % 3 === 1).slice(0, Math.ceil(t.maxSamples / 3)) : take;
      for (const c of add) this.learn(o.r, c, false, look, from);
      // Keep the look just used last, so the oldest unused one goes first.
      o.r.looks = o.r.looks.filter((l) => l !== look).concat(look);
    });
    return out.map((o) => ({ id: o.r ? o.r.id : null, name: o.r ? o.r.name : null, sim: o.sim, margin: o.margin, sure: o.sure, isNew: o.isNew, newLook: !!o.newLook }));
  }

  rename(id, name) {
    const r = this.riders.find((x) => x.id === id);
    if (r) r.name = String(name || '').trim().slice(0, 30) || r.name;
  }

  byId(id) { return this.riders.find((x) => x.id === id) || null; }

  /** Drops one rider (the app learns them again as new if they ride). */
  forget(id) {
    const n = this.riders.length;
    this.riders = this.riders.filter((x) => x.id !== id);
    return this.riders.length < n;
  }

  /**
   * Two riders that are one person: dropId's looks go to keepId (the oldest
   * go first past maxLooks) and dropId is gone.
   */
  merge(keepId, dropId) {
    const keep = this.byId(keepId), drop = this.byId(dropId);
    if (!keep || !drop || keep === drop) return false;
    keep.looks = keep.looks.concat(drop.looks);
    while (keep.looks.length > (this.tuning.maxLooks ?? 8)) keep.looks.shift();
    keep.thumb ||= drop.thumb;
    this.riders = this.riders.filter((x) => x !== drop);
    // Saved sessions still say dropId: syncSaved moves them to keepId.
    this.aliases = this.aliases || {};
    for (const k of Object.keys(this.aliases)) if (this.aliases[k] === dropId) this.aliases[k] = keepId;
    this.aliases[dropId] = keepId;
    return true;
  }

  /**
   * Takes back what one session (tag `from`) taught rider id: its samples go,
   * and looks left empty with them; a rider left with no look at all is
   * dropped. Returns true when something went.
   */
  unlearn(id, from) {
    const r = this.byId(id);
    if (!r || !from) return false;
    let gone = false;
    for (const l of r.looks) {
      const keep = l.samples.filter((x) => x.from !== from);
      if (keep.length !== l.samples.length) { gone = true; l.samples = keep; l.centroid = null; }
    }
    r.looks = r.looks.filter((l) => l.samples.length);
    if (!r.looks.length) this.riders = this.riders.filter((x) => x !== r);
    return gone;
  }

  /**
   * Takes back one crossing that was taught to rider id (a correction moved
   * it to someone else): samples with the same colours go, and looks left
   * empty with them; a rider left with no look at all is dropped (as unlearn).
   */
  unlearnCrossing(id, c) {
    const r = this.byId(id);
    if (!r || !c?.col) return false;
    const same = (s) => s.col.length === c.col.length && s.col.every((v, i) => Math.abs(v - c.col[i]) < 0.0012);
    let gone = false;
    for (const l of r.looks) {
      const keep = l.samples.filter((x) => !same(x));
      if (keep.length !== l.samples.length) { gone = true; l.samples = keep; l.centroid = null; }
    }
    r.looks = r.looks.filter((l) => l.samples.length);
    if (!r.looks.length) this.riders = this.riders.filter((x) => x !== r);
    return gone;
  }

  /**
   * Looks of rider id that look alike (centroids at least `min` alike,
   * sameLook by default): [{ a, b, sim }] with look indexes, most alike first.
   */
  similarLooks(id, min = this.tuning.sameLook ?? 0.8) {
    const r = this.byId(id);
    if (!r || !this.centre || r.looks.length < 2) return [];
    const out = [];
    for (let a = 0; a < r.looks.length; a++) for (let b = a + 1; b < r.looks.length; b++) {
      const sim = dot(this.lookCentroid(r.looks[a]), this.lookCentroid(r.looks[b]));
      if (sim >= min) out.push({ a, b, sim });
    }
    return out.sort((x, y) => y.sim - x.sim);
  }

  /**
   * Several looks of rider id (indexes) are one: their samples go into the
   * first (spread over all of them past maxSamples, confirmed ones first),
   * which keeps the first name and picture found. Returns true when merged.
   */
  mergeLooks(id, idx) {
    const r = this.byId(id);
    const looks = [...new Set(idx)].filter((i) => r?.looks[i]).map((i) => r.looks[i]);
    if (looks.length < 2) return false;
    const [keep, ...rest] = looks;
    let all = looks.flatMap((l) => l.samples);
    const max = this.tuning.maxSamples;
    if (all.length > max) {
      const sure = all.filter((x) => x.sure), other = all.filter((x) => !x.sure);
      const spread = (xs, n) => Array.from({ length: n }, (_, k) => xs[Math.floor((k + 0.5) * xs.length / n)]);
      all = sure.length >= max ? spread(sure, max) : sure.concat(spread(other, max - sure.length));
    }
    keep.samples = all;
    keep.centroid = null;
    for (const l of rest) { keep.name ||= l.name; keep.thumb ||= l.thumb; }
    r.looks = r.looks.filter((l) => !rest.includes(l));
    return true;
  }

  /**
   * Looks of rider fromId (indexes) were someone else: they move to rider
   * toId, or to a new rider (toId null). All of a rider's looks moving is
   * a merge (merge()). Returns the rider they went to, or null.
   */
  moveLooks(fromId, idx, toId = null) {
    const from = this.byId(fromId);
    const looks = [...new Set(idx)].filter((i) => from?.looks[i]).map((i) => from.looks[i]);
    if (!looks.length || fromId === toId) return null;
    let to = toId ? this.byId(toId) : null;
    if (toId && !to) return null;
    if (to && looks.length === from.looks.length) return this.merge(to.id, from.id) ? to : null;
    if (!to) {
      to = { id: `${this.prefix}${this.nextId++}`, name: `Rider ${this.riders.length + 1}`, looks: [], thumb: looks.find((l) => l.thumb)?.thumb || null };
      this.riders.push(to);
    }
    from.looks = from.looks.filter((l) => !looks.includes(l));
    to.looks = to.looks.concat(looks);
    while (to.looks.length > (this.tuning.maxLooks ?? 8)) to.looks.shift();
    to.thumb ||= looks.find((l) => l.thumb)?.thumb || null;
    if (!from.looks.length) this.riders = this.riders.filter((x) => x !== from);
    return to;
  }

  /** Forgets looks of rider id (indexes); a rider keeps at least one (forget() drops a rider). */
  forgetLooks(id, idx) {
    const r = this.byId(id);
    const looks = [...new Set(idx)].filter((i) => r?.looks[i]).map((i) => r.looks[i]);
    if (!looks.length || looks.length >= r.looks.length) return false;
    r.looks = r.looks.filter((l) => !looks.includes(l));
    return true;
  }

  /** Takes samples (by index) out of look `li` of rider id; the look keeps at least one. */
  removeSamples(id, li, sampleIdx) {
    const look = this.byId(id)?.looks[li];
    const drop = new Set(sampleIdx);
    if (!look || !drop.size) return false;
    const keep = look.samples.filter((_, i) => !drop.has(i));
    if (!keep.length || keep.length === look.samples.length) return false;
    look.samples = keep;
    look.centroid = null;
    return true;
  }

  /**
   * Some samples (by index) of look `li` of rider id are another look: a
   * new look of the same rider (to null), another look of theirs (to
   * { look }), or another rider (to { rider }: their closest look when
   * alike, else a new one; rider null = someone new). The look keeps at
   * least one sample. `thumb` pictures the look they start, if new.
   * Returns { rider, look } where they went, or null.
   */
  moveSamples(id, li, sampleIdx, to = null, thumb = null) {
    const r = this.byId(id), look = r?.looks[li];
    const pick = new Set(sampleIdx);
    if (!look || !pick.size) return null;
    const moved = look.samples.filter((_, i) => pick.has(i));
    const keep = look.samples.filter((_, i) => !pick.has(i));
    if (!moved.length || !keep.length) return null;
    let dest = r, target = null;
    if (to && 'rider' in to) {
      if (to.rider === id) return null;
      dest = to.rider ? this.byId(to.rider) : null;
      if (to.rider && !dest) return null;
      if (!dest) {
        dest = { id: `${this.prefix}${this.nextId++}`, name: `Rider ${this.riders.length + 1}`, looks: [], thumb: thumb || null };
        this.riders.push(dest);
      } else if (this.centre && dest.looks.length) {
        const near = this.nearestLook(dest, moved[0]);
        if (near && near.sim >= (this.tuning.sameLook ?? 0.8)) target = near.look;
      }
    } else if (to && to.look != null) {
      target = r.looks[to.look];
      if (!target || target === look) return null;
    }
    look.samples = keep;
    look.centroid = null;
    if (!target) target = this.addLook(dest);
    target.samples = target.samples.concat(moved);
    while (target.samples.length > this.tuning.maxSamples) {
      const drop = target.samples.findIndex((x) => !x.sure);
      target.samples.splice(drop >= 0 ? drop : 0, 1);
    }
    target.centroid = null;
    if (!target.thumb && thumb) target.thumb = thumb;
    if (!dest.thumb && thumb) dest.thumb = thumb;
    return { rider: dest.id, look: dest.looks.indexOf(target) };
  }

  /** A name for look `li` of rider id ('' takes it away). */
  nameLook(id, li, name) {
    const look = this.byId(id)?.looks[li];
    if (!look) return false;
    const clean = String(name || '').trim().slice(0, 30);
    if (clean) look.name = clean; else delete look.name;
    return true;
  }

  /** The rider's picture (the Riders tab, guesses in the review). */
  setPicture(id, thumb) {
    const r = this.byId(id);
    if (!r || !thumb) return false;
    r.thumb = thumb;
    return true;
  }

  /** Number of samples a rider keeps over all their looks. */
  sampleCount(id) { return (this.byId(id)?.looks || []).reduce((n, l) => n + l.samples.length, 0); }
}

/** Lap leader: the first rider to cross near the lap's crossing time (ms). */
export function lapLeader(lapRiders, lapT, tuning = RIDER_TUNING) {
  let best = null;
  for (const r of lapRiders) {
    if (r.t < lapT - tuning.leadBeforeMs || r.t > lapT + tuning.leadAfterMs) continue;
    if (!best || r.t < best.t) best = r;
  }
  return best;
}

// ---------- one timing session ----------

const r3 = (v) => Math.round(v * 1000) / 1000;

/**
 * Rider identification for one timing session. The app reports frames
 * (addFrames); each counted crossing (start = key 0, lap n = key n) has a
 * window from just before it to WINDOW_AFTER_MS after it. Once a window is
 * complete (finish), its crossings are matched to the riders seen so far in
 * this session (a book of its own, so riders kept from other days, perhaps
 * in other kit, cannot take them). At summary (after Stop) the session's
 * riders are named from the kept book's profiles (RiderBook.nameRiders).
 * Corrections come from the review after Stop.
 */
export const WINDOW_BEFORE_MS = 500, WINDOW_AFTER_MS = 8000;

export class RiderRun {
  constructor(line, book = new RiderBook()) {
    this.line = line;
    this.book = book;                    // the kept riders (profiles): names after the session
    this.local = new RiderBook(book.tuning, 's'); // this session's riders, matched lap by lap
    this.windows = [];   // { key, T, frames: [], done: false, crossings: [] }
    this.named = null;   // session rider id -> { id, name, sure } once named (summary)
  }

  /** A counted crossing at sensor time T (ms). A repeated key (after Undo) replaces the old one. */
  addCrossing(key, T) {
    this.windows = this.windows.filter((w) => w.key !== key || w.done);
    this.windows.push({ key, T, frames: [], done: false, crossings: [] });
  }

  /** Drops a crossing (Undo). */
  dropCrossing(key) { this.windows = this.windows.filter((w) => w.key !== key); }

  addFrames(frames) {
    for (const f of frames) {
      const w = this.windows.find((x) => !x.done && f.t >= x.T - WINDOW_BEFORE_MS && f.t <= x.T + WINDOW_AFTER_MS);
      if (w) w.frames.push(f);
    }
  }

  /** Windows that ended before time `now` (ms) can be finished; returns the finished keys. */
  finishUpTo(now) {
    const keys = [];
    for (const w of [...this.windows].sort((a, b) => a.T - b.T)) {
      if (w.done || w.T + WINDOW_AFTER_MS > now) continue;
      const cr = pickCrossings(w.frames, this.line, this.book.tuning);
      const res = this.local.addLap(cr);
      w.crossings = cr.map((c, i) => ({ ...c, rider: res[i].rider, sure: res[i].sure, sim: r3(res[i].sim) }));
      w.frames = [];
      w.done = true;
      keys.push(w.key);
    }
    return keys;
  }

  finishAll() { return this.finishUpTo(Infinity); }

  window(key) { return this.windows.find((w) => w.key === key) || null; }

  /** The leader crossing of a key (not counting crossings marked "not a team rider"). */
  leader(key) {
    const w = this.window(key);
    if (!w || !w.done) return null;
    return lapLeader(w.crossings.filter((c) => c.rider !== IGNORED), w.T, this.book.tuning);
  }

  /** Review: crossing i of key is rider id (a kept rider, once named), a new rider (null) or IGNORED. */
  correct(key, i, id) {
    const c = this.window(key)?.crossings[i];
    if (!c) return;
    this.nameAll();
    if (id === IGNORED) { c.rider = IGNORED; c.sure = true; return; }
    c.rider = this.book.correct(c, id).id;
    c.sure = true;
  }

  /**
   * Once, when the session is over: the session's riders get the names of
   * the kept riders they look like (new kept riders for the rest, or riders
   * of this session only when seen just once or twice), and every crossing
   * takes its rider's kept id.
   */
  nameAll() {
    if (this.named) return;
    this.named = new Map();
    const done = this.windows.filter((w) => w.done).sort((a, b) => a.T - b.T);
    const by = new Map();
    for (const w of done) for (const c of w.crossings) {
      if (c.rider === IGNORED || !this.local.byId(c.rider)) continue;
      if (!by.has(c.rider)) by.set(c.rider, []);
      by.get(c.rider).push(c);
    }
    const ids = [...by.keys()];
    const fv = done.flatMap((w) => w.crossings)[0]?.fv || this.local.fv || 1;
    const res = this.book.nameRiders(ids.map((id) => ({ crossings: by.get(id) })), fv, this.sessionId ?? null);
    ids.forEach((id, k) => {
      let r = res[k];
      if (!r.id) {
        // Seen too little to keep: a rider of this session only, with an id the book never gives out.
        const tid = `r${this.book.nextId++}`;
        r = { ...r, id: tid, name: `Rider ${tid.slice(1)}`, thumb: by.get(id)[0].thumb || null, temp: true };
      }
      this.named.set(id, r);
    });
    for (const w of done) for (const c of w.crossings) {
      const n = this.named.get(c.rider);
      if (n) c.rider = n.id;
    }
  }

  /** Crossings still marked unsure, over the keys given (the laps kept). */
  unsure(keys) {
    let n = 0;
    for (const k of keys) {
      const l = this.leader(k);
      if (l && !l.sure) n++;
    }
    return n;
  }

  /**
   * What a session keeps: the riders (names, pictures) and per crossing key
   * the riders in crossing order (id, time, sure, picture, and the features
   * as Float32Arrays so a saved session can still be corrected and teach the
   * book later; see correctSaved). The payload leaves the features out.
   */
  summary(keys) {
    this.nameAll();
    const laps = {};
    const used = new Set();
    for (const k of keys) {
      const w = this.window(k);
      if (!w || !w.done) continue;
      const lead = this.leader(k);
      laps[k] = {
        leader: lead ? lead.rider : null,
        sure: lead ? !!lead.sure : true,
        order: [...w.crossings].sort((a, b) => a.t - b.t).map((c) => ({ id: c.rider, t: Math.round(c.t - w.T), sure: !!c.sure, thumb: c.thumb || null, f: features(c) })),
      };
      for (const c of w.crossings) if (c.rider !== IGNORED) used.add(c.rider);
    }
    // nameSure false: the name is a guess (the closest kept rider, but not by much); the review asks.
    const guess = new Set([...this.named.values()].filter((n) => !n.isNew && !n.sure).map((n) => n.id));
    const riders = this.book.riders.filter((r) => used.has(r.id)).map((r) => ({ id: r.id, name: r.name, thumb: r.thumb, ...(guess.has(r.id) ? { nameSure: false } : {}) }));
    for (const n of this.named.values()) if (n.temp && used.has(n.id)) riders.push({ id: n.id, name: n.name, thumb: n.thumb });
    return { v: 1, riders, laps };
  }
}

/** Rider id for "not a team rider" (a passer-by, a coach). */
export const IGNORED = 'x';

function features(c) {
  if (!c.col) return null;
  return { col: Float32Array.from(c.col), emb: c.emb ? Float32Array.from(c.emb) : null };
}

/**
 * Review of a session (session.riders, from RiderRun.summary): crossing i
 * (in crossing order) of `key` is rider id, a new
 * rider (null) or IGNORED. Fixes the order and the lap's leader in place, and
 * teaches the book when the crossing kept its features (sessions saved before
 * features were kept are still fixed, just not learnt from). Returns true when
 * something changed.
 */
export function correctSaved(riders, book, key, i, id) {
  const lap = riders?.laps?.[key];
  const o = lap?.order[i];
  if (!o) return false;
  if (o.f && o.id && o.id !== IGNORED && o.id !== id) book.unlearnCrossing?.(o.id, o.f);
  if (id === IGNORED) {
    o.id = IGNORED;
  } else {
    let r;
    if (id && !book.byId(id)) {
      // A rider only this session still knows (Forget riders since): fix the session only.
      r = riders.riders.find((x) => x.id === id) || { id, name: id, thumb: o.thumb || null };
    } else if (o.f) {
      r = book.correct({ col: Array.from(o.f.col), emb: o.f.emb ? Array.from(o.f.emb) : null, thumb: o.thumb }, id);
    } else if (id) {
      r = book.byId(id);
    } else {
      // New rider without features (saved before they were kept): an id the book never gives out again.
      r = { id: `r${book.nextId++}`, name: `Rider ${riders.riders.length + 1}`, thumb: o.thumb || null };
    }
    o.id = r.id;
    if (!riders.riders.some((x) => x.id === r.id)) riders.riders.push({ id: r.id, name: r.name, thumb: r.thumb || o.thumb || null });
  }
  o.sure = true;
  relead(lap, book.tuning);
  dropUnused(riders);
  return true;
}

/**
 * A lap's leader from its crossings: the one the review picked (lap.leadAt,
 * -1 = "don't know who led"), else the first team rider across.
 */
function relead(lap, tuning = RIDER_TUNING) {
  if (lap.leadAt === -1) { lap.leader = null; lap.sure = true; return; }
  const at = lap.leadAt != null ? lap.order[lap.leadAt] : null;
  if (at && at.id !== IGNORED) { lap.leader = at.id; lap.sure = true; return; }
  delete lap.leadAt;
  const lead = lapLeader(lap.order.filter((q) => q.id !== IGNORED), 0, tuning);
  lap.leader = lead ? lead.id : null;
  lap.sure = lead ? !!lead.sure : true;
}

/** Riders nobody is left on drop out of the session's list. */
function dropUnused(riders) {
  const used = new Set();
  for (const l of Object.values(riders.laps)) for (const q of l.order) used.add(q.id);
  riders.riders = riders.riders.filter((x) => used.has(x.id));
}

/** Index (in crossing order) of the crossing that led lap `key`, or -1 (none, or "don't know"). */
export function leaderIndex(riders, key) {
  const lap = riders?.laps?.[key];
  if (!lap || !lap.leader) return -1;
  if (lap.leadAt != null && lap.leadAt >= 0 && lap.order[lap.leadAt]?.id === lap.leader) return lap.leadAt;
  return lap.order.findIndex((q) => q.id === lap.leader);
}

/**
 * Review of one lap: crossing i led it (any team rider who crossed in it,
 * when the first across was someone else's wheel), or nobody we can name
 * (i null: "don't know who led", the lap goes without a leader). Returns
 * true when something changed.
 */
export function setLeaderSaved(riders, key, i) {
  const lap = riders?.laps?.[key];
  if (!lap) return false;
  if (i == null) {
    if (lap.leadAt === -1) return false;
    lap.leadAt = -1;
  } else {
    const o = lap.order[i];
    if (!o || o.id === IGNORED) return false;
    if (lap.leadAt === i && lap.sure) return false;
    lap.leadAt = i;
    o.sure = true;
  }
  relead(lap);
  return true;
}

/**
 * Review: several crossings ({ key, i }) are one rider: toId (kept or of
 * this session), someone new (null, one new rider for all of them) or
 * IGNORED. Splits a rider the app joined from two people. Returns the id
 * they now have (null when nothing changed).
 */
export function moveSaved(riders, book, picks, toId) {
  let id = toId, done = false;
  for (const p of picks || []) {
    if (!correctSaved(riders, book, p.key, p.i, id)) continue;
    done = true;
    if (id == null) id = riders.laps[p.key].order[p.i].id;
  }
  return done ? id : null;
}

/**
 * Review: a session rider is not a team rider at all (a coach, a passer-by,
 * half a rider): every crossing of theirs in this session is set aside, the
 * laps they led go to the next rider across, and the book forgets what this
 * session (tag `from`) taught them. Returns true when something changed.
 */
export function ignoreRiderSaved(riders, book, id, from = null) {
  if (!riders?.laps || !id || id === IGNORED) return false;
  let n = 0;
  for (const lap of Object.values(riders.laps)) {
    let hit = false;
    for (const o of lap.order) if (o.id === id) { o.id = IGNORED; o.sure = true; hit = true; n++; }
    if (hit) relead(lap, book?.tuning);
  }
  if (!n) return false;
  if (book && from) book.unlearn(id, from);
  dropUnused(riders);
  return true;
}

/** A new name for a rider, in the session and the book. */
export function renameSaved(riders, book, id, name) {
  const clean = String(name || '').trim().slice(0, 30);
  if (!clean) return false;
  book.rename(id, clean);
  const r = riders?.riders.find((x) => x.id === id);
  if (r) r.name = clean;
  return !!r;
}

/**
 * Review of a session's rider as a whole: everything the session put on
 * rider `fromId` is really rider `toId` (a kept rider, or null: someone new).
 * The book forgets what this session (tag `from`, the session's id) taught
 * fromId and learns the crossings as toId instead. Returns the new id.
 */
export function reassignSaved(riders, book, fromId, toId, from = null) {
  if (!riders?.laps || !fromId || fromId === toId) return null;
  const all = [];
  for (const lap of Object.values(riders.laps)) for (const o of lap.order) if (o.id === fromId) all.push(o);
  if (!all.length) return null;
  book.unlearn(fromId, from);
  const feats = all.filter((o) => o.f).map((o) => ({ col: Array.from(o.f.col), emb: o.f.emb ? Array.from(o.f.emb) : null, thumb: o.thumb }));
  const t = book.tuning, n = Math.min(feats.length, t.maxSamples), take = [];
  for (let k = 0; k < n; k++) take.push(feats[Math.floor((k + 0.5) * feats.length / n)]);
  let r = toId ? book.byId(toId) || riders.riders.find((x) => x.id === toId) || null : null;
  if (!r && take.length) {
    r = book.addRider(take[0]);
    r.looks[0].samples[0].from = from;
    for (const c of take.slice(1)) book.learn(r, c, true, r.looks[0], from);
  } else if (!r) {
    r = { id: `r${book.nextId++}`, name: `Rider ${riders.riders.length + 1}`, thumb: all[0].thumb || null };
  } else if (book.byId(r.id) && take.length && book.centre) {
    // These crossings are one look of r: the closest kept one when alike, else a new one.
    const near = book.nearestLook(r, take[0]);
    const look = near && near.sim >= (t.sameLook ?? 0.8) ? near.look : book.addLook(r);
    for (const c of take) book.learn(r, c, true, look, from);
  }
  for (const o of all) { o.id = r.id; o.sure = true; }
  for (const lap of Object.values(riders.laps)) if (lap.leader === fromId) lap.leader = r.id;
  riders.riders = riders.riders.filter((x) => x.id !== fromId);
  const had = riders.riders.find((x) => x.id === r.id);
  if (had) delete had.nameSure;
  else riders.riders.push({ id: r.id, name: r.name, thumb: r.thumb || all[0].thumb || null });
  return r.id;
}

/** The review says a guessed name is right. */
export function confirmSaved(riders, id) {
  const r = riders?.riders.find((x) => x.id === id);
  if (!r || r.nameSure !== false) return false;
  delete r.nameSure;
  return true;
}

/** Laps (keys given) whose leader is still a guess. */
export function unsureLeaders(riders, keys) {
  if (!riders?.laps) return 0;
  return keys.filter((k) => riders.laps[k]?.leader && !riders.laps[k].sure).length;
}

/** The book as plain data (rounded), to keep between sessions. */
export function bookToJSON(book) {
  return {
    v: 1, nextId: book.nextId, fv: book.fv, ...(book.aliases && Object.keys(book.aliases).length ? { aliases: book.aliases } : {}),
    centre: book.centre && { col: book.centre.col.map(r3), emb: book.centre.emb ? book.centre.emb.map(r3) : null, n: book.centre.n },
    riders: book.riders.map((r) => ({
      id: r.id, name: r.name, thumb: r.thumb,
      looks: r.looks.map((l) => ({ ...(l.name ? { name: l.name } : {}), ...(l.thumb ? { thumb: l.thumb } : {}), samples: l.samples.map((s) => ({ col: Array.from(s.col, r3), emb: s.emb ? Array.from(s.emb, r3) : null, sure: !!s.sure, ...(s.from ? { from: s.from } : {}) })) })),
    })),
  };
}

export function bookFromJSON(o, tuning = RIDER_TUNING) {
  const b = new RiderBook(tuning);
  if (!o || o.v !== 1 || !Array.isArray(o.riders)) return b;
  b.nextId = Number(o.nextId) || o.riders.length + 1;
  b.fv = Number(o.fv) || 1;
  if (o.aliases && typeof o.aliases === 'object') b.aliases = { ...o.aliases };
  b.centre = o.centre && Array.isArray(o.centre.col) ? { col: o.centre.col, emb: o.centre.emb || null, n: Number(o.centre.n) || 20 } : null;
  const sample = (s) => ({ col: s.col, emb: s.emb || null, sure: !!s.sure, ...(s.from ? { from: String(s.from) } : {}) });
  // Books kept before looks (one list of samples per rider) become one look each.
  const looksOf = (r) => (Array.isArray(r.looks) ? r.looks : [{ samples: r.samples }])
    .filter((l) => Array.isArray(l?.samples) && l.samples.length)
    .map((l) => ({ samples: l.samples.map(sample), centroid: null, ...(typeof l.name === 'string' && l.name ? { name: l.name } : {}), ...(typeof l.thumb === 'string' ? { thumb: l.thumb } : {}) }));
  // ...and riders such a book learnt from one crossing, never named, go (passers-by, half-seen riders).
  const stray = (r) => !Array.isArray(r.looks) && (r.samples?.length || 0) < 2 && /^Rider \d+$/.test(String(r.name || ''));
  b.riders = o.riders.filter((r) => r && r.id && !stray(r)).map((r) => ({
    id: String(r.id), name: String(r.name || r.id), thumb: typeof r.thumb === 'string' ? r.thumb : null, looks: looksOf(r),
  })).filter((r) => r.looks.length);
  return b;
}

/**
 * Brings a saved session's rider names in line with the kept book: renames
 * show, and a rider merged into another becomes that one. Riders the book
 * forgot keep the name they had. Returns true when something changed.
 */
export function syncSaved(riders, book) {
  if (!riders?.riders || !book) return false;
  let changed = false;
  const al = book.aliases || {};
  const to = (id) => { let n = 0; while (al[id] && n++ < 20) id = al[id]; return id; };
  const mapId = (o, k) => { if (o[k] && o[k] !== IGNORED) { const t = to(o[k]); if (t !== o[k]) { o[k] = t; changed = true; } } };
  for (const l of Object.values(riders.laps || {})) {
    mapId(l, 'leader');
    for (const q of l.order || []) mapId(q, 'id');
  }
  const seen = new Set();
  const out = [];
  for (const r of riders.riders) {
    const t = to(r.id);
    if (t !== r.id) { changed = true; r.id = t; }
    const b = book.byId(t);
    if (b && b.name !== r.name) { r.name = b.name; changed = true; }
    if (seen.has(r.id)) { changed = true; continue; }
    seen.add(r.id); out.push(r);
  }
  if (out.length !== riders.riders.length) riders.riders = out;
  return changed;
}

/**
 * Pictures of each look of rider id, from saved sessions: a look's sample
 * is found again among the crossings a session kept (same colours), with
 * its picture and the session's time. Returns per look (same order as
 * r.looks) { pics: [{ thumb, at, sample }], days: [times], missing } where
 * missing counts samples with no picture found (sessions deleted, or saved
 * before crossings kept their features).
 */
export function lookPictures(book, id, sessions) {
  const r = book.byId(id);
  if (!r) return [];
  const al = book.aliases || {};
  const to = (x) => { let n = 0; while (al[x] && n++ < 20) x = al[x]; return x; };
  const found = r.looks.map((l) => l.samples.map(() => null));
  const when = new Map(); // session id -> time
  for (const s of sessions || []) {
    const t = s.startedAt ?? s.createdAt ?? 0;
    when.set(s.id, t);
    for (const lap of Object.values(s.riders?.laps || {})) for (const o of lap.order || []) {
      if (!o.f?.col || !o.thumb || o.id === IGNORED || to(o.id) !== id) continue;
      const c = o.f.col;
      r.looks.forEach((l, li) => l.samples.forEach((smp, si) => {
        if (found[li][si] || smp.col.length !== c.length) return;
        for (let k = 0; k < c.length; k++) if (Math.abs(smp.col[k] - c[k]) >= 0.0012) return;
        found[li][si] = { thumb: o.thumb, at: t, sample: si };
      }));
    }
  }
  return r.looks.map((l, li) => {
    const pics = found[li].filter(Boolean);
    const days = new Set();
    for (const smp of l.samples) if (smp.from && when.has(smp.from)) days.add(new Date(when.get(smp.from)).toDateString());
    for (const p of pics) days.add(new Date(p.at).toDateString());
    return { pics, days: [...days].map((d) => Date.parse(d)).sort((a, b) => a - b), missing: l.samples.length - pics.length };
  });
}

/** Rider fields for the Pacemaker payload (see sessionPayload). */
export function ridersPayload(riders, keys) {
  if (!riders || !riders.laps) return null;
  const name = new Map(riders.riders.map((r) => [r.id, r.name]));
  const led = new Map();
  const laps = {};
  for (const k of keys) {
    const l = riders.laps[k];
    if (!l) continue;
    const order = l.order.filter((o) => o.id !== IGNORED).map((o) => o.id);
    laps[k] = { leader: l.leader, sure: !!l.sure, order };
    if (k > 0 && l.leader) led.set(l.leader, (led.get(l.leader) || 0) + 1);
  }
  return {
    riders: riders.riders.map((r) => ({ id: r.id, name: name.get(r.id), led: led.get(r.id) || 0 })),
    laps,
  };
}

/**
 * "Same person as…": the kept riders most like rider `id`, most alike first,
 * as [{ id, sim }] (sim 0..1, at least `min`). The rider is judged by their
 * crossings in `riders` (a saved session) when it kept their features, else
 * by their looks in the book. Each crossing scores a kept rider by their
 * closest look; a rider's score is the mean over the crossings.
 */
export function likelyRiders(book, id, riders = null, { min = 0.5, max = 3 } = {}) {
  if (!book?.centre || !id) return [];
  const arr = (v) => (Array.isArray(v) || ArrayBuffer.isView(v) ? Array.from(v) : Object.values(v));
  const len = book.centre.col.length;
  let cs = [];
  for (const lap of Object.values(riders?.laps || {})) for (const o of lap.order || []) {
    const col = o.id === id && o.f?.col ? arr(o.f.col) : null;
    if (col?.length === len) cs.push({ col, emb: o.f.emb ? arr(o.f.emb) : null });
  }
  if (!cs.length) cs = (book.byId(id)?.looks || []).flatMap((l) => l.samples);
  if (!cs.length) return [];
  const n = Math.min(cs.length, 12);
  const take = Array.from({ length: n }, (_, k) => cs[Math.floor((k + 0.5) * cs.length / n)]);
  const sums = new Array(book.riders.length).fill(0);
  for (const c of take) book.scores(c).forEach((s, i) => { sums[i] += s; });
  return book.riders.map((r, i) => ({ id: r.id, sim: sums[i] / take.length }))
    .filter((x) => x.id !== id && x.sim >= min)
    .sort((a, b) => b.sim - a.sim)
    .slice(0, max);
}
