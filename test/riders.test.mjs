import test from 'node:test';
import assert from 'node:assert/strict';
import { assign, pickCrossings, isRider, RiderBook, RiderRun, RIDER_TUNING, lapLeader, IGNORED, bookToJSON, bookFromJSON, ridersPayload, correctSaved, renameSaved, unsureLeaders, reassignSaved, confirmSaved, syncSaved, setLeaderSaved, moveSaved, ignoreRiderSaved, leaderIndex, lookPictures, likelyRiders, checksOf, sameGearSaved, syncRides, refreshPictures, detachPictures, wheelsToMeasure } from '../js/riders.js';
import { newSession, sessionPayload } from '../js/session.js';

const line = { top: { x: 0.5, y: 0.2 }, inner: { x: 0.5, y: 0.8 } };
const W = 360, H = 640;

// A rider's features: a colour histogram with one strong bin per region, and a re-ID vector.
function feat(k, noise = 0, seed = 1) {
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647 - 0.5) * noise;
  const col = new Array(486).fill(0).map(() => Math.abs(rnd()));
  col[k * 7] += 1; col[162 + k * 5] += 1; col[324 + k * 3] += 1;
  const emb = new Array(512).fill(0).map(() => rnd());
  emb[k * 11] += 1;
  return { col, emb };
}
// A rider passing the line from right to left over frames at 33 ms.
function pass(k, t0, { seed = 1, noise = 0.05 } = {}) {
  const frames = [];
  for (let i = 0; i < 5; i++) {
    const cx = 260 - i * 40;
    frames.push({ t: t0 + i * 33, w: W, h: H, people: [{ box: [cx - 60, 200, cx + 60, 460], bike: [cx - 90, 330, cx + 90, 480], ...feat(k, noise, seed + i) }] });
  }
  return frames;
}

test('assign finds the cheapest one-to-one matching', () => {
  assert.deepEqual(assign([[4, 1, 3], [2, 0, 5], [3, 2, 2]]), [1, 0, 2]);
  assert.deepEqual(assign([[1, 2]]), [0]);
  assert.deepEqual(assign([]), []);
});

test('isRider keeps riders on the track and drops people by the camera or far from the line', () => {
  const f = { w: W, h: H };
  assert.ok(isRider({ box: [120, 200, 240, 460], bike: null }, f, line));
  assert.ok(!isRider({ box: [120, 100, 240, 630], bike: null }, f, line), 'too tall: right by the camera');
  assert.ok(!isRider({ box: [120, 400, 240, 620], bike: null }, f, line), 'feet below the inner edge');
  assert.ok(!isRider({ box: [0, 200, 60, 460], bike: null }, f, line), 'far from the line');
  assert.ok(!isRider({ box: [120, 400, 240, 440], bike: null }, f, line), 'too small');
});

test('pickCrossings gives one crossing per rider, from the frame closest to the line', () => {
  const frames = [...pass(0, 1000), ...pass(1, 1170), ...pass(2, 1330)];
  const c = pickCrossings(frames, line);
  assert.equal(c.length, 3);
  // Closest to the line (x = 180): the third frame of each pass (cx = 180).
  assert.deepEqual(c.map((x) => x.t), [1066, 1236, 1396]);
});

test('RiderBook learns riders in the first lap and finds them again', () => {
  const book = new RiderBook();
  const lap = (seed) => [0, 1, 2, 3].map((k) => ({ t: k * 200, ...feat(k, 0.1, seed + k * 13) }));
  const first = book.addLap(lap(1));
  assert.equal(book.riders.length, 4);
  assert.ok(first.every((r) => r.isNew));
  const second = book.addLap(lap(99).reverse());
  assert.deepEqual(second.map((r) => r.rider), ['r4', 'r3', 'r2', 'r1']);
  assert.ok(second.every((r) => r.sure && !r.isNew));
  // A rider not seen before becomes a new rider.
  const third = book.addLap([{ t: 0, ...feat(9, 0.1, 5) }, { t: 200, ...feat(1, 0.1, 7) }]);
  assert.equal(third[0].isNew, true);
  assert.equal(third[1].rider, 'r2');
});

// Riders seen twice are kept here (the app keeps them from 3 crossings on).
const keepAll = () => new RiderBook({ ...RIDER_TUNING, minNewCrossings: 1 });

test('RiderRun: windows, leader, corrections, summary and payload', () => {
  const run = new RiderRun(line, keepAll());
  run.addCrossing(0, 1000);
  run.addCrossing(1, 26000);
  run.addFrames([...pass(0, 1000), ...pass(1, 1200), ...pass(2, 1400)]);
  run.addFrames([...pass(1, 26000, { seed: 50 }), ...pass(0, 26200, { seed: 60 }), ...pass(2, 26400, { seed: 70 })]);
  assert.deepEqual(run.finishUpTo(20000), [0]);
  assert.deepEqual(run.finishAll(), [1]);
  // During the session riders have the session's own ids.
  assert.equal(run.leader(0).rider, 's1');
  assert.equal(run.leader(1).rider, 's2', 'rider 2 led lap 1');
  // The leader of lap 1 was really a passer-by: the next rider leads (and the riders take kept names).
  run.correct(1, 0, IGNORED);
  assert.equal(run.leader(1).rider, 'r1');
  const sum = run.summary([0, 1]);
  assert.equal(sum.riders.length, 3);
  assert.equal(sum.laps[1].leader, 'r1');
  assert.equal(sum.laps[1].order[0].id, IGNORED);
  run.book.rename('r1', 'Olena');
  const s = newSession({ now: 0 });
  s.startedAt = 0;
  s.laps = [{ lap: 1, ms: 25000, at: 25000 }];
  s.riders = run.summary([0, 1]);
  const body = sessionPayload(s, { offsetMin: 0 });
  assert.deepEqual(body.riders.find((r) => r.id === 'r1'), { id: 'r1', name: 'Olena', led: 1 });
  assert.equal(body.laps[0].leader, 'r1');
  assert.equal(body.laps[0].leaderSure, true);
  assert.deepEqual(body.laps[0].order, ['r1', 'r3']);
  assert.equal(body.startLeader, 'r1');
  // Without riders the payload is as before.
  const plain = sessionPayload({ ...s, riders: null }, { offsetMin: 0 });
  assert.equal(plain.riders, undefined);
  assert.equal(plain.laps[0].leader, undefined);
});

test('lapLeader only counts riders near the lap time', () => {
  const r = [{ t: 500, rider: 'a' }, { t: 1100, rider: 'b' }, { t: 3000, rider: 'c' }];
  assert.equal(lapLeader(r, 1000).rider, 'b');
  assert.equal(lapLeader(r, -5000), null);
});

