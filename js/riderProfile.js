// What a rider's profile and the club gear pages show, worked out from the
// riders book (js/riders.js) and the saved sessions: names for kits and bikes
// from their colours, the rides of a rider, who used a kit or bike, and which
// kits or bikes may be the club's. No browser APIs (tested in Node).
import { IGNORED } from './riders.js';
import { wheelsDiffer } from './wheels.js';

// ---------- names from colours ----------

// The colour histogram of one region: 18 hues x 3 saturations x 3 values, as
// square roots; black, grey and white are the first three bins (RiderVision.java).
const BINS = 162;
const HUES = ['red', 'orange', 'yellow', 'yellow', 'green', 'green', 'green', 'green', 'blue', 'blue', 'blue', 'blue', 'blue', 'purple', 'purple', 'pink', 'pink', 'red'];

/**
 * The colours of one region (0 upper body, 2 bike) that stand out against the
 * average rider (`centre`, which holds the track behind them too): one or two
 * names, strongest first. A bike shows little of its paint, so less is enough.
 */
export function regionColours(col, centre, region) {
  const from = region * BINS;
  let sum = 0;
  for (let i = 0; i < BINS; i++) sum += col[from + i] ** 2;
  if (!(sum > 0)) return [];
  const more = {};
  for (let i = 0; i < BINS; i++) {
    const d = (col[from + i] ** 2) / sum - (centre ? centre[from + i] ** 2 : 0);
    if (d <= 0) continue;
    const hue = Math.floor(i / 9), sat = Math.floor((i % 9) / 3);
    const name = i < 3 ? ['black', 'grey', 'white'][i] : HUES[hue];
    // Skin and the wooden track are dull reds, oranges and yellows: only strong ones count in full.
    const weight = i >= 3 && hue <= 2 && sat < 2 ? (region === 2 ? 0 : 0.5) : 1;
    more[name] = (more[name] || 0) + d * weight;
  }
  const { black = 0, grey = 0, white = 0, ...hues } = more;
  const bike = region === 2, min = bike ? 0.04 : 0.08;
  const strong = Object.entries(hues).filter(([, v]) => v >= min).sort((a, b) => b[1] - a[1]);
  if (bike) return strong.length ? [strong[0][0]] : [grey + white >= 0.13 ? 'white' : 'black'];
  if (!strong.length) return [white >= 0.1 ? 'white' : grey >= 0.15 && grey > black ? 'grey' : 'black'];
  const out = [strong[0][0]];
  if (strong[1] && strong[1][1] >= strong[0][1] / 3) out.push(strong[1][0]);
  else if (white >= 0.12) out.push('white');
  return out;
}

/** The colours of a kit (its jersey) or bike of the book; means from book.gearMeans(). */
export function gearColours(book, id, means = book.gearMeans()) {
  const g = book.gear[id], m = means[id]?.mean;
  return g && m ? regionColours(m.col, book.centre?.col, g.type === 'bike' ? 2 : 0) : [];
}

const cap = (s) => s[0].toUpperCase() + s.slice(1);

/**
 * What to call a kit or bike: the name it was given, else its colours ("Red
 * and yellow kit", "Blue bike"), numbered when the rider has two alike.
 */
export function gearLabel(book, id, riderId = null, means = book.gearMeans()) {
  const g = book.gear[id];
  if (!g) return '';
  if (g.name) return g.name;
  const old = g.type === 'kit' && book.riders.flatMap((r) => r.looks).find((l) => l.kit === id && l.name)?.name;
  if (old) return old; // named when a kit and bike were one "look"
  const auto = (x) => { const c = gearColours(book, x, means); return c.length ? `${cap(c.join(' and '))} ${g.type}` : cap(g.type); };
  const name = auto(id), r = riderId && book.byId(riderId);
  if (!r) return name;
  const same = book.gearOf(r, g.type).filter((x) => !book.gear[x].name && auto(x) === name);
  return same.length > 1 && same.indexOf(id) > 0 ? `${name} ${same.indexOf(id) + 1}` : name;
}

// ---------- rides ----------

const timeOf = (s) => s.startedAt ?? s.createdAt ?? 0;

/** Follows merged riders: the id kept for x. */
function follow(book, x) {
  const al = book.aliases || {};
  let n = 0;
  while (al[x] && n++ < 20) x = al[x];
  return x;
}

