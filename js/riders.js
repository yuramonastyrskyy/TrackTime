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

import { wheelsOf, wheelsDiffer, wheelSplit } from './wheels.js';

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
  dropUnseen: 5,       // a kit or bike nobody confirmed goes after this many sessions without it
  newLook: 0.5,        // a correction less like the rider's looks than this starts a new look
  nameMin: 0.5,        // after a session: a session rider takes a kept rider's name when their closest look is at least this alike...
  nameSure: 0.7,       // ...sure when at least this alike...
  nameMargin: 0.1,     // ...and this far ahead of the next kept rider
  sameLook: 0.8,       // two looks this alike are shown as one seen twice
  sameKit: 0.7,        // kits (upper body + legs + re-ID) at least this alike are one kit; less alike: a new one
  sameBike: 0.55,      // the same for bikes: a thin frame varies more with the light than a jersey does
  bikeAlone: 0.9,      // a kept rider's bike under a new kit names them when it is this alike...
  bikeAloneMargin: 0.15, // ...and this far ahead of every other rider's bike (black bikes are all alike)
  kitAlone: 0.8,       // the same for a kit of theirs on a new bike
  kitAloneMargin: 0.25,
  sameClub: 0.8,       // a kit or bike this like a club one is the club one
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
/** The mean of some crossings, as one crossing. */
const meanCrossing = (cs) => {
  const embs = cs.map((c) => c.emb).filter(Boolean);
  return { col: meanOf(cs.map((c) => c.col)), emb: embs.length ? meanOf(embs) : null, wheels: wheelsOf(cs) };
};
/** What a likeness loses when the bikes certainly have other wheels (js/wheels.js): all of it. Only a mean of several crossings can tell. */
const otherWheels = (mean, wheels) => (wheelsDiffer(mean.wheels, wheels) ? 1 : 0);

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
 * Riders and how they look. A look is one kit on one bike, and keeps a few
 * samples (colour and re-ID vectors). A crossing is compared with the mean of
 * each look's samples, and a rider scores as their closest look.
 *
 * The kits and bikes themselves are in `gear`: a look points at one of each
 * (look.kit, look.bike), so a rider's kits are the kits of their looks, and
 * a known bike under a new jersey is still that bike. Gear is one rider's
 * own unless it is club gear (club: true), which several riders use and which
 * says nothing about who they are. ok: false is gear the app found and nobody
 * confirmed yet. Samples stay on the looks: a kit is the upper body, legs and
 * re-ID vector of the samples of every look with it, a bike the bike part.
 *
 *  Features are centred on the running mean of the crossings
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
    this.gear = {};     // id -> { id, type: 'kit' | 'bike', ok, club?, name?, last } (last: this.days when last seen)
    this.nextGear = 1;
    this.apart = new Set(); // 'k1|k4': two riders' kits (bikes) the owner says are not the same one
    this.days = 0;      // sessions named so far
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
    if (this.fv !== null || this.riders.length) { this.riders = []; this.gear = {}; this.centre = null; }
    this.fv = fv;
  }

  addRider(c, name = null, kit = null, bike = null) {
    const id = `${this.prefix}${this.nextId++}`;
    const r = { id, name: name || `Rider ${this.riders.length + 1}`, looks: [], thumb: c.thumb || null };
    this.riders.push(r);
    this.learn(r, c, true, this.addLook(r, kit, bike));
    return r;
  }

  /** A new look for rider r, on the kit and bike given (ids; a new one each when not); returns it. */
  addLook(r, kit = null, bike = null) {
    const look = { samples: [], centroid: null, kit: kit || this.addGear('kit'), bike: bike || this.addGear('bike') };
    r.looks.push(look);
    return look;
  }

  // ---------- kits and bikes ----------

  /** A new kit or bike; returns its id. */
  addGear(type, ok = true) {
    const id = `${type[0]}${this.nextGear++}`;
    this.gear[id] = { id, type, ok, last: this.days };
    return id;
  }

  /** One half of a crossing as a comparable vector: 'kit' (upper body, legs, re-ID) or 'bike'. */
  partVec(c, type) {
    const t = this.tuning, rw = t.regionWeights || [1, 1, 1], n = c.col.length / 3;
    const a = this.centreShare(), cc = this.centre.col, ce = this.centre.emb;
    const col = Array.from(c.col, (v, i) => v - a * cc[i]);
    if (type === 'bike') return norm(col.slice(2 * n));
    const kit = norm(col.slice(0, 2 * n).map((v, i) => v * rw[i < n ? 0 : 1])).map((v) => v * t.colourWeight);
    const emb = c.emb ? norm(Array.from(c.emb, (v, i) => (ce ? v - a * ce[i] : v))).map((v) => v * t.reidWeight) : [];
    return norm(kit.concat(emb));
  }

  /** Per gear id: { mean, vec }, the mean crossing of its samples and its comparable vector. */
  gearMeans() {
    const by = {};
    for (const r of this.riders) for (const l of r.looks) for (const id of [l.kit, l.bike]) if (this.gear[id]) (by[id] ||= []).push(...l.samples);
    const out = {};
    for (const id in by) if (by[id].length) { const mean = meanCrossing(by[id]); if (this.gear[id].anyWheels) mean.wheels = { v: null, n: 0 }; out[id] = { mean, vec: this.partVec(mean, this.gear[id].type) }; }
    return out;
  }

  /** Ids of rider r's kits or bikes, in the order of their looks. */
  gearOf(r, type) { return [...new Set(r.looks.map((l) => l[type]).filter((id) => this.gear[id]))]; }

  /** The gear among `ids` most like crossing c: { id, sim } (id null when none). */
  closestGear(c, type, ids, means = this.gearMeans()) {
    const v = this.partVec(c, type);
    let best = { id: null, sim: -1 };
    for (const id of ids) {
      if (!means[id] || means[id].vec.length !== v.length) continue;
      const sim = dot(v, means[id].vec) - (type === 'bike' ? otherWheels(c, means[id].mean.wheels) : 0);
      if (sim > best.sim) best = { id, sim };
    }
    return best;
  }

  clubGear(type) { return Object.values(this.gear).filter((g) => g.club && g.type === type).map((g) => g.id); }

  /**
   * The look of rider r that crossing c (one, or the mean of several) belongs
   * to: on the kit and bike of theirs it is like, else a club one, else a new
   * one (`ok`: confirmed or not). A new look when they had not used the two
   * together. `not` is a look it is known not to be: then at least the kit is new.
   */
  fitLook(r, c, ok = true, not = null) {
    const t = this.tuning, means = this.centre ? this.gearMeans() : null;
    const pick = (type, same) => {
      if (!means) return null;
      const own = this.closestGear(c, type, this.gearOf(r, type), means);
      if (own.sim >= same) return own.id;
      const club = this.closestGear(c, type, this.clubGear(type), means);
      return club.sim >= (t.sameClub ?? 0.8) ? club.id : null;
    };
    let kit = pick('kit', t.sameKit ?? 0.7);
    const bike = pick('bike', t.sameBike ?? 0.55);
    if (not && kit === not.kit && bike === not.bike) kit = null;
    const had = kit && bike ? r.looks.find((l) => l.kit === kit && l.bike === bike) : null;
    return had || this.addLook(r, kit || this.addGear('kit', ok), bike || this.addGear('bike', ok));
  }

  /** Club gear: several riders use it. Taken back, each of them gets their own copy (tidyGear). */
  setClub(id, on) {
    const g = this.gear[id];
    if (!g || !!g.club === !!on) return false;
    if (on) { g.club = true; g.ok = true; } else delete g.club;
    this.tidyGear();
    return true;
  }

  /** The owner says this kit or bike is right. */
  confirmGear(id) {
    const g = this.gear[id];
    if (!g || g.ok) return false;
    g.ok = true;
    return true;
  }

  /**
   * Keeps gear and looks in step after a change: looks with no kit or bike
   * (books kept before gear) get theirs, gear no look uses goes (club gear
   * stays), and gear that ended up with two riders (a look was moved) is
   * copied unless it is the club's.
   */
  tidyGear() {
    const owner = {};
    for (const r of this.riders) {
      const mine = {};
      for (const l of r.looks) {
        if (!this.gear[l.kit] || !this.gear[l.bike]) this.gearFor(r, l);
        for (const type of ['kit', 'bike']) {
          const g = this.gear[l[type]];
          if (g.club) continue;
          if (mine[g.id]) l[type] = mine[g.id];
          else if (owner[g.id] && owner[g.id] !== r.id) {
            const id = this.addGear(type, g.ok);
            Object.assign(this.gear[id], { ...g, id });
            mine[g.id] = id;
            l[type] = id;
            owner[id] = r.id;
          } else owner[g.id] = r.id;
        }
      }
    }
    const used = new Set(this.riders.flatMap((r) => r.looks.flatMap((l) => [l.kit, l.bike])));
    for (const id of Object.keys(this.gear)) if (!used.has(id) && !this.gear[id].club) delete this.gear[id];
  }

  /** A kit and a bike for look l of rider r: theirs from another look when alike, else new ones. */
  gearFor(r, l) {
    const means = this.centre ? this.gearMeans() : {};
    const mean = this.centre && l.samples.length ? meanCrossing(l.samples) : null;
    for (const [type, same] of [['kit', this.tuning.sameKit ?? 0.7], ['bike', this.tuning.sameBike ?? 0.55]]) {
      if (this.gear[l[type]]) continue;
      const near = mean ? this.closestGear(mean, type, this.gearOf(r, type), means) : { sim: -1 };
      l[type] = near.sim >= same ? near.id : this.addGear(type);
    }
  }

  /** Kits and bikes nobody confirmed go when not seen for a while, with their looks (a rider keeps at least one). */
  dropUnseen() {
    const old = (id) => { const g = this.gear[id]; return g && !g.ok && this.days - g.last >= (this.tuning.dropUnseen ?? 5); };
    for (const r of this.riders) {
      const keep = r.looks.filter((l) => !old(l.kit) && !old(l.bike));
      if (keep.length) r.looks = keep;
    }
    this.tidyGear();
  }

  /** The look of r closest to crossing c ({ look, sim }), or null when r has none. */
  nearestLook(r, c) {
    if (!r.looks.length) return null;
    const v = this.vec(c);
    let best = null;
    for (const look of r.looks) {
      const sim = this.lookSim(v, c, look);
      if (!best || sim > best.sim) best = { look, sim };
    }
    return best;
  }

  /** Adds crossing c to a look of r (the closest unless given), keeping at most maxSamples; `from` tags the session it came from. */
  learn(r, c, sure, look = null, from = null) {
    look ||= this.nearestLook(r, c)?.look || this.addLook(r);
    look.samples.push({ col: c.col, emb: c.emb, sure, ...(c.wheel !== undefined ? { wheel: c.wheel } : {}), ...(from ? { from } : {}) });
    if (look.samples.length > this.tuning.maxSamples) {
      const drop = look.samples.findIndex((s) => !s.sure);
      look.samples.splice(drop >= 0 ? drop : 0, 1);
    }
    if (!r.thumb && c.thumb) r.thumb = c.thumb;
    if (!look.thumb && c.thumb) look.thumb = c.thumb; // one picture per look, for the rider's profile
    look.centroid = null;
  }

  lookCentroid(look) {
    if (!look.centroid) {
      look.centroid = norm(meanOf(look.samples.map((s) => this.vec(s))));
      look.wheels = this.gear[look.bike]?.anyWheels ? { v: null, n: 0 } : wheelsOf(look.samples);
    }
    return look.centroid;
  }

  /** Likeness of crossing c (vector v) to a look: colours and re-ID, less when the wheels differ. */
  lookSim(v, c, look) { return dot(v, this.lookCentroid(look)) - otherWheels(c, look.wheels); }

  /** Similarity of a crossing to every rider (same order as this.riders): their closest look. */
  scores(c) {
    const v = this.vec(c);
    return this.riders.map((r) => {
      let best = -1;
      for (const look of r.looks) best = Math.max(best, this.lookSim(v, c, look));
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
    this.learn(r, crossing, true, near && near.sim < (this.tuning.newLook ?? 0.5) ? this.fitLook(r, crossing, true, near.look) : null);
    return r;
  }

  /**
   * After a session: names its riders from these profiles. `group` is one
   * entry per rider of the session ({ crossings: [{ col, emb, thumb }] },
   * crossings in time order). One profile per group at most (Hungarian), and
   * only when it fits (fit): kit and bike both like theirs, or one of the two
   * so much like theirs and nobody else's that the other must be new.
   *
   * A named group adds its look to the profile; a kit or bike not theirs
   * before comes in unconfirmed. An unnamed group with at least
   * minNewCrossings crossings becomes a new profile, a smaller one stays
   * nameless (id null: the session keeps it as a rider of its own), and so
   * does club kit on a club bike, which could be anyone.
   *
   * Returns per group { id, name, sim, margin, sure, isNew, newLook, ask }.
   * `ask` is what the review should check, or null: { kind: 'kit' | 'bike',
   * gear } a new kit or bike, { kind: 'name' } the name is a guess,
   * { kind: 'who', kit, bike, maybe } club gear only (maybe: ids of the riders
   * who used that bike, most often first).
   */
  nameRiders(groups, fv = 1, from = null) {
    const t = this.tuning;
    this.useFeatures(fv);
    if (!groups.length) return [];
    this.days++;
    this.updateCentre(groups.flatMap((g) => g.crossings));
    this.tidyGear();
    const R = this.riders.length, gearMeans = this.gearMeans();
    const means = groups.map((g) => meanCrossing(g.crossings));
    const fits = means.map((m, i) => this.fitAll(m, norm(meanOf(groups[i].crossings.map((c) => this.vec(c)))), gearMeans));
    const nameMin = t.nameMin ?? 0.5;
    const cost = fits.map((row, i) => {
      const r = row.map((f) => (f.ok ? -f.score : 1e6));
      for (let k = 0; k < groups.length; k++) r.push(k === i ? -nameMin : 1e6);
      return r;
    });
    const pick = R ? assign(cost) : groups.map((_, i) => i);
    const out = groups.map((g, i) => {
      const j = pick[i], row = fits[i];
      if (j < R) {
        const f = row[j], others = row.filter((_, k) => k !== j).map((x) => x.sim);
        const margin = f.sim - (others.length ? Math.max(...others) : -1);
        return { r: this.riders[j], f, sim: f.sim, margin, sure: !f.alone && f.sim >= (t.nameSure ?? 0.7) && margin >= (t.nameMargin ?? 0.1), isNew: false };
      }
      return { r: null, sim: row.length ? Math.max(...row.map((f) => f.sim)) : -1, margin: 0, sure: true, isNew: true };
    });
    out.forEach((o, i) => {
      const cr = groups[i].crossings;
      // Samples for the look: spread over the session.
      const n = Math.min(cr.length, t.maxSamples), take = [];
      for (let k = 0; k < n; k++) take.push(cr[Math.floor((k + 0.5) * cr.length / n)]);
      if (o.isNew) {
        const near = { kit: this.closestGear(means[i], 'kit', this.clubGear('kit'), gearMeans), bike: this.closestGear(means[i], 'bike', this.clubGear('bike'), gearMeans) };
        const kit = near.kit.sim >= (t.sameClub ?? 0.8) ? near.kit.id : null, bike = near.bike.sim >= (t.sameClub ?? 0.8) ? near.bike.id : null;
        // In club kit on what may well be a club bike: better to ask than to keep someone new.
        if (kit && near.bike.sim >= (t.sameBike ?? 0.55)) {
          this.gear[kit].last = this.gear[near.bike.id].last = this.days;
          o.ask = { kind: 'who', kit, bike: near.bike.id, maybe: this.ridersOf(near.bike.id) };
          o.sure = false;
          return;
        }
        if (cr.length < (t.minNewCrossings ?? 3)) return;
        o.r = this.addRider(take[0], null, kit, bike);
        o.r.looks[0].samples[0].from = from;
        for (const c of take.slice(1)) this.learn(o.r, c, false, o.r.looks[0], from);
        return;
      }
      const had = o.r.looks.length;
      const look = this.fitLook(o.r, means[i], false);
      o.newLook = o.r.looks.length > had;
      // A look seen again takes a third of its samples from this session (the rest stay, so a wrong name can be taken back).
      const add = o.newLook ? take : take.filter((_, k) => k % 3 === 1).slice(0, Math.ceil(t.maxSamples / 3));
      for (const c of add) this.learn(o.r, c, false, look, from);
      // Keep the look just used last.
      o.r.looks = o.r.looks.filter((l) => l !== look).concat(look);
      const kit = this.gear[look.kit], bike = this.gear[look.bike];
      kit.last = bike.last = this.days;
      if (!kit.ok) o.ask = { kind: 'kit', gear: kit.id };
      else if (!bike.ok) o.ask = { kind: 'bike', gear: bike.id };
      else if (!o.sure) o.ask = { kind: 'name' };
      if (o.ask) o.sure = false;
    });
    this.dropUnseen();
    return out.map((o) => ({ id: o.r ? o.r.id : null, name: o.r ? o.r.name : null, sim: o.sim, margin: o.margin, sure: o.sure, isNew: o.isNew, newLook: !!o.newLook, ask: o.ask || null }));
  }

  /**
   * How a session's rider (mean crossing m, mean vector v) fits every kept
   * rider: { sim, ok, score, alone }. sim is the likeness to their closest
   * look, or to a kit and a bike of theirs not seen together before (club kit
   * on a club bike says nothing, so it is left out). ok when both halves fit,
   * or, alone: 'bike' | 'kit', when that half is theirs and nobody else's.
   */
  fitAll(m, v, means) {
    const t = this.tuning;
    const near = (type) => this.riders.map((r) => this.closestGear(m, type, this.gearOf(r, type), means));
    const kits = near('kit'), bikes = near('bike');
    const club = (type) => this.closestGear(m, type, this.clubGear(type), means).sim;
    const clubSim = { kit: club('kit'), bike: club('bike') };
    const isClub = (id) => !!this.gear[id]?.club;
    // One half says who it is: very much like this rider's own, and well ahead of everyone else's.
    const alone = (all, j, type, min, margin) => {
      const { id, sim } = all[j];
      return !!id && !isClub(id) && sim >= min && all.every((x, k) => k === j || sim - x.sim >= margin) && sim - clubSim[type] >= margin;
    };
    const n = m.col.length / 3 * 2;
    return this.riders.map((r, j) => {
      let sim = -1;
      const seen = new Set();
      for (const l of r.looks) {
        seen.add(`${l.kit}+${l.bike}`);
        if (!(isClub(l.kit) && isClub(l.bike))) sim = Math.max(sim, this.lookSim(v, m, l));
      }
      const { id: kit, sim: ks } = kits[j], { id: bike, sim: bs } = bikes[j];
      if (kit && bike && !seen.has(`${kit}+${bike}`) && !(isClub(kit) && isClub(bike))) {
        const a = means[kit].mean, b = means[bike].mean;
        sim = Math.max(sim, dot(v, this.vec({ col: a.col.slice(0, n).concat(b.col.slice(n)), emb: a.emb })) - otherWheels(m, b.wheels));
      }
      if (sim >= (t.nameMin ?? 0.5) && ks >= (t.sameKit ?? 0.7) && bs >= (t.sameBike ?? 0.55)) return { sim, ok: true, score: sim };
      const half = alone(bikes, j, 'bike', t.bikeAlone ?? 0.9, t.bikeAloneMargin ?? 0.15) ? 'bike'
        : alone(kits, j, 'kit', t.kitAlone ?? 0.8, t.kitAloneMargin ?? 0.25) ? 'kit' : null;
      // Just ahead of "someone new", behind anyone who fits whole.
      return half ? { sim, ok: true, score: (t.nameMin ?? 0.5) + 0.01, alone: half } : { sim, ok: false };
    });
  }

  /** Ids of the riders with a look on this kit or bike, most samples first. */
  ridersOf(gearId) {
    const n = (r) => r.looks.filter((l) => l.kit === gearId || l.bike === gearId).reduce((k, l) => k + l.samples.length, 0);
    return this.riders.map((r) => [r.id, n(r)]).filter((x) => x[1]).sort((a, b) => b[1] - a[1]).map((x) => x[0]);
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
   * Two riders that are one person: dropId's looks go to keepId and dropId
   * is gone. Kits and bikes the two had alike become one.
   */
  merge(keepId, dropId) {
    const keep = this.byId(keepId), drop = this.byId(dropId);
    if (!keep || !drop || keep === drop) return false;
    this.adoptLooks(keep, drop.looks);
    keep.thumb ||= drop.thumb;
    this.riders = this.riders.filter((x) => x !== drop);
    // Saved sessions still say dropId: syncSaved moves them to keepId.
    this.aliases = this.aliases || {};
    for (const k of Object.keys(this.aliases)) if (this.aliases[k] === dropId) this.aliases[k] = keepId;
    this.aliases[dropId] = keepId;
    return true;
  }

  /**
   * Kit (or bike) `id` of a rider is really their other one, `toId`: every
   * look on it goes to that one, and looks on the same two become one.
   */
  joinGear(riderId, id, toId) {
    const r = this.byId(riderId), g = this.gear[id], to = this.gear[toId];
    if (!r || !g || !to || g === to || g.type !== to.type) return false;
    if (g.type === 'bike' && this.wheelsOn([id, toId])) to.anyWheels = true; // the owner says one bike: it takes both kinds
    for (const l of r.looks) if (l[g.type] === id) { l[g.type] = toId; l.centroid = null; }
    to.last = Math.max(to.last, g.last);
    this.mergeSame(r);
    this.tidyGear();
    return true;
  }

  /** Samples ({ look, sample } of rider r) on bikes `ids` whose wheels are of the other kind than most of them, or null. */
  wheelsOn(ids, r = null) {
    const all = [];
    for (const x of r ? [r] : this.riders) x.looks.forEach((l, look) => { if (ids.includes(l.bike)) l.samples.forEach((s, sample) => all.push({ look, sample, wheel: s.wheel, from: s.from })); });
    return wheelSplit(all)?.map((i) => all[i]) || null;
  }

  /**
   * A bike of rider `id` that seems to be two, its pictures showing two kinds
   * of wheel (two riders taken for one, or one rider's two bikes): { bike,
   * picks: the smaller kind's samples, as movePictures takes them }, or null.
   */
  mixedWheels(id) {
    const r = this.byId(id);
    for (const bike of r ? this.gearOf(r, 'bike') : []) {
      const g = this.gear[bike];
      const picks = g.club || g.anyWheels ? null : this.wheelsOn([bike], r);
      if (picks) return { bike, picks };
    }
    return null;
  }

  /** The owner says a bike rides on different wheels: don't tell by them, don't ask again. */
  setAnyWheels(id) {
    const g = this.gear[id];
    if (!g || g.type !== 'bike' || g.anyWheels) return false;
    g.anyWheels = true;
    for (const r of this.riders) for (const l of r.looks) if (l.bike === id) l.centroid = null;
    return true;
  }

  /** A name for a kit or bike; empty takes it back (then its colours name it). */
  nameGear(id, name) {
    const g = this.gear[id], n = String(name || '').trim().slice(0, 30);
    if (!g || (g.name || '') === n) return false;
    if (n) g.name = n; else delete g.name;
    return true;
  }

  /** Indexes of rider id's looks on a kit or bike. */
  looksOn(id, gearId) { return (this.byId(id)?.looks || []).flatMap((l, i) => (l.kit === gearId || l.bike === gearId ? [i] : [])); }

  /** A kit or bike of a rider goes, with the looks on it; never their only one. */
  removeGear(riderId, gearId) {
    if (!this.forgetLooks(riderId, this.looksOn(riderId, gearId))) return false;
    this.tidyGear();
    return true;
  }

  /** Two riders use the same kit (or bike), the club's: both ride gear `id` from now on. */
  joinClub(id, otherId) {
    const g = this.gear[id], o = this.gear[otherId];
    if (!g || !o || g === o || g.type !== o.type) return false;
    g.club = true; g.ok = true;
    if (o.name) g.name ||= o.name;
    g.last = Math.max(g.last, o.last);
    for (const r of this.riders) {
      if (!r.looks.some((l) => l[g.type] === otherId)) continue;
      for (const l of r.looks) if (l[g.type] === otherId) l[g.type] = id;
      this.mergeSame(r);
    }
    delete this.gear[otherId];
    this.tidyGear();
    return true;
  }

  /** Not the same kit or bike after all: don't suggest the pair again. */
  keepApart(key) { if (this.apart.has(key)) return false; this.apart.add(key); return true; }

  /**
   * Club gear that belongs to rider `riderId` now. The others lose their
   * looks on it; one who has no other look keeps a copy of their own.
   */
  giveClub(id, riderId) {
    const g = this.gear[id], r = this.byId(riderId);
    if (!g?.club || !r || !this.looksOn(riderId, id).length) return false;
    for (const x of this.riders) if (x !== r) this.forgetLooks(x.id, this.looksOn(x.id, id));
    delete g.club;
    const order = this.riders;
    this.riders = [r, ...order.filter((x) => x !== r)]; // the owner first: tidyGear copies for the others
    this.tidyGear();
    this.riders = order;
    return true;
  }

  /** Looks of rider r on the same kit and bike become one. */
  mergeSame(r) {
    for (let a = 0; a < r.looks.length; a++) {
      const same = r.looks.map((l, i) => i).filter((i) => r.looks[i].kit === r.looks[a].kit && r.looks[i].bike === r.looks[a].bike);
      if (same.length > 1) this.mergeLooks(r.id, same);
    }
  }

  /**
   * Pictures of a rider ({ look, sample } picks) go elsewhere: `to` is
   * { gear } another kit or bike of theirs, { gear: null, type } a new one, or
   * { rider } someone else (null: new). Never every picture a rider has.
   * Returns the id of the rider they went to, or null.
   */
  movePictures(id, picks, to, thumb = null) {
    const r = this.byId(id);
    if (!r) return null;
    const by = new Map();
    for (const p of picks) { const l = r.looks[p.look]; if (l?.samples[p.sample]) by.set(l, (by.get(l) || new Set()).add(p.sample)); }
    const n = [...by.values()].reduce((t, x) => t + x.size, 0);
    if (!n || n >= r.looks.reduce((t, l) => t + l.samples.length, 0)) return null;
    let toId = id;
    if ('rider' in to) {
      if (to.rider === id) return null;
      toId = to.rider;
      for (const [l, idx] of by) {
        const li = r.looks.indexOf(l);
        if (idx.size === l.samples.length) toId = this.moveLooks(id, [li], toId)?.id ?? toId;
        else toId = this.moveSamples(id, li, [...idx], { rider: toId }, thumb)?.rider ?? toId;
      }
    } else {
      const type = to.gear ? this.gear[to.gear]?.type : to.type;
      if (type !== 'kit' && type !== 'bike') return null;
      const gear = to.gear || this.addGear(type);
      for (const [l, idx] of by) {
        if (l[type] === gear) continue;
        const moved = l.samples.filter((_, i) => idx.has(i));
        l.samples = l.samples.filter((_, i) => !idx.has(i));
        l.centroid = null;
        const look = this.addLook(r, type === 'kit' ? gear : l.kit, type === 'bike' ? gear : l.bike);
        look.samples = moved;
        if (thumb) look.thumb = thumb;
      }
      r.looks = r.looks.filter((l) => l.samples.length);
      this.mergeSame(r);
    }
    this.tidyGear();
    return toId;
  }

  /** Pictures that show nobody or the wrong thing go; a rider keeps at least one. */
  removePictures(id, picks) {
    const r = this.byId(id);
    const n = new Set(picks.map((p) => `${p.look}:${p.sample}`)).size;
    if (!r || !n || n >= r.looks.reduce((t, l) => t + l.samples.length, 0)) return false;
    r.looks.forEach((l, li) => {
      const drop = new Set(picks.filter((p) => p.look === li).map((p) => p.sample));
      if (drop.size) { l.samples = l.samples.filter((_, i) => !drop.has(i)); l.centroid = null; }
    });
    r.looks = r.looks.filter((l) => l.samples.length);
    this.tidyGear();
    return true;
  }

  /** A picture of a kit or bike (the whole rider on it), from rider id's looks first; null when none was kept. */
  gearThumb(gearId, riderId = null) {
    const looks = [...(this.byId(riderId)?.looks || []), ...this.riders.flatMap((r) => r.looks)];
    return looks.find((l) => (l.kit === gearId || l.bike === gearId) && l.thumb)?.thumb || null;
  }

  /** Looks that come to rider r from another: on r's own kit or bike where it is the same one. */
  adoptLooks(r, looks) {
    this.tidyGear();
    const means = this.centre ? this.gearMeans() : {};
    const own = { kit: this.gearOf(r, 'kit'), bike: this.gearOf(r, 'bike') };
    for (const l of looks) {
      for (const [type, same] of [['kit', this.tuning.sameKit ?? 0.7], ['bike', this.tuning.sameBike ?? 0.55]]) {
        const m = means[l[type]];
        if (!m || this.gear[l[type]].club) continue;
        const near = this.closestGear(m.mean, type, own[type].filter((id) => !this.gear[id].club), means);
        if (near.sim >= same) l[type] = near.id;
      }
    }
    r.looks = r.looks.concat(looks);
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
    this.adoptLooks(to, looks);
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
    if (!target) target = this.fitLook(dest, meanCrossing(moved), true, dest === r ? look : null);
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
      const w = this.windows.find((x) => !x.done && !x.picked && f.t >= x.T - WINDOW_BEFORE_MS && f.t <= x.T + WINDOW_AFTER_MS);
      if (w) w.frames.push(f);
    }
  }

  /**
   * The crossings of windows that ended before time `now` (ms), picked but not
   * matched yet: their `wheel` can be filled in (js/wheels.js wheelFill of the
   * thumb, null = not seen) before finishUpTo matches them.
   */
  pickUpTo(now) {
    for (const w of this.windows) {
      if (w.done || w.picked || w.T + WINDOW_AFTER_MS > now) continue;
      w.picked = pickCrossings(w.frames, this.line, this.book.tuning);
      w.frames = [];
    }
    return this.windows.flatMap((w) => (w.done ? [] : w.picked || []));
  }

  /** Windows that ended before time `now` (ms) can be finished; returns the finished keys. */
  finishUpTo(now) {
    const keys = [];
    this.pickUpTo(now);
    for (const w of [...this.windows].sort((a, b) => a.T - b.T)) {
      if (w.done || w.T + WINDOW_AFTER_MS > now) continue;
      const cr = w.picked;
      const res = this.local.addLap(cr);
      w.crossings = cr.map((c, i) => ({ ...c, rider: res[i].rider, sure: res[i].sure, sim: r3(res[i].sim) }));
      w.picked = null;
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
    this.splitWheels(by);
    const ids = [...by.keys()];
    const fv = done.flatMap((w) => w.crossings)[0]?.fv || this.local.fv || 1;
    const res = this.book.nameRiders(ids.map((id) => ({ crossings: by.get(id) })), fv, this.sessionId ?? null);
    ids.forEach((id, k) => {
      let r = res[k];
      if (!r.id) {
        // Seen too little to keep, or in club gear only: a rider of this session only, with an id the book never gives out.
        const tid = `r${this.book.nextId++}`;
        const on = r.ask?.kind === 'who' && this.book.gear[r.ask.bike];
        r = { ...r, id: tid, name: on ? `Unknown on ${on.name || 'a club bike'}` : `Rider ${tid.slice(1)}`, thumb: by.get(id)[0].thumb || null, temp: true };
      }
      this.named.set(id, r);
    });
    for (const w of done) for (const c of w.crossings) {
      const n = this.named.get(c.rider);
      if (n) c.rider = n.id;
    }
  }

  /**
   * Session riders (`by`: id -> crossings) that are two people in like kit on
   * like bikes with different wheels come apart: the smaller part goes to the
   * session rider it is, when there is one, else it is a rider of its own.
   */
  splitWheels(by) {
    const lap = new Map(this.windows.flatMap((w) => w.crossings.map((c) => [c, w.key])));
    const parts = [];
    for (const [id, cs] of [...by]) {
      const idx = new Set(wheelSplit(cs) || []);
      if (!idx.size) continue;
      by.set(id, cs.filter((_, i) => !idx.has(i)));
      parts.push([`${id}+`, cs.filter((_, i) => idx.has(i))]);
    }
    for (const [id, cs] of parts) by.set(id, cs);
    for (const [id, cs] of parts) {
      const m = meanCrossing(cs), v = this.local.vec(m), laps = new Set(cs.map((c) => lap.get(c)));
      let to = null, best = this.book.tuning.sameLook ?? 0.8;
      for (const [oid, os] of by) {
        if (oid === id || os.some((c) => laps.has(lap.get(c)))) continue; // both in one lap: two people
        const o = meanCrossing(os), sim = dot(v, this.local.vec(o)) - otherWheels(m, o.wheels);
        if (sim >= best) { to = oid; best = sim; }
      }
      if (to) { by.set(to, by.get(to).concat(cs).sort((a, b) => a.t - b.t)); by.delete(id); }
    }
    if (parts.length) for (const [id, cs] of by) for (const c of cs) c.rider = id;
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
    // ask: what to check about them (RiderBook.nameRiders).
    const guess = new Map([...this.named.values()].filter((n) => !n.isNew && !n.sure).map((n) => [n.id, n.ask]));
    const riders = this.book.riders.filter((r) => used.has(r.id)).map((r) => ({ id: r.id, name: r.name, thumb: r.thumb, ...(guess.has(r.id) ? { nameSure: false, ask: guess.get(r.id) } : {}) }));
    for (const n of this.named.values()) if (n.temp && used.has(n.id)) riders.push({ id: n.id, name: n.name, thumb: n.thumb, ...(n.ask ? { ask: n.ask } : {}) });
    return { v: 1, riders, laps };
  }
}

/** Rider id for "not a team rider" (a passer-by, a coach). */
export const IGNORED = 'x';

function features(c) {
  if (!c.col) return null;
  return { col: Float32Array.from(c.col), emb: c.emb ? Float32Array.from(c.emb) : null, ...(c.wheel !== undefined ? { wheel: c.wheel } : {}) };
}
/** A saved crossing (order entry with its features) as one the book can learn. */
const crossingOf = (o) => ({ col: Array.from(o.f.col), emb: o.f.emb ? Array.from(o.f.emb) : null, thumb: o.thumb, ...(o.f.wheel !== undefined ? { wheel: o.f.wheel } : {}) });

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
      r = book.correct(crossingOf(o), id);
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
  const feats = all.filter((o) => o.f).map(crossingOf);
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
    // These crossings are one look of r: on a kit and bike of theirs when alike, else new ones.
    const look = book.fitLook(r, meanCrossing(take));
    for (const c of take) book.learn(r, c, true, look, from);
  }
  for (const o of all) { o.id = r.id; o.sure = true; }
  for (const lap of Object.values(riders.laps)) if (lap.leader === fromId) lap.leader = r.id;
  riders.riders = riders.riders.filter((x) => x.id !== fromId);
  const had = riders.riders.find((x) => x.id === r.id);
  if (had) { delete had.nameSure; delete had.ask; }
  else riders.riders.push({ id: r.id, name: r.name, thumb: r.thumb || all[0].thumb || null });
  return r.id;
}