test('the book survives a round trip through JSON', () => {
  const book = new RiderBook();
  book.addLap([0, 1].map((k) => ({ t: k * 200, ...feat(k, 0.1, k + 3) })));
  book.rename('r2', 'Taras');
  const back = bookFromJSON(JSON.parse(JSON.stringify(bookToJSON(book))));
  assert.equal(back.riders.length, 2);
  assert.equal(back.byId('r2').name, 'Taras');
  assert.equal(back.nextId, 3);
  const again = back.addLap([{ t: 0, ...feat(1, 0.1, 42) }]);
  assert.equal(again[0].rider, 'r2');
  assert.equal(bookFromJSON(null).riders.length, 0);
  assert.equal(ridersPayload(null, [1]), null);
});

test('correctSaved fixes a saved session, moves the leader and teaches the book', () => {
  const run = new RiderRun(line, keepAll());
  run.addCrossing(0, 1000);
  run.addCrossing(1, 26000);
  run.addFrames([...pass(0, 1000), ...pass(1, 1200), ...pass(2, 1400)]);
  run.addFrames([...pass(1, 26000, { seed: 50 }), ...pass(0, 26200, { seed: 60 }), ...pass(2, 26400, { seed: 70 })]);
  run.finishAll();
  // What a session keeps, after a trip through storage (structured clone keeps the Float32Arrays).
  const saved = structuredClone(run.summary([0, 1]));
  assert.ok(saved.laps[1].order[0].f.col instanceof Float32Array);
  assert.equal(saved.laps[1].leader, 'r2');
  // Later, the book has moved on (it is the same book here, as in the app).
  const book = run.book;
  const before = book.sampleCount('r3');
  // The first crossing of lap 1 was really rider 3.
  assert.equal(correctSaved(saved, book, 1, 0, 'r3'), true);
  assert.equal(saved.laps[1].order[0].id, 'r3');
  assert.equal(saved.laps[1].leader, 'r3');
  assert.equal(saved.laps[1].sure, true);
  assert.equal(book.sampleCount('r3'), before + 1, 'the book learnt from the correction');
  // Not a team rider: the next one leads.
  correctSaved(saved, book, 1, 0, IGNORED);
  assert.equal(saved.laps[1].leader, 'r1');
  // A new rider gets a new id from the book.
  correctSaved(saved, book, 0, 2, null);
  const nid = saved.laps[0].order[2].id;
  assert.ok(!['r1', 'r2', 'r3'].includes(nid));
  assert.ok(saved.riders.some((r) => r.id === nid));
  assert.ok(book.byId(nid));
  // Renames reach the session and the book; the payload follows the corrections.
  renameSaved(saved, book, 'r1', 'Olena');
  assert.equal(book.byId('r1').name, 'Olena');
  const s = newSession({ now: 0 });
  s.startedAt = 0;
  s.laps = [{ lap: 1, ms: 25000, at: 25000 }];
  s.riders = saved;
  const body = sessionPayload(s, { offsetMin: 0 });
  assert.equal(body.laps[0].leader, 'r1');
  assert.equal(body.riders.find((r) => r.id === 'r1').name, 'Olena');
  assert.ok(!JSON.stringify(body).includes('"f"'), 'features stay out of the payload');
  assert.equal(unsureLeaders(saved, [0, 1]), 0);
});

test('correctSaved works on sessions saved without features', () => {
  const riders = {
    v: 1,
    riders: [{ id: 'r1', name: 'A', thumb: null }, { id: 'r2', name: 'B', thumb: null }],
    laps: { 1: { leader: 'r2', sure: false, order: [{ id: 'r2', t: -100, sure: false, thumb: null }, { id: 'r1', t: 300, sure: true, thumb: null }] } },
  };
  const book = new RiderBook();
  book.nextId = 7;
  assert.equal(unsureLeaders(riders, [1]), 1);
  correctSaved(riders, book, 1, 0, 'r1');
  assert.equal(riders.laps[1].leader, 'r1');
  assert.deepEqual(riders.riders.map((r) => r.id), ['r1'], 'r2 is no longer in this session');
  correctSaved(riders, book, 1, 1, null);
  assert.equal(riders.laps[1].order[1].id, 'r7');
  assert.equal(book.nextId, 8);
  assert.equal(correctSaved(riders, book, 5, 0, 'r1'), false);
});

test('riders in the same kit are told apart by the bike', () => {
  const kit = (bike, seed) => {
    const f = feat(0, 0.15, seed);
    f.col[324] -= 1; f.col[324 + 30 + bike * 9] += 1; // same jersey and legs, only the bike differs
    return f;
  };
  const book = new RiderBook();
  const lap = (seed) => [{ t: 0, ...kit(0, seed) }, { t: 200, ...kit(1, seed + 5) }, { t: 400, ...feat(3, 0.15, seed + 9) }];
  book.addLap(lap(1));
  assert.equal(book.riders.length, 3);
  for (const seed of [40, 70, 110]) {
    const r = book.addLap(lap(seed).reverse());
    assert.deepEqual(r.map((x) => x.rider), ['r3', 'r2', 'r1']);
  }
});

test('riders learnt with older colour features are dropped', () => {
  const book = bookFromJSON(bookToJSON((() => { const b = new RiderBook(); b.addLap([{ t: 0, ...feat(1) }]); return b; })()));
  assert.equal(book.riders.length, 1);
  assert.equal(book.fv, 1);
  const r = book.addLap([{ t: 0, fv: 2, ...feat(2) }, { t: 200, fv: 2, ...feat(4) }]);
  assert.equal(book.fv, 2);
  assert.equal(book.riders.length, 2);
  assert.ok(r.every((x) => x.isNew));
  assert.equal(bookFromJSON(bookToJSON(book)).fv, 2);
});

test('one rider crossing alone is the same rider every lap', () => {
  const book = new RiderBook();
  const ids = [1, 2, 3, 4].map((seed) => book.addLap([{ t: 0, ...feat(2, 0.15, seed * 31) }])[0]);
  assert.equal(book.riders.length, 1);
  assert.ok(ids.every((r) => r.rider === 'r1'));
  assert.ok(ids.slice(1).every((r) => r.sure));
  // A second, different rider joining later is still told apart.
  const r = book.addLap([{ t: 0, ...feat(2, 0.15, 500) }, { t: 300, ...feat(6, 0.15, 501) }]);
  assert.deepEqual(r.map((x) => x.rider), ['r1', 'r2']);
});

// A rider by kit: jersey colour j, legs l, bike b (one strong bin per region), re-ID vector from the jersey.
function kit(j, l, b, seed = 1, noise = 0.1) {
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647 - 0.5) * noise;
  const col = new Array(486).fill(0).map(() => Math.abs(rnd()));
  col[j * 7] += 1; col[162 + l * 5] += 1; col[324 + b * 3] += 1;
  const emb = new Array(512).fill(0).map(() => rnd());
  emb[j * 11] += 1;
  return { col, emb, fv: 2 };
}
const group = (j, l, b, n, seed) => ({ crossings: Array.from({ length: n }, (_, i) => kit(j, l, b, seed + i * 7)) });

