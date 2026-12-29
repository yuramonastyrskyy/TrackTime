import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RiderBook, bookToJSON, bookFromJSON, IGNORED } from '../js/riders.js';
import { regionColours, gearLabel, rideHistory, gearUse, clubSuggestions, pairKey } from '../js/riderProfile.js';

// Crossings with a jersey, legs and bike of given colour bins (hue x saturation x value), as square roots.
const BLACK = 0, GREY = 1, WHITE = 2, RED = 8, YELLOW = 2 * 9 + 8, BLUE = 11 * 9 + 8, GREEN = 6 * 9 + 8, PINK = 15 * 9 + 8, WOOD = 9 + 4;
const crossing = (kit, bike, seed) => {
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647) * 0.02;
  const col = new Array(486).fill(0).map(rnd);
  for (const [region, bins] of [[0, kit], [1, [BLACK]], [2, [...bike, WOOD]]]) for (const b of bins) col[region * 162 + b] = Math.sqrt(1 / bins.length);
  const emb = new Array(512).fill(0).map(rnd);
  for (const b of kit) emb[b] += 1;
  return { col, emb, fv: 2 };
};
const group = (kit, bike, n, seed) => ({ crossings: Array.from({ length: n }, (_, i) => crossing(kit, bike, seed + i * 7)) });
const session = (id, day, laps) => ({
  id, startedAt: Date.parse(`2026-12-${day}T17:00:00Z`),
  riders: { riders: [], laps: Object.fromEntries(laps.map((order, k) => [k, { leader: order[0]?.id, order }])) },
});
const seen = (id, kit, bike, seed) => { const c = crossing(kit, bike, seed); return { id, thumb: `T-${id}`, f: { col: Float32Array.from(c.col), emb: Float32Array.from(c.emb) } }; };

test('kits and bikes are named by the colours that stand out', () => {
  const centre = crossing([GREY, BLACK], [BLACK], 1).col;
  const kit = (...c) => regionColours(crossing(c, [BLACK], 5).col, centre, 0);
  assert.deepEqual(kit(RED, YELLOW).sort(), ['red', 'yellow']);
  assert.deepEqual(kit(BLUE, WHITE), ['blue', 'white']);
  assert.deepEqual(kit(WHITE), ['white']);
  assert.deepEqual(kit(BLACK), ['black']);
  assert.deepEqual(regionColours(crossing([BLACK], [BLUE], 5).col, centre, 2), ['blue']);
  assert.deepEqual(regionColours(crossing([BLACK], [BLACK], 5).col, centre, 2), ['black']);
  assert.deepEqual(regionColours(new Array(486).fill(0), centre, 0), []);
});

function club() {
  const book = new RiderBook();
  const [a, b, c] = book.nameRiders([group([RED], [BLUE], 10, 3), group([YELLOW], [GREEN], 10, 90), group([WHITE], [PINK], 10, 190)], 2, 'day1').map((x) => x.id);
  return { book, a, b, c, kit: (id, i = 0) => book.byId(id).looks[i].kit, bike: (id, i = 0) => book.byId(id).looks[i].bike };
}

test('a name given wins over the colours; two alike are numbered', () => {
  const { book, a, kit, bike } = club();
  assert.equal(gearLabel(book, kit(a), a), 'Red kit');
  assert.equal(gearLabel(book, bike(a), a), 'Blue bike');
  const copy = book.addGear('kit');
  book.addLook(book.byId(a), copy, bike(a)).samples = [...book.byId(a).looks[0].samples];
  assert.equal(gearLabel(book, copy, a), 'Red kit 2');
  assert.equal(book.nameGear(copy, ' Winter '), true);
  assert.equal(gearLabel(book, copy, a), 'Winter');
  assert.equal(gearLabel(book, kit(a), a), 'Red kit');
  assert.equal(book.nameGear(copy, ''), true);
  assert.equal(gearLabel(book, copy, a), 'Red kit 2');
});

test('rides: laps, laps led and the kit worn, per saved session, merged riders included', () => {
  const { book, a, b, kit } = club();
  const [n] = book.nameRiders([group([PINK], [BLUE], 10, 700)], 2, 'day2');
  assert.deepEqual([n.id, n.ask.kind], [a, 'kit']);
  const s1 = session('s1', '01', [[seen(a, [RED], [BLUE], 11)], [seen(a, [RED], [BLUE], 12), seen(b, [YELLOW], [GREEN], 13)], [seen(b, [YELLOW], [GREEN], 14), seen(a, [RED], [BLUE], 15)]]);
  const s2 = session('s2', '08', [[seen('r77', [PINK], [BLUE], 21)], [seen('r77', [PINK], [BLUE], 22)], [{ id: IGNORED }]]);
  book.aliases = { r77: a };
  const rides = rideHistory(book, a, [s1, s2]);
  assert.deepEqual(rides.map((x) => [x.session.id, x.laps, x.led, x.kit]), [['s2', 1, 1, n.ask.gear], ['s1', 2, 1, kit(a)]]);
  assert.equal(rides[0].thumb, 'T-r77');
  assert.deepEqual(rideHistory(book, 'gone', [s1]), []);
  const use = gearUse(book, kit(a), [s1, s2]);
  assert.deepEqual([use.length, use[0].id, use[0].sessions, use[0].last], [1, a, 1, s1.startedAt]);
});