/** The review says a guessed name is right, and with it the new kit or bike the rider came in (book). */
export function confirmSaved(riders, id, book = null) {
  const r = riders?.riders.find((x) => x.id === id);
  if (!r || r.nameSure !== false) return false;
  delete r.nameSure;
  if (r.ask?.gear) book?.confirmGear(r.ask.gear);
  delete r.ask;
  return true;
}

/**
 * What the review asks about a session's riders: [{ id, ask }], ask as in
 * RiderBook.nameRiders. Questions the book has had answered since (the kit
 * was confirmed or removed, the rider forgotten) are left out, and so are
 * riders no longer kept from `maybe`.
 */
export function checksOf(riders, book) {
  const out = [];
  for (const r of riders?.riders || []) {
    const ask = r.ask || (r.nameSure === false ? { kind: 'name' } : null);
    if (!ask) continue;
    if (ask.kind === 'kit' || ask.kind === 'bike') {
      const g = book.gear[ask.gear];
      if (g && !g.ok && book.byId(r.id)) out.push({ id: r.id, ask });
    } else if (ask.kind === 'who') out.push({ id: r.id, ask: { ...ask, maybe: (ask.maybe || []).filter((id) => book.byId(id)) } });
    else out.push({ id: r.id, ask });
  }
  return out;
}