test('profiles keep several looks: another jersey on the same bike is the same rider', () => {
  const book = new RiderBook();
  // Day 1: three riders.
  const d1 = book.nameRiders([group(1, 1, 1, 10, 3), group(2, 2, 2, 10, 50), group(3, 3, 3, 10, 90)], 2, 'day1');
  assert.ok(d1.every((x) => x.isNew && x.id));
  book.rename(d1[0].id, 'Yura');
  // Day 2: Yura in another jersey (same legs and bike), the others as before.
  const d2 = book.nameRiders([group(2, 2, 2, 10, 200), group(6, 1, 1, 10, 300), group(3, 3, 3, 10, 400)], 2, 'day2');
  assert.deepEqual(d2.map((x) => x.id), [d1[1].id, d1[0].id, d1[2].id]);
  assert.equal(d2[1].newLook, true, 'a new look for Yura');
  assert.equal(book.byId(d1[0].id).looks.length, 2);
  assert.equal(d2[0].newLook, false);
  // Day 3: back in the first jersey: his first look, no third one.
  const d3 = book.nameRiders([group(1, 1, 1, 10, 500)], 2, 'day3');
  assert.equal(d3[0].id, d1[0].id);
  assert.equal(d3[0].sure, true);
  assert.equal(book.byId(d1[0].id).looks.length, 2);
  // Seen too little to keep: no name, nothing kept.
  const few = book.nameRiders([group(8, 8, 8, 2, 600)], 2, 'day4');
  assert.equal(few[0].id, null);
  assert.equal(book.riders.length, 3);
  // Looks survive a round trip through JSON; books from before looks load as one look.
  const back = bookFromJSON(JSON.parse(JSON.stringify(bookToJSON(book))));
  assert.equal(back.byId(d1[0].id).looks.length, 2);
  assert.ok(back.byId(d1[0].id).looks.some((l) => l.samples[0].from === 'day2'));
  const one = [{ col: kit(1, 1, 1).col, emb: null, sure: true }];
  const old = bookFromJSON({ v: 1, nextId: 4, fv: 2, riders: [{ id: 'r1', name: 'A', samples: one }, { id: 'r2', name: 'B', samples: [] }, { id: 'r3', name: 'Rider 3', samples: one }] });
  assert.equal(old.riders.length, 1, 'empty and one-crossing unnamed riders are dropped');
  assert.equal(old.byId('r1').looks.length, 1);
});

test('a session matches riders within itself, then takes the kept names', () => {
  // Kept from before: rider r1 in kit 1.
  const book = keepAll();
  book.nameRiders([group(1, 1, 1, 10, 3)], 1);
  book.rename('r1', 'Olena');
  const run = new RiderRun(line, book);
  run.sessionId = 's1';
  run.addCrossing(0, 1000);
  run.addCrossing(1, 26000);
  run.addFrames([...pass(1, 1000), ...pass(4, 1200)]);
  run.addFrames([...pass(4, 26000, { seed: 50 }), ...pass(1, 26200, { seed: 60 })]);
  run.finishAll();
  // During the session the ids are the session's own.
  assert.ok(run.window(1).crossings.every((c) => c.rider.startsWith('s')));
  const sum = run.summary([0, 1]);
  assert.deepEqual(sum.riders.map((r) => r.name).sort(), ['Olena', 'Rider 2']);
  const olena = sum.riders.find((r) => r.name === 'Olena');
  assert.equal(sum.laps[0].leader, olena.id);
  assert.notEqual(sum.laps[1].leader, olena.id);
});

test('reassignSaved moves a session rider to another kept rider and the book follows', () => {
  const book = new RiderBook();
  const [a, b] = book.nameRiders([group(1, 1, 1, 10, 3), group(2, 2, 2, 10, 50)], 2, 'day1');
  // Day 2: a rider (kit 5, bike 2) got A's name as a guess; really B in other kit.
  const g = group(5, 2, 2, 8, 700);
  const saved = {
    v: 1, riders: [{ id: a.id, name: 'Rider 1', thumb: null, nameSure: false }],
    laps: { 1: { leader: a.id, sure: true, order: g.crossings.slice(0, 1).map((c) => ({ id: a.id, t: 0, sure: true, thumb: null, f: { col: Float32Array.from(c.col), emb: Float32Array.from(c.emb) } })) } },
  };
  book.byId(a.id).looks.push({ samples: [{ ...g.crossings[0], sure: false, from: 'day2' }], centroid: null });
  assert.equal(confirmSaved(saved, 'nope'), false);
  assert.equal(reassignSaved(saved, book, a.id, b.id, 'day2'), b.id);
  assert.equal(saved.laps[1].leader, b.id);
  assert.deepEqual(saved.riders.map((r) => r.id), [b.id]);
  assert.equal(book.byId(a.id).looks.length, 1, 'what day 2 taught A is gone');
  assert.equal(book.byId(b.id).looks.length, 2, 'B has a new look');
  // A guessed name that is right.
  saved.riders[0].nameSure = false;
  assert.equal(confirmSaved(saved, b.id), true);
  assert.equal(saved.riders[0].nameSure, undefined);
  // Someone new.
  const nid = reassignSaved(saved, book, b.id, null, 'day2');
  assert.ok(nid && nid !== a.id && nid !== b.id && book.byId(nid));
});

test('syncSaved shows book renames and merges in a saved session', () => {
  const look = { samples: [{ col: [1], emb: null, sure: true }], centroid: null };
  const book = new RiderBook();
  book.riders = [{ id: 'r1', name: 'Rider 20', thumb: null, looks: [look] }, { id: 'r2', name: 'Bob', thumb: null, looks: [look] }];
  const S = () => ({
    riders: [{ id: 'r1', name: 'Rider 20' }, { id: 'r2', name: 'Rider 2' }, { id: 'r9', name: 'Gone' }],
    laps: { 1: { leader: 'r2', sure: true, order: [{ id: 'r2' }, { id: 'r1' }] } },
  });
  book.rename('r1', 'Андрійчик');
  const s = S();
  assert.equal(syncSaved(s, book), true);
  assert.deepEqual(s.riders.map((r) => r.name), ['Андрійчик', 'Bob', 'Gone']);
  assert.equal(syncSaved(s, book), false);
  book.merge('r1', 'r2');
  const s2 = S();
  syncSaved(s2, book);
  assert.equal(s2.riders.length, 2);
  assert.equal(s2.riders[1].id, 'r9');
  assert.equal(s2.laps[1].leader, 'r1');
  assert.deepEqual(ridersPayload(s2, [1]).laps[1].order, ['r1', 'r1']);
  const again = bookFromJSON(bookToJSON(book));
  assert.equal(again.aliases.r2, 'r1');
});

