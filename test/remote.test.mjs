// Coach remote (js/remoteProto.js, js/remote.js): pairing, signed commands,
// remembered phones, lap catch-up. The relays are replaced by an in-memory hub.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  newCode, PAIR_ALPHABET, cleanCode, codeFromHash, pairKeys, sharedKey, signCommand, verifyCommand,
  loadHostBook, loadClientBook, remember, forget, packLaps, unpackLaps, lapsKey, wantsLaps, foldState, hostNow, settle,
  CMD_TIMEOUT_MS, STALE_MS,
} from '../js/remoteProto.js';
import { RemoteHost, RemoteClient } from '../js/remote.js';

const memStore = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }; };
class Hub { constructor() { this.buses = []; this.log = []; } }
class FakeBus {
  constructor(hub) { this.hub = hub; this.topics = new Set(); hub.buses.push(this); this.onMessage = null; }
  start() {} stop() {}
  get up() { return 2; }
  subscribe(t) { this.topics.add(t); }
  unsubscribe(t) { this.topics.delete(t); }
  publish(topic, msg) {
    const copy = JSON.parse(JSON.stringify(msg));
    this.hub.log.push({ topic, msg: copy });
    for (const b of this.hub.buses) if (b.topics.has(topic)) queueMicrotask(() => b.onMessage?.(topic, JSON.parse(JSON.stringify(copy))));
    return 2;
  }
}
const settleAll = () => new Promise((r) => setTimeout(r, 30));

function pairOfPhones({ onCommand = async () => ({ ok: true }) } = {}) {
  const hub = new Hub();
  const hb = new FakeBus(hub), cb = new FakeBus(hub);
  const done = [];
  const commands = [];
  const host = new RemoteHost({
    store: memStore(), bus: hb,
    getState: () => ({ mode: 'setup', now: 1000, lk: '0:0', laps: [] }),
    onCommand: async (cmd, r) => { commands.push({ type: cmd.type, args: cmd.args, from: r.name }); return onCommand(cmd, r); },
  });
  hb.onMessage = (t, m) => host.onMessage(t, m);
  const client = new RemoteClient({ store: memStore(), bus: cb, onDone: (d) => done.push(d) });
  cb.onMessage = (t, m) => client.onMessage(t, m);
  return { hub, host, client, commands, done };
}

test('pairing codes use only easy letters; QR hash gives the code back', () => {
  for (let i = 0; i < 50; i++) {
    const c = newCode();
    assert.equal(c.length, 6);
    assert.ok([...c].every((ch) => PAIR_ALPHABET.includes(ch)));
  }
  assert.equal(cleanCode(' k7p-2qx '), 'K7P2QX');
  assert.equal(codeFromHash('#remote=K7P2QX'), 'K7P2QX');
  assert.equal(codeFromHash('#pm=abc'), null);
});

test('both sides derive the same key without sending it', async () => {
  const a = await pairKeys(), b = await pairKeys();
  const ka = await sharedKey(a.privateKey, b.pub, 'h|r');
  const kb = await sharedKey(b.privateKey, a.pub, 'h|r');
  assert.equal(ka, kb);
  assert.notEqual(await sharedKey(a.privateKey, b.pub, 'other'), ka);
});

test('commands: signed ones pass; wrong key, repeats, old ones and strangers do not', async () => {
  const key = (await sharedKey((await pairKeys()).privateKey, (await pairKeys()).pub, 'x'));
  const book = { remotes: [{ id: 'r1', name: 'Coach', key }] };
  const now = 1_000_000;
  const seen = new Set();
  const m = await signCommand(key, { rid: 'r1', id: 'c1', type: 'start', args: { record: false }, at: now });
  assert.deepEqual((await verifyCommand(book, m, now, seen)).ok, true);
  seen.add('c1');
  assert.equal((await verifyCommand(book, m, now, seen)).why, 'repeat');
  assert.equal((await verifyCommand(book, { ...m, id: 'c2' }, now, seen)).why, 'bad signature');
  assert.equal((await verifyCommand(book, { ...m, args: { record: true } }, now, new Set())).why, 'bad signature');
  assert.equal((await verifyCommand(book, m, now + 10 * 60000, new Set())).why, 'too old');
  assert.equal((await verifyCommand({ remotes: [] }, m, now, new Set())).why, 'not paired');
  assert.equal((await verifyCommand(book, { ...m, type: 'format' }, now, new Set())).why, 'unknown command');
});

test('books: defaults, remember puts newest first, forget drops', () => {
  const h = loadHostBook(memStore());
  assert.equal(h.name, 'Camera phone');
  assert.equal(h.auto, true);
  assert.ok(h.id.length >= 10);
  const c = loadClientBook(memStore());
  assert.equal(c.name, 'Coach');
  let list = remember([], { id: 'a', name: 'A' });
  list = remember(list, { id: 'b', name: 'B' });
  list = remember(list, { id: 'a', last: 5 });
  assert.deepEqual(list.map((x) => x.id), ['a', 'b']);
  assert.equal(list[0].name, 'A');
  assert.deepEqual(forget(list, 'a').map((x) => x.id), ['b']);
});