/** The review says the new kit (or bike) rider `id` came in is one they had already (toId). */
export function sameGearSaved(riders, book, id, toId) {
  const r = riders?.riders.find((x) => x.id === id);
  if (!r?.ask?.gear || !book.joinGear(id, r.ask.gear, toId)) return false;
  return confirmSaved(riders, id, book);
}

/** Laps (keys given) whose leader is still a guess. */
export function unsureLeaders(riders, keys) {
  if (!riders?.laps) return 0;
  return keys.filter((k) => riders.laps[k]?.leader && !riders.laps[k].sure).length;
}

// Samples are kept as text, about 0.4 of the size of JSON numbers: phones keep
// 5 MB for the whole app, and a rider's every kit stays until it is removed.
// Values are thousandths, two characters each; in the colours (mostly zeros)
// "~" and a character stands for a run of zeros.
const DIGITS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const packNum = (v) => { const n = Math.max(0, Math.min(4095, Math.round(v * 1000) + 2048)); return DIGITS[n >> 6] + DIGITS[n & 63]; };
function pack(a) {
  let out = '';
  for (let i = 0; i < a.length;) {
    let z = 0;
    while (z < 63 && i + z < a.length && Math.round(a[i + z] * 1000) === 0) z++;
    if (z > 1) { out += `~${DIGITS[z]}`; i += z; } else out += packNum(a[i++]);
  }
  return out;
}
function unpack(s) {
  if (typeof s !== 'string') return s || null; // plain numbers: a book kept before this
  const out = [];
  for (let i = 0; i < s.length; i += 2) {
    if (s[i] === '~') for (let z = DIGITS.indexOf(s[i + 1]); z > 0; z--) out.push(0);
    else out.push((DIGITS.indexOf(s[i]) * 64 + DIGITS.indexOf(s[i + 1]) - 2048) / 1000);
  }
  return out;
}