test('review controls: pick a lap leader, leave it blank, split a rider, drop a non-rider', () => {
  const run = new RiderRun(line, keepAll());
  run.addCrossing(0, 1000);
  run.addCrossing(1, 26000);
  run.addCrossing(2, 51000);
  run.addFrames([...pass(0, 1000), ...pass(1, 1200), ...pass(2, 1400)]);
  run.addFrames([...pass(0, 26000, { seed: 50 }), ...pass(1, 26200, { seed: 60 }), ...pass(2, 26400, { seed: 70 })]);
  run.addFrames([...pass(0, 51000, { seed: 80 }), ...pass(1, 51200, { seed: 90 }), ...pass(2, 51400, { seed: 95 })]);
  run.finishAll();
  const saved = structuredClone(run.summary([0, 1, 2]));
  const book = run.book;
  const [a, b, c] = saved.laps[1].order.map((o) => o.id);
  assert.equal(saved.laps[1].leader, a);
  // The second rider across really led lap 1 (the first was a wheel ahead from the group behind).
  assert.equal(setLeaderSaved(saved, 1, 1), true);
  assert.equal(saved.laps[1].leader, b);
  assert.equal(leaderIndex(saved, 1), 1);
  assert.equal(setLeaderSaved(saved, 1, 1), false, 'already so');
  // Fixing another crossing of that lap keeps the leader picked by hand.
  correctSaved(saved, book, 1, 2, a);
  assert.equal(saved.laps[1].leader, b);
  // Unless the picked one turns out not to be a rider.
  correctSaved(saved, book, 1, 1, IGNORED);
  assert.equal(saved.laps[1].leader, a);
  assert.equal(saved.laps[1].leadAt, undefined);
  // Don't know who led lap 2.
  assert.equal(setLeaderSaved(saved, 2, null), true);
  assert.equal(saved.laps[2].leader, null);
  assert.equal(unsureLeaders(saved, [0, 1, 2]) <= 1, true);
  correctSaved(saved, book, 2, 0, b);
  assert.equal(saved.laps[2].leader, null, 'stays blank');
  setLeaderSaved(saved, 2, 0);
  assert.equal(saved.laps[2].leader, b);
  // Split: c's crossings in laps 0 and 2 are someone new (one rider for both).
  const before = book.sampleCount(c);
  const nid = moveSaved(saved, book, [{ key: 0, i: 2 }, { key: 2, i: 2 }], null);
  assert.ok(nid && ![a, b, c].includes(nid));
  assert.equal(saved.laps[0].order[2].id, nid);
  assert.equal(saved.laps[2].order[2].id, nid);
  assert.ok(book.byId(nid));
  assert.ok(book.sampleCount(c) < before, 'c forgot the crossings moved away');
  assert.equal(moveSaved(saved, book, [{ key: 9, i: 0 }], a), null);
  // Not a rider: every crossing of a goes, and the laps a led go to the next across.
  assert.equal(ignoreRiderSaved(saved, book, a, 'day1'), true);
  for (const l of Object.values(saved.laps)) assert.ok(!l.order.some((o) => o.id === a));
  assert.ok(!saved.riders.some((r) => r.id === a));
  assert.notEqual(saved.laps[1].leader, a);
  assert.equal(ignoreRiderSaved(saved, book, a, 'day1'), false);
  assert.ok(!JSON.stringify(ridersPayload(saved, [0, 1, 2])).includes(`"${a}"`));
});

test('rider profile: looks merge, move, forget, lose pictures, and find their pictures in sessions', () => {
  const book = new RiderBook();
  const [a, b] = book.nameRiders([group(1, 1, 1, 10, 3), group(2, 2, 2, 10, 50)], 2, 'day1');
  // Day 2: A again in the same kit, seen as a second look (as if not alike enough then), and in a new kit.
  const A = book.byId(a.id);
  const same = group(1, 1, 1, 6, 900).crossings.map((c, i) => ({ ...c, thumb: `T${i}`, sure: false, from: 'day2' }));
  A.looks.push({ samples: same.map(({ col, emb, sure, from }) => ({ col, emb, sure, from })), centroid: null, thumb: 'T0' });
  A.looks.push({ samples: group(7, 7, 7, 4, 990).crossings.map(({ col, emb }) => ({ col, emb, sure: false, from: 'day2' })), centroid: null });
  // Its pictures, from a saved session that kept the crossings' features.
  const s2 = { id: 'day2', startedAt: Date.parse('2026-12-08T07:00:00Z'), riders: { riders: [{ id: a.id }], laps: { 1: { leader: a.id, order: same.map((c, i) => ({ id: a.id, thumb: `T${i}`, f: { col: Float32Array.from(c.col), emb: null } })) } } } };
  const pics = lookPictures(book, a.id, [s2]);
  assert.equal(pics.length, 3);
  assert.equal(pics[1].pics.length, 6);
  assert.equal(pics[1].missing, 0);
  assert.equal(pics[0].pics.length, 0);
  assert.equal(pics[2].days.length, 1, 'day from the samples\' session tag');
  // Merge the two alike looks; the merged look keeps at most maxSamples.
  assert.equal(book.mergeLooks(a.id, [0, 1]), true);
  assert.equal(A.looks.length, 2);
  assert.ok(A.looks[0].samples.length <= book.tuning.maxSamples);
  assert.equal(A.looks[0].thumb, 'T0');
  assert.equal(book.mergeLooks(a.id, [0]), false);
  // Name a look; remove a wrong picture.
  A.looks[1].name = 'yellow bike';
  const n = A.looks[1].samples.length;
  assert.equal(book.removeSamples(a.id, 1, [0]), true);
  assert.equal(A.looks[1].samples.length, n - 1);
  assert.equal(book.removeSamples(a.id, 1, A.looks[1].samples.map((_, i) => i)), false, 'a look keeps one');
  // The kit-7 look was someone else: a new rider.
  const c = book.moveLooks(a.id, [1], null);
  assert.ok(c && c.id !== a.id && c.id !== b.id);
  assert.equal(c.looks[0].name, 'yellow bike');
  assert.equal(A.looks.length, 1);
  // Forget: never the last look.
  assert.equal(book.forgetLooks(a.id, [0]), false);
  // All of c's looks to B is a merge (saved sessions follow by alias).
  assert.equal(book.moveLooks(c.id, [0], b.id).id, b.id);
  assert.equal(book.byId(c.id), null);
  assert.equal(book.aliases[c.id], b.id);
  assert.equal(book.forgetLooks(b.id, [1]), true);
  assert.equal(book.setPicture(b.id, 'P'), true);
  // Names and pictures of looks are kept.
  book.byId(b.id).looks[0].name = 'red';
  const again = bookFromJSON(bookToJSON(book));
  assert.equal(again.byId(b.id).looks[0].name, 'red');
  assert.equal(again.byId(a.id).looks[0].thumb, 'T0');
});

