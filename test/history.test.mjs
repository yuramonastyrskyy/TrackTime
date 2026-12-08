// Tests for the Sessions tab helpers (js/history.js) and riders merge/forget.
import test from 'node:test';
import assert from 'node:assert/strict';
import { sessionStats, lapBand, lapGroups, matchRecording, loneRecordings, videoAt, groupSessions, riderSeen } from '../js/history.js';
import { RiderBook } from '../js/riders.js';

const T0 = Date.UTC(2026, 11, 7, 6, 5);
function sess(id, created, laps, extra = {}) {
  let at = created + 20000;
  return {
    id, createdAt: created, startedAt: at, endedAt: null, plan: null, settings: {},
    laps: laps.map((ms, i) => { at += ms; return { lap: i + 1, ms, at }; }), ...extra,
  };
}

test('sessionStats: best, average, duration', () => {
  const s = sess('a', T0, [18000, 17000, 19000]);
  const st = sessionStats(s);
  assert.equal(st.count, 3);
  assert.equal(st.bestMs, 17000);
  assert.equal(st.avgMs, 18000);
  assert.equal(st.durationMs, 54000);
  assert.deepEqual(sessionStats(sess('b', T0, [])), { count: 0, bestMs: null, avgMs: null, durationMs: 0 });
});

test('lapBand: against the target and tolerance', () => {
  assert.equal(lapBand(17500, null), null);
  assert.equal(lapBand(17100, 17500), 'fast');
  assert.equal(lapBand(17700, 17500), 'ok');
  assert.equal(lapBand(18200, 17500), 'slow');
  assert.equal(lapBand(18400, 17500), 'veryslow');
  assert.equal(lapBand(17900, 17500, 500), 'ok');
});

test('lapGroups: blocks of a workout, one group otherwise', () => {
  const plain = sess('a', T0, [18000, 17000]);
  assert.deepEqual(lapGroups(plain).map((g) => [g.label, g.laps.length]), [[null, 2]]);
  const wk = sess('b', T0, [18000, 17000, 30000, 17500]);
  wk.workout = { ivs: [{ label: '2 laps at 17.5' }, { label: 'Rest', rest: true }, { label: '1 lap at 17.5' }] };
  [0, 0, 1, 2].forEach((iv, i) => { wk.laps[i].iv = iv; });
  const g = lapGroups(wk);
  assert.deepEqual(g.map((x) => [x.label, x.laps.length, x.rest]), [
    ['Block 1 · 2 laps at 17.5', 2, false], ['Block 2 · Rest', 1, true], ['Block 3 · 1 lap at 17.5', 1, false]]);
});

test('matchRecording: by id, else the recording running at Start', () => {
  const r1 = { id: 'rec-1', startedAt: new Date(T0 - 60000).toISOString(), endedAt: new Date(T0 + 600000).toISOString() };
  const r2 = { id: 'rec-2', startedAt: new Date(T0 + 3600000).toISOString(), endedAt: null };
  const recs = [r1, r2];
  assert.equal(matchRecording(sess('a', T0, [1]), recs), r1);
  assert.equal(matchRecording(sess('b', T0 + 3600500, [1]), recs), r2);
  assert.equal(matchRecording(sess('c', T0 - 3600000, [1]), recs), null);
  assert.equal(matchRecording(sess('d', T0 + 3600500, [1], { recId: 'rec-1' }), recs), r1);
  assert.deepEqual(loneRecordings([sess('a', T0, [1])], recs), [r2]);
});

test('videoAt: part and seconds of a crossing', () => {
  const rec = {
    parts: [{ n: 1, startMs: 0 }, { n: 2, startMs: 600000, file: 'x-part2.mp4' }],
    log: { events: [{ type: 'start', ms: 30000 }, { type: 'lap', lap: 1, ms: 48000 }, { type: 'lap', lap: 2, ms: 605500 }] },
  };
  assert.deepEqual(videoAt(rec, 0), { n: 1, sec: 30, file: null });
  assert.deepEqual(videoAt(rec, 1), { n: 1, sec: 48, file: null });
  assert.deepEqual(videoAt(rec, 2), { n: 2, sec: 5.5, file: 'x-part2.mp4' });
  assert.equal(videoAt(rec, 3), null);
  assert.equal(videoAt(null, 1), null);
});

test('groupSessions: this week, last week, then months', () => {
  const now = new Date(2026, 11, 9, 12).getTime(); // Wednesday
  const list = [new Date(2026, 11, 7, 8), new Date(2026, 11, 3, 8), new Date(2026, 10, 20, 8)]
    .map((d, i) => ({ id: String(i), createdAt: d.getTime(), startedAt: d.getTime() }));
  assert.deepEqual(groupSessions(list, now).map((g) => [g.label, g.items.length]),
    [['This week', 1], ['Last week', 1], ['November 2026', 1]]);
});

test('riderSeen: sessions per rider and the latest', () => {
  const a = { startedAt: 100, riders: { riders: [{ id: 'r1' }, { id: 'r2' }] } };
  const b = { startedAt: 200, riders: { riders: [{ id: 'r1' }] } };
  const m = riderSeen([a, b, { startedAt: 300, riders: null }]);
  assert.deepEqual(m.get('r1'), { sessions: 2, last: 200 });
  assert.deepEqual(m.get('r2'), { sessions: 1, last: 100 });
});

test('RiderBook.merge and forget', () => {
  const b = new RiderBook();
  const c = (v) => ({ col: [v, 1 - v, 0.5, 0.2, 0.1, 0.3, 0.4, 0.6, 0.9], emb: null, thumb: null });
  b.centre = { col: c(0.5).col, emb: null, n: 1 };
  const r1 = b.addRider(c(0.1), 'Olena');
  const r2 = b.addRider(c(0.9), 'Olena 2');
  for (let i = 0; i < 12; i++) b.learn(r2, c(0.8), false);
  assert.equal(b.merge(r1.id, r2.id), true);
  assert.equal(b.riders.length, 1);
  assert.equal(b.riders[0].looks.length, 2, 'both looks are kept');
  assert.ok(b.riders[0].looks[0].samples.some((s) => s.sure && s.col[0] === 0.1), 'the first look stays');
  assert.equal(b.merge(r1.id, 'nope'), false);
  assert.equal(b.forget(r1.id), true);
  assert.equal(b.riders.length, 0);
});