test('laps: packed, fingerprinted, sent when changed or every 5th beat', () => {
  const laps = [{ lap: 1, ms: 23812.4, at: 50000.2 }, { lap: 2, ms: 24100, at: 74100 }];
  const p = packLaps(laps);
  assert.deepEqual(p, [[23812, 50000], [24100, 74100]]);
  assert.deepEqual(unpackLaps(p)[1], { lap: 2, ms: 24100, at: 74100 });
  assert.equal(lapsKey(laps), '2:47912');
  assert.equal(wantsLaps('2:1', '2:1', 3, false), false);
  assert.equal(wantsLaps('2:1', '3:5', 3, false), true);
  assert.equal(wantsLaps('2:1', '2:1', 5, false), true);
  assert.equal(wantsLaps('2:1', '2:1', 3, true), true);
});

test('remote keeps the last full lap list and asks again when it is behind', () => {
  let k = foldState({}, { now: 9000, lk: '1:24000', laps: [[24000, 8000]] }, 1000);
  assert.equal(k.laps.length, 1);
  assert.equal(k.needSync, false);
  assert.equal(hostNow(k, 1500), 9500);
  k = foldState(k, { now: 33000, lk: '2:48100' }, 25000); // a lap came in a message we missed
  assert.equal(k.laps.length, 1);
  assert.equal(k.needSync, true);
  k = foldState(k, { now: 35000, lk: '2:48100', laps: [[24000, 8000], [24100, 32100]] }, 27000);
  assert.equal(k.needSync, false);
  assert.equal(k.laps.length, 2);
});

test('settle: confirmed commands and ones that ran out of time', () => {
  const pending = new Map([['a', { type: 'pause', at: 0 }], ['b', { type: 'skip', at: 0 }], ['c', { type: 'mute', at: 5000 }]]);
  const r = settle(pending, [{ id: 'a', ok: true }], CMD_TIMEOUT_MS + 1);
  assert.deepEqual(r.done.map((d) => d.id), ['a']);
  assert.deepEqual(r.late.map((d) => d.id), ['b']);
});

test('end to end: pair once, then commands reach the tripod phone signed', async () => {
  const { host, client, commands, done } = pairOfPhones();
  const code = host.openPairing();
  const h = await client.pair(code, 'Coach');
  assert.equal(h.id, host.book.id);
  assert.equal(host.remotes.length, 1);
  assert.equal(host.remotes[0].name, 'Coach');
  assert.equal(host.remotes[0].key, h.key);
  host.closePairing();
  client.connect(h.id);
  await settleAll();
  host.push(); // state reaches the coach phone
  await settleAll();
  assert.equal(client.online(), true);
  assert.equal(host.isPresent(client.book.id), true);
  const id = client.send('start', { record: true });
  assert.ok(id);
  await settleAll();
  assert.deepEqual(commands, [{ type: 'start', args: { record: true }, from: 'Coach' }]);
  assert.deepEqual(done.map((d) => d.type), ['start']);
  assert.equal(client.waiting('start'), false);
});

test('the key never goes over the relays', async () => {
  const { hub, host, client } = pairOfPhones();
  const h = await client.pair(host.openPairing(), 'Coach');
  assert.ok(!JSON.stringify(hub.log).includes(h.key));
});

test('removed remote: its commands stop working, no re-pairing for the others', async () => {
  const { host, client, commands } = pairOfPhones();
  const h = await client.pair(host.openPairing(), 'Coach');
  client.connect(h.id);
  host.push();
  await settleAll();
  host.remove(client.book.id);
  client.send('pause');
  await settleAll();
  assert.deepEqual(commands, []);
});

test('auto-connect off: a remembered remote waits for Allow', async () => {
  const asked = [];
  const { host, client, commands } = pairOfPhones();
  host.onAsk = (r) => asked.push(r.name);
  const h = await client.pair(host.openPairing(), 'Coach');
  host.setAuto(false);
  host.allowed.clear(); // a later visit
  client.connect(h.id);
  host.push();
  await settleAll();
  client.send('pause');
  await settleAll();
  assert.deepEqual(commands, []);
  assert.deepEqual(asked, ['Coach']);
  host.allow(client.book.id);
  client.send('pause');
  await settleAll();
  assert.deepEqual(commands.map((c) => c.type), ['pause']);
});

test('no commands while the camera phone is silent: never queued', async () => {
  const { host, client, commands } = pairOfPhones();
  const h = await client.pair(host.openPairing(), 'Coach');
  client.connect(h.id);
  host.push();
  await settleAll();
  client.known.get(h.id).receivedAt -= STALE_MS + 1; // nothing heard for a while
  assert.equal(client.online(), false);
  assert.equal(client.send('stop'), null);
  await settleAll();
  assert.deepEqual(commands, []);
});