test('rider profile: pictures in one look move to a new look, another look or another rider', () => {
  const book = new RiderBook();
  const [a, b] = book.nameRiders([group(1, 1, 1, 10, 3), group(2, 2, 2, 10, 50)], 2, 'day1');
  const A = book.byId(a.id);
  // Two kits ended up in one look: samples 0-2 are kit 5.
  A.looks[0].samples.unshift(...group(5, 5, 5, 3, 700).crossings.map(({ col, emb }) => ({ col, emb, sure: false })));
  const n = A.looks[0].samples.length;
  assert.equal(book.moveSamples(a.id, 0, A.looks[0].samples.map((_, i) => i), null), null, 'a look keeps one');
  const to = book.moveSamples(a.id, 0, [0, 1, 2], null, 'K5');
  assert.deepEqual(to, { rider: a.id, look: 1 });
  assert.equal(A.looks[0].samples.length, n - 3);
  assert.equal(A.looks[1].samples.length, 3);
  assert.equal(A.looks[1].thumb, 'K5');
  // One of them back into look 1, then two to B (kit 5 is not like B's look: a new look of B).
  assert.deepEqual(book.moveSamples(a.id, 1, [0], { look: 0 }), { rider: a.id, look: 0 });
  const B = book.byId(b.id);
  assert.deepEqual(book.moveSamples(a.id, 1, [0], { rider: b.id }), { rider: b.id, look: 1 });
  assert.equal(B.looks.length, 2);
  // To someone new.
  book.moveSamples(a.id, 0, [0], { rider: null }, 'N');
  const c = book.riders[book.riders.length - 1];
  assert.ok(c.id !== a.id && c.id !== b.id && c.looks[0].samples.length === 1 && c.thumb === 'N');
  assert.equal(book.moveSamples(a.id, 0, [0], { rider: a.id }), null);
});

test('same person as: the likeliest kept riders come first', () => {
  const book = new RiderBook();
  const [a, b, c] = book.nameRiders([group(1, 1, 1, 10, 3), group(2, 2, 2, 10, 50), group(3, 3, 3, 10, 90)], 2, 'day1');
  // A session rider s9 who is really b (same kit), with features kept.
  const order = group(2, 2, 2, 4, 700).crossings.map((x) => ({ id: 's9', f: { col: Float32Array.from(x.col), emb: null } }));
  const R = { riders: [{ id: 's9', name: 'Rider 9' }], laps: { 1: { leader: 's9', order } } };
  const got = likelyRiders(book, 's9', R, { min: -1 });
  assert.equal(got[0].id, b.id);
  assert.ok(got[0].sim > got[1].sim);
  // A kept rider judged by their own looks: never themselves.
  assert.ok(!likelyRiders(book, a.id, null, { min: -1 }).some((x) => x.id === a.id));
  assert.deepEqual(likelyRiders(new RiderBook(), 's9', R), [], 'no centre yet: no guess');
  assert.ok(c);
});

// ---------- kits and bikes ----------

test('a known bike under a new kit names the rider and asks about the kit', () => {
  const book = new RiderBook();
  const [y, o] = book.nameRiders([group(1, 1, 1, 10, 3), group(2, 2, 2, 10, 50), group(3, 3, 3, 10, 90)], 2, 'day1');
  assert.ok(Object.values(book.gear).every((g) => g.ok), 'a new rider\'s first kit and bike need no question');
  // Day 2: Y in a kit (jersey and legs) never seen, on the same bike; O as before.
  const [y2, o2] = book.nameRiders([group(8, 8, 1, 10, 200), group(2, 2, 2, 10, 300)], 2, 'day2');
  assert.equal(y2.id, y.id);
  assert.equal(y2.sure, false);
  assert.equal(y2.ask.kind, 'kit');
  assert.equal(book.gear[y2.ask.gear].ok, false);
  assert.deepEqual([o2.id, o2.sure, o2.ask], [o.id, true, null]);
  const Y = book.byId(y.id);
  assert.equal(book.gearOf(Y, 'kit').length, 2);
  assert.equal(book.gearOf(Y, 'bike').length, 1, 'still one bike');
  // Not answered: it asks again. Confirmed: it does not.
  assert.equal(book.nameRiders([group(8, 8, 1, 10, 400)], 2, 'day3')[0].ask.kind, 'kit');
  const saved = { v: 1, riders: [{ id: y.id, name: 'Y', nameSure: false, ask: y2.ask }], laps: {} };
  assert.equal(confirmSaved(saved, y.id, book), true);
  assert.equal(saved.riders[0].ask, undefined);
  const again = book.nameRiders([group(8, 8, 1, 10, 500)], 2, 'day4')[0];
  assert.deepEqual([again.id, again.sure, again.ask], [y.id, true, null]);
});

test('a kit of one rider only on a new bike names them; bikes everyone rides name nobody', () => {
  const book = new RiderBook();
  const [a, b] = book.nameRiders([group(1, 1, 9, 10, 3), group(2, 2, 9, 10, 50), group(3, 3, 3, 10, 90)], 2, 'day1');
  const [x, y] = book.nameRiders([group(1, 1, 6, 10, 200), group(8, 8, 9, 10, 300)], 2, 'day2');
  assert.deepEqual([x.id, x.ask.kind], [a.id, 'bike']);
  assert.ok(y.isNew && y.id !== a.id && y.id !== b.id, 'the bike of two riders under an unknown kit is someone new');
});

test('two kits and two bikes seen apart are known together', () => {
  const book = new RiderBook();
  const [a] = book.nameRiders([group(1, 1, 1, 10, 3), group(2, 2, 2, 10, 50)], 2, 'day1');
  const A = book.byId(a.id);
  for (const c of group(5, 5, 6, 10, 90).crossings) book.learn(A, c, true, A.looks[1] || book.addLook(A));
  const [r] = book.nameRiders([group(1, 1, 6, 10, 300)], 2, 'day2');
  assert.deepEqual([r.id, r.ask, r.newLook], [a.id, null, true]);
  assert.equal(Object.keys(book.gear).length, 6, 'no new kit or bike');
});