test('club gear is suggested when two riders have the same kit or bike, not for black ones', () => {
  const book = new RiderBook();
  const [a, b, c, d] = book.nameRiders([group([RED], [BLUE], 10, 3), group([YELLOW], [GREEN], 10, 90), group([BLACK], [PINK], 10, 190), group([WHITE], [RED], 10, 290)], 2, 'day1').map((x) => x.id);
  const on = (id, type) => book.byId(id).looks[0][type];
  assert.deepEqual(clubSuggestions(book, []), []);
  // B on A's kind of bike, D in C's kind of black kit.
  const put = (id, from, part) => { const l = book.byId(id).looks[0], m = book.byId(from).looks[0]; l.samples = l.samples.map((s, i) => { const x = m.samples[i], col = [...s.col]; if (part === 'bike') for (let k = 324; k < 486; k++) col[k] = x.col[k]; else for (let k = 0; k < 324; k++) col[k] = x.col[k]; return { ...s, col, emb: part === 'bike' ? s.emb : x.emb }; }); l.centroid = null; };
  put(b, a, 'bike');
  put(d, c, 'kit');
  const got = clubSuggestions(book, []);
  assert.deepEqual(got.map((x) => [x.type, x.a, x.b]), [['bike', on(a, 'bike'), on(b, 'bike')]]);
  // Seen in the same lap: two bikes that only look alike.
  assert.deepEqual(clubSuggestions(book, [session('s', '01', [[{ id: a }, { id: b }]])]), []);
  assert.equal(clubSuggestions(book, [session('s', '01', [[{ id: a }], [{ id: b }]])]).length, 1);
  // No: not asked again, also after a reload.
  assert.equal(book.keepApart(pairKey(got[0].a, got[0].b)), true);
  assert.deepEqual(clubSuggestions(bookFromJSON(bookToJSON(book)), []), []);
  book.apart.clear();
  // Yes: one bike of the club, used by both.
  assert.equal(book.joinClub(got[0].a, got[0].b), true);
  assert.deepEqual([on(a, 'bike') === on(b, 'bike'), book.gear[on(a, 'bike')].club, book.gear[got[0].b]], [true, true, undefined]);
  assert.deepEqual(clubSuggestions(book, []), []);
  // Now A's alone: B has no other look, so keeps a copy.
  assert.equal(book.giveClub(on(a, 'bike'), a), true);
  assert.equal(on(a, 'bike'), got[0].a);
  assert.notEqual(on(b, 'bike'), on(a, 'bike'));
  assert.ok(!book.gear[on(b, 'bike')].club);
  assert.deepEqual(book.riders.map((r) => r.id), [a, b, c, d]);
});

test('pictures of a kit move to another kit, a new one or someone else; a kit can go', () => {
  const { book, a, b, c, kit, bike } = club();
  const A = book.byId(a), n = A.looks[0].samples.length, k1 = kit(a), b1 = bike(a);
  assert.equal(book.movePictures(a, A.looks[0].samples.map((_, sample) => ({ look: 0, sample })), { gear: null, type: 'kit' }), null, 'never every picture');
  assert.equal(book.movePictures(a, [{ look: 0, sample: 0 }, { look: 0, sample: 1 }, { look: 0, sample: 2 }], { gear: null, type: 'kit' }, 'K'), a);
  assert.deepEqual(A.looks.map((l) => [l.bike, l.samples.length]), [[b1, n - 3], [b1, 3]]);
  const k2 = kit(a, 1);
  assert.equal(book.gearThumb(k2, a), 'K');
  assert.equal(book.movePictures(a, [{ look: 1, sample: 0 }], { gear: k1 }), a);
  assert.deepEqual(A.looks.map((l) => l.samples.length), [n - 2, 2]);
  assert.equal(book.movePictures(a, [{ look: 1, sample: 0 }], { rider: b }), b);
  assert.equal(book.movePictures(a, [{ look: 1, sample: 0 }], { rider: a }), null);
  // The last picture of kit 2 to someone new: the kit goes with it.
  const id = book.movePictures(a, [{ look: 1, sample: 0 }], { rider: null }, 'N');
  assert.ok(![a, b, c].includes(id) && book.byId(id).looks.length === 1);
  assert.deepEqual(book.gearOf(A, 'kit'), [k1]);
  assert.equal(book.removeGear(a, k1), false, 'the only kit stays');
  assert.equal(book.movePictures(a, [{ look: 0, sample: 0 }], { gear: null, type: 'bike' }), a);
  assert.equal(book.gearOf(A, 'bike').length, 2);
  assert.equal(book.removeGear(a, bike(a, 1)), true);
  assert.equal(A.looks.length, 1);
  assert.equal(book.removePictures(a, [{ look: 0, sample: 0 }]), true);
  assert.equal(book.removePictures(a, A.looks[0].samples.map((_, sample) => ({ look: 0, sample }))), false);
});