/** The book as plain data (rounded), to keep between sessions; at most maxSamples samples per look. */
export function bookToJSON(book, maxSamples = Infinity) {
  book.tidyGear();
  const few = (xs) => (xs.length <= maxSamples ? xs : Array.from({ length: maxSamples }, (_, k) => xs[Math.floor((k + 0.5) * xs.length / maxSamples)]));
  return {
    v: 1, wv: 2, nextId: book.nextId, fv: book.fv, ...(book.aliases && Object.keys(book.aliases).length ? { aliases: book.aliases } : {}),
    centre: book.centre && { col: Array.from(book.centre.col, r3), emb: book.centre.emb ? Array.from(book.centre.emb, r3) : null, n: book.centre.n },
    days: book.days, nextGear: book.nextGear, gear: Object.values(book.gear), ...(book.apart.size ? { apart: [...book.apart].filter((k) => k.split('|').every((id) => book.gear[id])) } : {}),
    riders: book.riders.map((r) => ({
      id: r.id, name: r.name, thumb: r.thumb,
      looks: r.looks.map((l) => ({ kit: l.kit, bike: l.bike, ...(l.name ? { name: l.name } : {}), ...(l.thumb ? { thumb: l.thumb } : {}), samples: few(l.samples).map((s) => ({ col: pack(s.col), emb: s.emb ? pack(s.emb) : null, sure: !!s.sure, ...(s.wheel !== undefined ? { wheel: s.wheel } : {}), ...(s.from ? { from: s.from } : {}) })) })),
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
  for (const g of Array.isArray(o.gear) ? o.gear : []) {
    if (!g?.id || (g.type !== 'kit' && g.type !== 'bike')) continue;
    b.gear[g.id] = { id: String(g.id), type: g.type, ok: g.ok !== false, last: Number(g.last) || 0, ...(g.club ? { club: true } : {}), ...(g.anyWheels ? { anyWheels: true } : {}), ...(typeof g.name === 'string' && g.name ? { name: g.name } : {}) };
  }
  b.nextGear = Math.max(Number(o.nextGear) || 1, ...Object.keys(b.gear).map((id) => Number(id.slice(1)) + 1 || 1));
  b.days = Number(o.days) || 0;
  if (Array.isArray(o.apart)) b.apart = new Set(o.apart.map(String));
  // wv 1 looked for moved pictures under the wrong rider and noted "no wheels": those are measured again.
  const sample = (s) => ({ col: unpack(s.col), emb: unpack(s.emb), sure: !!s.sure, ...((s.wheel === null && o.wv === 2) || typeof s.wheel === 'number' ? { wheel: s.wheel } : {}), ...(s.from ? { from: String(s.from) } : {}) });
  // Books kept before looks (one list of samples per rider) become one look each.
  const looksOf = (r) => (Array.isArray(r.looks) ? r.looks : [{ samples: r.samples }])
    .filter((l) => Array.isArray(l?.samples) && l.samples.length)
    .map((l) => ({ kit: l.kit, bike: l.bike, samples: l.samples.map(sample), centroid: null, ...(typeof l.name === 'string' && l.name ? { name: l.name } : {}), ...(typeof l.thumb === 'string' ? { thumb: l.thumb } : {}) }));
  // ...and riders such a book learnt from one crossing, never named, go (passers-by, half-seen riders).
  const stray = (r) => !Array.isArray(r.looks) && (r.samples?.length || 0) < 2 && /^Rider \d+$/.test(String(r.name || ''));
  b.riders = o.riders.filter((r) => r && r.id && !stray(r)).map((r) => ({
    id: String(r.id), name: String(r.name || r.id), thumb: typeof r.thumb === 'string' ? r.thumb : null, looks: looksOf(r),
  })).filter((r) => r.looks.length);
  b.tidyGear(); // looks kept before kits and bikes were apart get theirs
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

/**
 * The pictures of kits, bikes and riders are of them: a look whose picture
 * went to someone else (or to another kit) takes the most typical of its own,
 * and a rider's main picture that is someone else now is replaced too. After
 * syncRides. Pictures no saved session has are left. Returns true when
 * something changed.
 */
export function refreshPictures(book, sessions) {
  if (!book?.centre) return false;
  const al = book.aliases || {};
  const to = (x) => { let n = 0; while (al[x] && n++ < 20) x = al[x]; return x; };
  const whose = new Map(); // picture -> rider in the saved sessions
  for (const s of sessions || []) for (const lap of Object.values(s.riders?.laps || {})) for (const o of lap.order || []) if (o.thumb) whose.set(o.thumb, to(o.id));
  let changed = false;
  for (const r of book.riders) {
    const pics = lookPictures(book, r.id, sessions);
    r.looks.forEach((l, i) => {
      const own = pics[i].pics;
      if (own.some((p) => p.thumb === l.thumb)) return;
      const like = (p) => dot(book.vec(l.samples[p.sample]), book.lookCentroid(l));
      const best = own.length ? own.reduce((a, b) => (like(b) > like(a) ? b : a)).thumb : whose.has(l.thumb) && whose.get(l.thumb) !== r.id ? null : l.thumb;
      if ((best || null) === (l.thumb || null)) return;
      if (best) l.thumb = best; else delete l.thumb;
      changed = true;
    });
    if (r.thumb && whose.has(r.thumb) && whose.get(r.thumb) !== r.id) {
      r.thumb = [...r.looks].reverse().find((l) => l.thumb)?.thumb || null;
      changed = true;
    }
  }
  return changed;
}

/**
 * Samples kept before wheels were measured: [{ sample, thumb }], thumb the
 * picture found in a saved session (null: gone, so its wheels stay unknown).
 */
export function wheelsToMeasure(book, sessions) {
  return book.riders.flatMap((r) => {
    if (!r.looks.some((l) => l.samples.some((s) => s.wheel === undefined))) return [];
    const pics = lookPictures(book, r.id, sessions);
    return r.looks.flatMap((l, li) => l.samples.map((sample, si) => ({ sample, thumb: pics[li].pics.find((p) => p.sample === si)?.thumb || null })))
      .filter((x) => x.sample.wheel === undefined);
  });
}

/**
 * Pictures moved in the Riders tab, followed in a saved session: the samples
 * the session taught the book (tag `from` = its id) say whose its crossings
 * really are. A rider's crossings go to the rider who has their pictures now;
 * when only some of the pictures moved, each other crossing goes where it is
 * most alike, and one clearly more like the old rider stays. A rider is in a
 * lap once. The laps' leaders follow. The book is left alone. Nothing changes
 * when no picture moved. Returns true when something did.
 */
export function syncRides(riders, book, from) {
  if (!riders?.laps || !book?.centre || !from) return false;
  const al = book.aliases || {};
  const to = (x) => { let n = 0; while (al[x] && n++ < 20) x = al[x]; return x; };
  const taught = book.riders.flatMap((r) => r.looks.flatMap((l) => l.samples.filter((s) => s.from === from).map((s) => ({ id: r.id, s }))));
  if (!taught.length) return false;
  const laps = Object.values(riders.laps), by = new Map(); // label -> [{ lap, o, own: the sample's rider, or null }]
  for (const lap of laps) for (const o of lap.order || []) {
    if (!o.f?.col || o.id === IGNORED) continue;
    const c = o.f.col;
    const hit = taught.find(({ s }) => { if (s.col.length !== c.length) return false; for (let i = 0; i < c.length; i++) if (Math.abs(s.col[i] - c[i]) >= 0.0012) return false; return true; });
    const id = to(o.id);
    if (!by.has(id)) by.set(id, []);
    by.get(id).push({ lap, o, own: hit?.id || null, c: hit ? { ...crossingOf(o), wheel: hit.s.wheel ?? o.f.wheel } : crossingOf(o) });
  }
  const move = new Map(); // order entry -> new id
  for (const [id, all] of by) {
    const owners = [...new Set(all.map((x) => x.own).filter(Boolean))];
    if (!owners.some((x) => x !== id)) continue;
    const old = owners.includes(id) ? null : book.byId(id);
    const means = owners.map((x) => { const m = meanCrossing(all.filter((y) => y.own === x).map((y) => y.c)); return { id: x, wheels: m.wheels, v: book.vec(m) }; });
    const wheels = means.length > 1 && means.every((m, i) => means.every((n, j) => i === j || wheelsDiffer(m.wheels, n.wheels)));
    for (const x of all) {
      let best = x.own;
      if (!best) {
        const v = book.vec(x.c);
        const near = (m) => (wheels && typeof x.c.wheel === 'number' ? -Math.abs(m.wheels.v - x.c.wheel) : dot(v, m.v));
        const m = means.reduce((p, q) => (near(q) > near(p) ? q : p));
        best = old && (book.nearestLook(old, x.c)?.sim ?? -1) > dot(v, m.v) + 0.15 ? id : m.id;
      }
      if (best !== id) move.set(x.o, { id: best, sure: !!x.own });
    }
  }
  let changed = false;
  for (const lap of laps) {
    const order = lap.order || [], lead = lap.leader ? order[lap.leadAt >= 0 ? lap.leadAt : order.findIndex((o) => o.id === lap.leader)] : null;
    for (const sure of [true, false]) for (const o of order) {
      const m = move.get(o);
      if (!m || m.sure !== sure) continue;
      // Someone else in this lap is that rider already (and is not moving away): then this one isn't.
      if (!sure && order.some((q) => q !== o && to(q.id) === m.id && !move.has(q))) continue;
      o.id = m.id;
      move.delete(o);
      changed = true;
    }
    if (lead) lap.leader = lead.id;
  }
  if (!changed) return false;
  const used = new Set(laps.flatMap((l) => (l.order || []).map((o) => o.id)));
  for (const id of used) {
    const r = book.byId(id);
    if (r && !riders.riders.some((x) => x.id === id)) riders.riders.push({ id, name: r.name, thumb: r.thumb });
  }
  dropUnused(riders);
  return true;
}

/**
 * Pictures removed from rider `id` (`gone`: their samples, taken out of the
 * book already) are not of them, so neither are the crossings in a saved
 * session they came from: those become a rider of that session only, without
 * a name, for the review to sort out. When the rider has no picture of that
 * session left (tag `from`) the rest of the ride goes along, but for crossings
 * clearly more like the rider; else only those clearly more like the removed
 * pictures do. Returns true when something changed.
 */
export function detachPictures(riders, book, id, gone, from) {
  const r = book?.byId(id);
  if (!riders?.laps || !r || !book.centre || !gone.length) return false;
  const al = book.aliases || {};
  const to = (x) => { let n = 0; while (al[x] && n++ < 20) x = al[x]; return x; };
  const same = (a, b) => { if (a.length !== b.length) return false; for (let i = 0; i < b.length; i++) if (Math.abs(a[i] - b[i]) >= 0.0012) return false; return true; };
  const mine = Object.values(riders.laps).flatMap((l) => (l.order || []).filter((o) => o.id !== IGNORED && to(o.id) === id && o.f?.col));
  const hit = mine.filter((o) => gone.some((s) => same(s.col, o.f.col)));
  if (!hit.length) return false;
  const v = book.vec(meanCrossing(hit.map(crossingOf)));
  const margin = r.looks.some((l) => l.samples.some((s) => s.from === from)) ? 0.15 : -0.15;
  const off = new Set(mine.filter((o) => { if (hit.includes(o)) return true; const c = crossingOf(o); return dot(book.vec(c), v) > book.nearestLook(r, c).sim + margin; }));
  // Pictures removed one by one are one rider when they are alike.
  const alike = (x) => { const cs = Object.values(riders.laps).flatMap((l) => l.order.filter((o) => o.id === x.id && o.f?.col)); return cs.length && dot(book.vec(meanCrossing(cs.map(crossingOf))), v) >= (book.tuning.nameMin ?? 0.5); };
  let t = riders.riders.find((x) => x.off === id && !book.byId(x.id) && alike(x));
  if (!t) { const n = book.nextId++; riders.riders.push(t = { id: `r${n}`, name: `Rider ${n}`, thumb: hit[0].thumb || null, off: id }); }
  for (const lap of Object.values(riders.laps)) {
    const lead = lap.leader ? lap.order[lap.leadAt >= 0 ? lap.leadAt : lap.order.findIndex((o) => o.id === lap.leader)] : null;
    for (const o of lap.order || []) if (off.has(o)) o.id = t.id;
    if (lead) lap.leader = lead.id;
  }
  dropUnused(riders);
  return true;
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