test('club gear: the bike tells riders in club kit apart, club kit on a club bike is unknown', () => {
  const book = new RiderBook();
  const [a, b, c] = book.nameRiders([group(1, 1, 1, 10, 3), group(1, 1, 2, 10, 50), group(4, 4, 7, 8, 90)], 2, 'day1');
  const kitOf = (id) => book.byId(id).looks[0].kit, bikeOf = (id) => book.byId(id).looks[0].bike;
  assert.notEqual(kitOf(a.id), kitOf(b.id));
  // The kit of A is the club's; B's becomes it when B is next learnt, so point B at it as the Riders page will.
  const club = kitOf(a.id);
  book.gear[club].name = 'Club kit 2026';
  assert.equal(book.setClub(club, true), true);
  book.byId(b.id).looks[0].kit = club;
  book.setClub(bikeOf(c.id), true);
  book.gear[bikeOf(c.id)].name = 'Club bike 3';
  const [b2, a2] = book.nameRiders([group(1, 1, 2, 10, 200), group(1, 1, 1, 10, 300)], 2, 'day2');
  assert.deepEqual([a2.id, a2.ask, b2.id, b2.ask], [a.id, null, b.id, null]);
  // Club kit on the club bike: nobody we can name, and nothing is learnt.
  const n = book.riders.length;
  const [who] = book.nameRiders([group(1, 1, 7, 10, 400)], 2, 'day3');
  assert.equal(who.id, null);
  assert.deepEqual(who.ask, { kind: 'who', kit: club, bike: bikeOf(c.id), maybe: [c.id] });
  assert.equal(book.riders.length, n);
  // Club kit on a bike never seen: someone new, in the club kit.
  const [d] = book.nameRiders([group(1, 1, 9, 10, 500)], 2, 'day4');
  assert.ok(d.isNew && d.id);
  assert.equal(kitOf(d.id), club);
  // No longer the club's: each rider keeps their own copy.
  book.setClub(club, false);
  assert.equal(new Set([a.id, b.id, d.id].map(kitOf)).size, 3);
  assert.equal(book.gear[kitOf(b.id)].name, 'Club kit 2026');
});

test('kits nobody confirmed go after a few sessions unseen, confirmed ones stay', () => {
  const book = new RiderBook();
  const [a] = book.nameRiders([group(1, 1, 1, 10, 3), group(2, 2, 2, 10, 50)], 2, 'day1');
  book.nameRiders([group(8, 8, 1, 10, 200)], 2, 'day2');
  assert.equal(book.byId(a.id).looks.length, 2);
  for (let i = 0; i < 5; i++) book.nameRiders([group(1, 1, 1, 10, 1000 + i * 50)], 2, `later${i}`);
  assert.equal(book.byId(a.id).looks.length, 1);
  assert.equal(book.gearOf(book.byId(a.id), 'kit').length, 1);
  assert.equal(book.riders.length, 2, 'a rider not seen for long stays');
  // More than eight confirmed kits are fine.
  const A = book.byId(a.id);
  for (let i = 0; i < 12; i++) book.addLook(A).samples.push(kit(3, 3, 3));
  book.nameRiders([group(1, 1, 1, 10, 3000)], 2, 'last');
  assert.equal(A.looks.length, 13);
});

test('a book kept before kits and bikes were apart is converted', () => {
  const s = (...k) => ({ ...kit(...k), sure: true });
  const col = (i) => new Array(486).fill(0).map((_, j) => (j === i ? 0.3 : 0.05));
  const old = { v: 1, nextId: 3, fv: 2, centre: { col: col(0), emb: null, n: 40 }, riders: [
    { id: 'r1', name: 'Yura', thumb: null, looks: [{ samples: [s(1, 1, 1)] }, { name: 'white', samples: [s(4, 4, 1)] }, { samples: [s(1, 1, 5)] }] },
    { id: 'r2', name: 'Oleh', thumb: null, looks: [{ samples: [s(1, 1, 1)] }] },
  ] };
  const book = bookFromJSON(old);
  const Y = book.byId('r1');
  assert.equal(book.gearOf(Y, 'kit').length, 2);
  assert.equal(book.gearOf(Y, 'bike').length, 2);
  assert.equal(Y.looks[0].bike, Y.looks[1].bike);
  assert.equal(Y.looks[0].kit, Y.looks[2].kit);
  assert.equal(Y.looks[1].name, 'white');
  assert.ok(Object.values(book.gear).every((g) => g.ok), 'converted gear counts as confirmed');
  assert.ok(!book.gearOf(book.byId('r2'), 'kit').some((id) => book.gearOf(Y, 'kit').includes(id)), 'riders do not share gear unless it is the club\'s');
  // Kept as compact text, back the same.
  const j = JSON.stringify(bookToJSON(book)), again = bookFromJSON(JSON.parse(j));
  assert.equal(JSON.stringify(bookToJSON(again)), j);
  again.byId('r1').looks[0].samples[0].col.forEach((v, i) => assert.ok(Math.abs(v - Y.looks[0].samples[0].col[i]) < 0.0006));
  again.byId('r1').looks[0].samples[0].emb.forEach((v, i) => assert.ok(Math.abs(v - Y.looks[0].samples[0].emb[i]) < 0.0006));
  assert.ok(j.length < 0.5 * JSON.stringify(old).length);
});

test('the review asks about new kits, guessed names and club gear, until answered', () => {
  const book = new RiderBook();
  const [a, c] = book.nameRiders([group(1, 1, 1, 10, 3), group(4, 4, 7, 8, 90)], 2, 'day1');
  const [n] = book.nameRiders([group(5, 5, 1, 10, 200)], 2, 'day2');
  assert.deepEqual([n.id, n.ask.kind], [a.id, 'kit']);
  const gear = n.ask.gear, first = book.byId(a.id).looks[0].kit;
  const who = { kind: 'who', kit: first, bike: book.byId(c.id).looks[0].bike, maybe: [c.id, 'gone'] };
  const R = { laps: {}, riders: [{ id: a.id, name: 'A', nameSure: false, ask: n.ask }, { id: c.id, name: 'C', nameSure: false }, { id: 'x1', name: 'Unknown', ask: who }, { id: 'r99', name: 'Sure' }] };
  assert.deepEqual(checksOf(R, book), [{ id: a.id, ask: n.ask }, { id: c.id, ask: { kind: 'name' } }, { id: 'x1', ask: { ...who, maybe: [c.id] } }]);
  assert.deepEqual(checksOf(null, book), []);
  // "Same as a kit": the new kit was the old one after all, on the same bike, so one look is left.
  assert.equal(sameGearSaved(R, book, a.id, 'k99'), false);
  assert.equal(sameGearSaved(R, book, a.id, first), true);
  assert.deepEqual([book.byId(a.id).looks.length, book.gear[gear], book.gear[first].ok], [1, undefined, true]);
  assert.deepEqual(checksOf(R, book).map((x) => x.id), [c.id, 'x1']);
  // A kit confirmed elsewhere (another session, the Riders page) is not asked about again.
  const [m] = book.nameRiders([group(6, 6, 1, 10, 300)], 2, 'day3');
  const S = { laps: {}, riders: [{ id: m.id, name: 'A', nameSure: false, ask: m.ask }] };
  assert.equal(checksOf(S, book).length, 1);
  book.confirmGear(m.ask.gear);
  assert.equal(checksOf(S, book).length, 0);
});

test('looks moved to another rider take their own copy of the kit and bike', () => {
  const book = new RiderBook();
  const [a, b] = book.nameRiders([group(1, 1, 1, 10, 3), group(2, 2, 2, 10, 50)], 2, 'day1');
  book.nameRiders([group(8, 8, 1, 10, 200)], 2, 'day2');
  book.moveLooks(a.id, [1], b.id);
  book.tidyGear();
  const A = book.byId(a.id), B = book.byId(b.id);
  assert.equal(B.looks.length, 2);
  assert.ok(!B.looks.some((l) => l.kit === A.looks[0].kit || l.bike === A.looks[0].bike));
  // Merging the two back: the bike they have alike is one again.
  book.merge(a.id, b.id);
  book.tidyGear();
  assert.equal(book.gearOf(book.byId(a.id), 'bike').length, 2);
});

