// How closed a bike's wheels are, from a rider's small picture: thin spokes
// let the track show through (about 0.1), five thick spokes or a disc do not
// (0.4 and more). Tells apart two riders in the same kit on bikes of the same
// colour. No browser APIs (tested in Node): js/app.js decodes the picture.

const N = 32;
const RING = Array.from({ length: N }, (_, i) => [Math.cos(i * 2 * Math.PI / N), Math.sin(i * 2 * Math.PI / N)]);
const SPOKES = Array.from({ length: 72 }, (_, i) => [Math.cos(i * Math.PI / 36), Math.sin(i * Math.PI / 36)]);

/** Mean brightness on a circle; null when too much of it is outside the picture. */
function ring(L, w, h, cx, cy, r) {
  let sum = 0, n = 0;
  for (const [a, b] of RING) {
    const x = Math.round(cx + a * r), y = Math.round(cy + b * r);
    if (x < 0 || y < 0 || x >= w || y >= h) continue;
    sum += L[y * w + x];
    n++;
  }
  return n < N * 0.6 ? null : sum / n;
}

/** The wheel with its hub between x0 and x1: a dark tyre with brighter track around it. { cx, cy, r, tyre, out } or null. */
function findWheel(L, w, h, x0, x1) {
  let best = null;
  const look = (cxs, up, rs) => {
    for (const r of rs) for (const u of up) for (const cx of cxs) {
      const cy = h - r - u;
      if (r < h * 0.14 || r > h * 0.25 || cx - r < -3 || cx + r > w + 3) continue;
      const tyre = ring(L, w, h, cx, cy, r - 1), out = ring(L, w, h, cx, cy, r * 1.16);
      if (tyre === null || out === null) continue;
      if (!best || out - tyre > best.out - best.tyre) best = { cx, cy, r, u, tyre, out };
    }
  };
  const range = (a, b, step) => { const o = []; for (let v = a; v <= b; v += step) o.push(v); return o; };
  look(range(x0, x1, 2), range(-h * 0.03, h * 0.09, 2), range(h * 0.15, h * 0.24, 2));
  if (!best) return null;
  const { cx, u, r } = best;
  look(range(cx - 1, cx + 1, 1), range(u - 1, u + 1, 1), range(r - 1, r + 1, 1));
  return best;
}

/** Share of the inside of a wheel that is as dark as its tyre. */
function fill(L, w, h, k) {
  const dark = (k.tyre + k.out) / 2;
  let d = 0, n = 0;
  for (const q of [0.3, 0.4, 0.5, 0.6, 0.7]) for (const [a, b] of SPOKES) {
    const x = Math.round(k.cx + a * k.r * q), y = Math.round(k.cy + b * k.r * q);
    if (x < 0 || y < 0 || x >= w || y >= h) continue;
    n++;
    if (L[y * w + x] < dark) d++;
  }
  return n ? d / n : 0;
}

/**
 * How closed the wheels of the bike in a picture are, 0..1 (the mean of the
 * two, or the one that can be seen), or null when no wheel stands out.
 * px: r,g,b(,a) bytes, `step` of them per pixel; the picture is a rider and
 * their bike from the side, wheels at the bottom (RiderVision.thumb).
 * minContrast: tyre to track, 0..255; minWidth: of the height.
 */
export function wheelFill(px, w, h, step = 4, { minContrast = 35, minWidth = 0.85 } = {}) {
  if (w < h * minWidth) return null; // the bike is cut off
  const L = new Float32Array(w * h);
  for (let i = 0; i < L.length; i++) L[i] = Math.max(px[i * step], px[i * step + 1], px[i * step + 2]);
  const got = [];
  for (const [a, b] of [[h * 0.12, h * 0.35], [w - h * 0.35, w - h * 0.12]]) {
    const k = findWheel(L, w, h, a, b);
    if (k && k.out - k.tyre >= minContrast) got.push({ ...k, fill: fill(L, w, h, k) });
  }
  // Both sides of a narrow picture can find the same wheel.
  if (got.length === 2 && got[1].cx - got[0].cx < got[0].r * 1.6) got.splice(got[0].out - got[0].tyre >= got[1].out - got[1].tyre ? 1 : 0, 1);
  return got.length ? Math.round(got.reduce((s, k) => s + k.fill, 0) / got.length * 100) / 100 : null;
}

// ---------- comparing ----------

// One picture says little (in blurred ones the value of thin spokes runs from
// 0.05 to 0.35), so wheels only count where several pictures agree.
export const WHEEL_TUNING = {
  differ: 0.2,     // the middle values of two riders' (bikes') pictures this far apart: other wheels...
  minPics: 3,      // ...when each comes from at least this many pictures
  splitRatio: 4,   // one rider's pictures are two kinds of wheel when the two means are this many spreads apart
};

/** { v, n }: the middle value of some pictures' wheels and how many were measured (v null: none). */
export function wheelsOf(items) {
  const a = items.map((x) => x.wheel).filter((v) => typeof v === 'number').sort((p, q) => p - q);
  const m = a.length >> 1;
  return { v: a.length ? (a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2) : null, n: a.length };
}

/** Certainly different wheels: two wheelsOf(), each from enough pictures. */
export const wheelsDiffer = (a, b, t = WHEEL_TUNING) => typeof a?.v === 'number' && typeof b?.v === 'number'
  && Math.min(a.n, b.n) >= t.minPics && Math.abs(a.v - b.v) >= t.differ;

/**
 * Two kinds of wheel among pictures ({ wheel }) taken for one bike: the
 * indexes of the smaller group, or null when it is one kind (blur spreads the
 * values, but into one heap).
 */
export function wheelSplit(items, tuning = WHEEL_TUNING) {
  const a = items.map((x, i) => ({ v: x.wheel, i })).filter((x) => typeof x.v === 'number').sort((p, q) => p.v - q.v);
  const mean = (xs) => xs.reduce((s, x) => s + x.v, 0) / xs.length;
  let best = null;
  for (let k = tuning.minPics; k <= a.length - tuning.minPics; k++) {
    const lo = a.slice(0, k), hi = a.slice(k), ml = mean(lo), mh = mean(hi);
    const spread = Math.sqrt((lo.reduce((s, x) => s + (x.v - ml) ** 2, 0) + hi.reduce((s, x) => s + (x.v - mh) ** 2, 0)) / a.length);
    if (!best || spread < best.spread) best = { spread, gap: mh - ml, lo, hi };
  }
  if (!best || best.gap < tuning.differ || best.gap < tuning.splitRatio * best.spread) return null;
  return (best.lo.length < best.hi.length ? best.lo : best.hi).map((x) => x.i).sort((p, q) => p - q);
}