/** The kit and bike of rider r most like the crossings of one session. */
function wornIn(book, r, crossings, means) {
  const out = { kit: null, bike: null };
  const f = crossings.map((o) => o.f).filter((x) => x?.col && x.col.length === book.centre?.col.length).slice(0, 12);
  for (const type of ['kit', 'bike']) {
    const ids = book.gearOf(r, type);
    if (ids.length < 2 || !f.length) { out[type] = ids.length === 1 ? ids[0] : null; continue; }
    const col = Array.from(f[0].col, (_, i) => f.reduce((t, x) => t + x.col[i], 0) / f.length);
    const emb = f.every((x) => x.emb) ? Array.from(f[0].emb, (_, i) => f.reduce((t, x) => t + x.emb[i], 0) / f.length) : null;
    out[type] = book.closestGear({ col, emb }, type, ids, means).id;
  }
  return out;
}

/**
 * The saved sessions rider `id` rode in, newest first: [{ session, at, laps,
 * led, thumb, kit, bike }]. Laps are the timed laps they were seen on.
 */
export function rideHistory(book, id, sessions, means = book.gearMeans()) {
  const r = book.byId(id), out = [];
  if (!r) return out;
  for (const s of sessions || []) {
    let laps = 0, led = 0;
    const mine = [];
    for (const [k, lap] of Object.entries(s.riders?.laps || {})) {
      const o = (lap.order || []).filter((x) => x.id !== IGNORED && follow(book, x.id) === id);
      if (!o.length) continue;
      mine.push(...o);
      if (+k > 0) laps++;
      if (+k > 0 && lap.leader && lap.leader !== IGNORED && follow(book, lap.leader) === id) led++;
    }
    if (mine.length) out.push({ session: s, at: timeOf(s), laps, led, thumb: mine.find((o) => o.thumb)?.thumb || null, ...wornIn(book, r, mine, means) });
  }
  return out.sort((a, b) => b.at - a.at);
}

/** Who used a kit or bike: [{ id, name, sessions, last }], the latest first. */
export function gearUse(book, gearId, sessions, means = book.gearMeans()) {
  const type = book.gear[gearId]?.type;
  return book.ridersOf(gearId).map((id) => {
    const rides = rideHistory(book, id, sessions, means).filter((x) => x[type] === gearId);
    return { id, name: book.byId(id).name, sessions: rides.length, last: rides[0]?.at || 0, first: rides.at(-1)?.at || 0 };
  }).sort((a, b) => b.last - a.last);
}

// ---------- club gear ----------

/**
 * Kits or bikes of two riders that look the same and may be the club's:
 * [{ type, a, b, sim }], the most alike first. `a` is the club's already when
 * one of them is. Left out: black and grey ones (too many are alike), pairs
 * the owner said no to (book.apart), and bikes of two riders seen crossing in
 * the same lap (one bike can't be under both).
 */
export function clubSuggestions(book, sessions, { min = 0.75, means = book.gearMeans() } = {}) {
  const out = [];
  const owners = Object.fromEntries(Object.keys(book.gear).map((id) => [id, book.ridersOf(id)]));
  const plain = (id) => { const c = gearColours(book, id, means); return !c.length || c.every((x) => x === 'black' || x === 'grey'); };
  const ids = Object.keys(book.gear).filter((id) => means[id] && book.gear[id].ok && !plain(id));
  const together = (x, y) => (sessions || []).some((s) => Object.values(s.riders?.laps || {}).some((lap) => {
    const on = new Set((lap.order || []).map((o) => follow(book, o.id)));
    return on.has(x) && on.has(y);
  }));
  for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
    let [a, b] = [ids[i], ids[j]];
    const { type } = book.gear[a];
    if (book.gear[b].type !== type || (book.gear[a].club && book.gear[b].club)) continue;
    if (book.gear[b].club) [a, b] = [b, a];
    if (book.apart.has(pairKey(a, b)) || owners[b].some((x) => owners[a].includes(x))) continue;
    let sim = 0;
    for (let k = 0; k < means[a].vec.length; k++) sim += means[a].vec[k] * means[b].vec[k];
    if (sim < min || (type === 'bike' && wheelsDiffer(means[a].mean.wheels, means[b].mean.wheels))) continue;
    if (type === 'bike' && owners[a].some((x) => owners[b].some((y) => together(x, y)))) continue;
    out.push({ type, a, b, sim });
  }
  return out.sort((x, y) => y.sim - x.sim);
}

/** Key of two kits or bikes in RiderBook.apart. */
export const pairKey = (a, b) => [a, b].sort().join('|');