// Two riders in the same black kit on the same blue bike, one on thin spokes, one on five thick ones.
const spokes = (i) => 0.02 + (i % 4) * 0.03, five = (i) => 0.4 + (i % 4) * 0.04;
const twin = (n, wheel, seed) => Array.from({ length: n }, (_, i) => ({ ...kit(1, 1, 1, seed + i * 7), wheel: wheel(i) }));

test('like riders on like bikes with other wheels are two riders in a session', () => {
  const run = new RiderRun(line, new RiderBook());
  const a = twin(12, spokes, 5), b = twin(12, five, 900);
  // Mostly in one lap together, so each lap has both; some laps have only one of them.
  for (let k = 0; k < 12; k++) {
    run.addCrossing(k, k * 30000);
    const cr = k % 4 === 3 ? [b[k]] : k % 4 === 2 ? [a[k]] : [a[k], b[k]];
    run.window(k).picked = cr.map((c, i) => ({ ...c, t: k * 30000 + i * 200, fv: 2 }));
  }
  run.finishAll();
  const keys = Array.from({ length: 12 }, (_, k) => k), s = run.summary(keys);
  assert.equal(s.riders.length, 2);
  const of = new Map();
  for (const k of keys) for (const o of s.laps[k].order) {
    const kind = o.f.wheel > 0.25 ? 'five' : 'spokes';
    assert.equal(of.get(kind) ?? o.id, o.id, `lap ${k}`);
    of.set(kind, o.id);
  }
  assert.notEqual(of.get('five'), of.get('spokes'));
});

test('a kept rider is not named by a like rider on other wheels, nor without them', () => {
  const book = new RiderBook();
  const [a] = book.nameRiders([{ crossings: twin(10, spokes, 5) }], 2, 'd1');
  // Both ride: the one on spokes keeps the name.
  const both = book.nameRiders([{ crossings: twin(10, five, 900) }, { crossings: twin(10, spokes, 300) }], 2, 'd2');
  assert.equal(both[1].id, a.id);
  assert.ok(both[0].isNew);
  // From then on each is found alone.
  const back = bookFromJSON(JSON.parse(JSON.stringify(bookToJSON(book))));
  assert.equal(back.nameRiders([{ crossings: twin(8, five, 77) }], 2, 'd3')[0].id, both[0].id);
  assert.equal(back.nameRiders([{ crossings: twin(8, spokes, 78) }], 2, 'd4')[0].id, a.id);
  // Wheels not seen: as before wheels were measured.
  assert.ok(back.nameRiders([{ crossings: twin(8, () => null, 79) }], 2, 'd5')[0].id);
});

test('two riders kept as one are found by the wheels and split, with their rides', () => {
  const book = new RiderBook();
  const strip = (cs) => cs.map(({ wheel, ...c }, i) => ({ ...c, thumb: `${wheel > 0.25 ? 'five' : 'thin'}${i}` }));
  const days = [['d1', strip(twin(8, spokes, 5))], ['d2', strip(twin(12, five, 900))]];
  const id = book.nameRiders([{ crossings: days[0][1] }], 2, 'd1')[0].id;
  assert.equal(book.nameRiders([{ crossings: days[1][1] }], 2, 'd2')[0].id, id); // no wheels known: one rider
  assert.equal(book.mixedWheels(id), null);
  const sessions = days.map(([sid, cs], d) => ({ id: sid, startedAt: d + 1, riders: { riders: [{ id, name: 'Rider 1', thumb: null }], laps: Object.fromEntries(cs.map((c, k) => [k, { leader: id, sure: true, order: [{ id, t: 0, sure: true, thumb: c.thumb, f: { col: Float32Array.from(c.col), emb: null } }] }])) } }));
  const todo = wheelsToMeasure(book, sessions);
  assert.equal(todo.length, book.sampleCount(id));
  todo.forEach((x, i) => { x.sample.wheel = x.thumb.startsWith('five') ? five(i) : spokes(i); });
  assert.equal(wheelsToMeasure(book, sessions).length, 0);

  const mixed = book.mixedWheels(id);
  assert.ok(mixed.picks.every((p) => p.from === 'd2'));
  const to = book.movePictures(id, mixed.picks, { rider: null });
  assert.notEqual(to, id);
  assert.equal(book.mixedWheels(id), null);
  assert.equal(syncRides(sessions[1].riders, book, 'd2'), true);
  assert.equal(syncRides(sessions[0].riders, book, 'd1'), false);
  assert.equal(sessions[1].riders.laps[0].leader, to);
  assert.deepEqual(sessions[1].riders.riders.map((r) => r.id), [to]);
  assert.equal(book.nameRiders([{ crossings: twin(8, five, 50) }], 2, 'd3')[0].id, to);
});

test('one bike with its wheels changed is not asked about again', () => {
  const book = new RiderBook();
  const r = book.addRider(twin(1, spokes, 5)[0]);
  book.updateCentre(twin(5, spokes, 5));
  for (const c of [...twin(5, spokes, 40), ...twin(5, five, 60)]) book.learn(r, c, true, r.looks[0]);
  const { bike } = book.mixedWheels(r.id);
  assert.equal(book.setAnyWheels(bike), true);
  assert.equal(book.mixedWheels(r.id), null);
  assert.equal(bookFromJSON(JSON.parse(JSON.stringify(bookToJSON(book)))).mixedWheels(r.id), null);
});

// A saved session: per lap, who crossed ([kit, label, seed]), in order.
function savedWith(id, laps) {
  return { id, startedAt: 1, riders: { riders: [...new Set(laps.flat().map((x) => x[1]))].map((r) => ({ id: r, name: r, thumb: null })),
    laps: Object.fromEntries(laps.map((l, k) => [k, { leader: l[0][1], sure: true, order: l.map(([c, r], t) => ({ id: r, t, sure: true, thumb: 'x', f: { col: Float32Array.from(c.col), emb: Float32Array.from(c.emb) } })) }])) } };
}
const ids = (s, i = 0) => Object.values(s.riders.laps).map((l) => l.order[i]?.id);

test('rides follow the pictures moved to another rider', () => {
  const book = new RiderBook();
  const white = group(1, 1, 5, 12, 10).crossings, dark = group(1, 1, 2, 12, 500).crossings, other = group(3, 3, 3, 12, 900).crossings;
  const A = book.addRider(white[0], 'A');
  book.updateCentre([...white, ...dark, ...other]);
  for (const c of white.slice(1, 5)) book.learn(A, c, true, A.looks[0], 'd1');
  // Day 2 was someone on a dark bike, named A; four of its twelve crossings were learnt.
  const wrong = book.addLook(A);
  for (const c of dark.slice(0, 4)) book.learn(A, c, false, wrong, 'd2');
  const d1 = savedWith('d1', white.map((c) => [[c, 'r1']])), d2 = savedWith('d2', dark.map((c, i) => [[c, 'r1'], [other[i], 'r9']]));
  assert.equal(A.id, 'r1');
  assert.equal(syncRides(d2.riders, book, 'd2'), false); // nothing moved yet

  const to = book.movePictures('r1', [0, 1, 2, 3].map((sample) => ({ look: 1, sample })), { rider: null });
  assert.equal(syncRides(d1.riders, book, 'd1'), false);
  assert.equal(syncRides(d2.riders, book, 'd2'), true);
  assert.deepEqual(new Set(ids(d2)), new Set([to]));                 // the whole ride, not only the four
  assert.deepEqual(new Set(ids(d2, 1)), new Set(['r9']));            // the others stay
  assert.ok(Object.values(d2.riders.laps).every((l) => l.leader === to));
  assert.deepEqual(d2.riders.riders.map((r) => r.id).sort(), [to, 'r9'].sort());
  assert.equal(syncRides(d2.riders, book, 'd2'), false);             // once is enough
});

test('kits, bikes and riders show pictures that are theirs after pictures moved', () => {
  const book = new RiderBook();
  const white = group(1, 1, 5, 6, 10).crossings.map((c, i) => ({ ...c, thumb: `white${i}` })), dark = group(1, 1, 2, 6, 500).crossings.map((c, i) => ({ ...c, thumb: `dark${i}` }));
  const A = book.addRider(dark[0]);
  A.looks[0].samples[0].from = 'd1';
  book.updateCentre([...white, ...dark]);
  for (const c of [...dark.slice(1, 3), ...white.slice(0, 4)]) book.learn(A, c, false, A.looks[0], 'd1');
  const s = savedWith('d1', [...dark, ...white].map((c) => [[c, 'r1']]));
  Object.values(s.riders.laps).forEach((l, i) => { l.order[0].thumb = [...dark, ...white][i].thumb; });
  assert.equal(A.thumb, 'dark0');
  assert.equal(refreshPictures(book, [s]), false); // all theirs
  const to = book.byId(book.movePictures('r1', [0, 1, 2].map((sample) => ({ look: 0, sample })), { rider: null }));
  assert.equal(syncRides(s.riders, book, 'd1'), true);
  assert.equal(refreshPictures(book, [s]), true);
  assert.match(book.gearThumb(A.looks[0].kit), /^white/);
  assert.match(book.gearThumb(A.looks[0].bike), /^white/);
  assert.match(A.thumb, /^white/);
  assert.match(book.gearThumb(to.looks[0].bike), /^dark/);
  assert.equal(refreshPictures(book, [s]), false);
  assert.equal(refreshPictures(book, []), false); // sessions deleted: what is there stays
});

test('a ride of two people taken for one is divided by the moved pictures', () => {
  const book = new RiderBook();
  const white = group(1, 1, 5, 10, 10).crossings, dark = group(1, 1, 2, 10, 500).crossings;
  const A = book.addRider(white[0], 'A');
  book.updateCentre([...white, ...dark]);
  for (const c of [...white.slice(1, 4), ...dark.slice(0, 3)]) book.learn(A, c, false, A.looks[0], 'd1');
  const B = book.addRider(group(3, 3, 3, 1, 900).crossings[0], 'B');
  const s = savedWith('d1', [...white.map((c) => [[c, 'r1']]), ...dark.map((c, i) => (i === 9 ? [[c, 'r1'], [group(3, 3, 3, 1, 901).crossings[0], B.id]] : [[c, 'r1']]))]);
  book.movePictures('r1', [4, 5, 6].map((sample) => ({ look: 0, sample })), { rider: B.id });
  assert.equal(syncRides(s.riders, book, 'd1'), true);
  assert.deepEqual(ids(s), [...white.map(() => 'r1'), ...dark.map((_, i) => (i === 9 ? 'r1' : B.id))]); // B is in the last lap already
});

test('removed pictures take their laps off the rider', () => {
  const mk = () => {
    const book = new RiderBook();
    const white = group(1, 1, 5, 12, 10).crossings, blue = group(4, 2, 3, 6, 500).crossings;
    const A = book.addRider(white[0], 'A');
    A.looks[0].samples[0].from = 'd1';
    book.updateCentre([...white, ...blue]);
    for (const c of white.slice(1, 5)) book.learn(A, c, true, A.looks[0], 'd1');
    return { book, white, blue, A };
  };
  // A whole ride of someone else, of which one picture was kept: all of it goes.
  const { book, white, blue, A } = mk();
  book.learn(A, blue[2], false, A.looks[0], 'd2');
  const d1 = savedWith('d1', white.map((c) => [[c, 'r1']])), d2 = savedWith('d2', blue.map((c, i) => [[c, 'r1'], [group(3, 3, 3, 1, 900 + i).crossings[0], 'r9']]));
  const gone = [A.looks[0].samples[5]];
  assert.equal(book.removePictures('r1', [{ look: 0, sample: 5 }]), true);
  assert.equal(detachPictures(d1.riders, book, 'r1', gone, 'd1'), false);
  assert.equal(detachPictures(d2.riders, book, 'r1', gone, 'd2'), true);
  const [x] = ids(d2);
  assert.deepEqual(new Set(ids(d2)), new Set([x]));
  assert.equal(book.byId(x), null); // of this session only, nobody the app looks for
  assert.ok(Object.values(d2.riders.laps).every((l) => l.leader === x && l.order[1].id === 'r9'));
  assert.deepEqual(d2.riders.riders.map((r) => r.id).sort(), ['r9', x].sort());
  assert.equal(syncRides(d2.riders, book, 'd2'), false); // and stays so

  // Two bad pictures removed one after the other from a ride that is theirs: only those laps, one nameless rider.
  const m = mk(), s = savedWith('d1', [...m.white, ...m.blue.slice(0, 2)].map((c) => [[c, 'r1']]));
  for (const c of m.blue.slice(0, 2)) m.book.learn(m.A, c, false, m.A.looks[0], 'd1');
  for (let i = 0; i < 2; i++) {
    const g = [m.A.looks[0].samples.at(-1)];
    m.book.removePictures('r1', [{ look: 0, sample: m.A.looks[0].samples.length - 1 }]);
    assert.equal(detachPictures(s.riders, m.book, 'r1', g, 'd1'), i === 0); // the first takes the other, just like it, along
  }
  assert.deepEqual(ids(s).slice(0, 12), m.white.map(() => 'r1'));
  assert.equal(ids(s)[12], ids(s)[13]);
  assert.notEqual(ids(s)[12], 'r1');
});
