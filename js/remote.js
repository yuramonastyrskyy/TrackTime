// Coach remote, the network side: both phones on the public MQTT relays.
// Rules and message shapes: js/remoteProto.js.
import { MqttPublisher, DEFAULT_BROKERS } from './lapLink.js';
import {
  pairTopic, stateTopic, cmdTopic, HEARTBEAT_MS, HELLO_MS, STALE_MS, GONE_MS,
  randomId, newCode, pairKeys, sharedKey, signCommand, verifyCommand,
  loadHostBook, saveHostBook, loadClientBook, saveClientBook, remember, forget,
  wantsLaps, foldState, settle,
} from './remoteProto.js';

/** Timers that do not keep Node (tests) running. */
const bg = (t) => { t?.unref?.(); return t; };

/** Both brokers at once; a message that comes through both is taken once. */
export class RelayBus {
  constructor({ brokers, onMessage, onStatus } = {}) {
    brokers = brokers?.length ? brokers : DEFAULT_BROKERS;
    this.onMessage = onMessage;
    this.onStatus = onStatus;
    this.seen = new Map();
    this.links = brokers.map((url) => new MqttPublisher(url, {
      onStatus: () => this.onStatus?.(this.up),
      onMessage: (topic, payload) => this.onRaw(topic, payload),
    }));
    this.started = false;
  }
  start() { if (this.started) return; this.started = true; for (const l of this.links) l.start(); }
  stop() { this.started = false; for (const l of this.links) l.stop(); }
  get up() { return this.links.filter((l) => l.status === 'open').length; }
  subscribe(topic) { for (const l of this.links) l.subscribe(topic); }
  unsubscribe(topic) { for (const l of this.links) l.unsubscribe(topic); }
  publish(topic, msg) {
    const text = JSON.stringify({ ...msg, mid: msg.mid ?? randomId(8) });
    let n = 0;
    for (const l of this.links) if (l.publish(topic, text)) n++;
    return n;
  }
  onRaw(topic, payload) {
    let m;
    try { m = JSON.parse(payload); } catch { return; }
    if (!m || typeof m !== 'object') return;
    if (m.mid) {
      if (this.seen.has(m.mid)) return;
      this.seen.set(m.mid, 1);
      if (this.seen.size > 400) this.seen.delete(this.seen.keys().next().value);
    }
    this.onMessage?.(topic, m);
  }
}

/**
 * The tripod phone. getState() returns the state message without acks;
 * onCommand(cmd, remote) does a command and returns { ok, note? }.
 */
export class RemoteHost {
  constructor({ store, getState, onCommand, onChange, onPresence, onAsk, bus = null, brokers }) {
    this.store = store;
    this.getState = getState;
    this.onCommand = onCommand;
    this.onChange = onChange;
    this.onPresence = onPresence;
    this.onAsk = onAsk;
    this.book = loadHostBook(store);
    saveHostBook(store, this.book);
    this.bus = bus ?? new RelayBus({ brokers, onMessage: (t, m) => this.onMessage(t, m), onStatus: () => this.onChange?.() });
    this.code = null; this.keys = null;
    this.seenCmd = new Set();
    this.seenAt = new Map();   // remote id -> last hello (ms)
    this.present = new Set();  // remotes connected now
    this.everPresent = new Set();
    this.allowed = new Set();  // allowed this visit (auto off)
    this.acks = [];
    this.beat = 0; this.lastLapsKey = null; this.wantFull = true;
    this.running = false;
  }

  get remotes() { return this.book.remotes; }
  save() { saveHostBook(this.store, this.book); }
  /** Starts listening once there is someone to listen to (a remembered remote, or pairing). */
  ensure() {
    if (this.running || (!this.book.remotes.length && !this.code)) return;
    this.running = true;
    this.bus.subscribe(cmdTopic(this.book.id));
    this.bus.start();
    this.timer = bg(setInterval(() => this.tick(), HEARTBEAT_MS));
    this.presTimer = bg(setInterval(() => this.checkPresence(), 1000));
  }
  tick() { this.beat++; this.push(); }
  /** Sends the state now (after a change, or on the heartbeat). */
  push() {
    if (!this.running) return;
    const st = this.getState();
    const full = wantsLaps(this.lastLapsKey, st.lk, this.beat, this.wantFull);
    this.wantFull = false;
    this.lastLapsKey = st.lk;
    if (!full) delete st.laps;
    this.bus.publish(stateTopic(this.book.id), { v: 1, type: 'state', hid: this.book.id, name: this.book.name, at: Date.now(), acks: this.acks.slice(-12), ...st });
  }

  openPairing() {
    this.closePairing();
    this.code = newCode();
    this.keysP = pairKeys();
    this.bus.subscribe(pairTopic(this.code));
    this.ensure();
    return this.code;
  }
  closePairing() {
    if (this.code) this.bus.unsubscribe(pairTopic(this.code));
    this.code = null; this.keysP = null;
  }

  rename(name) { this.book.name = String(name || '').trim().slice(0, 30) || 'Camera phone'; this.save(); this.push(); this.onChange?.(); }
  setAuto(on) { this.book.auto = !!on; this.save(); this.onChange?.(); }
  allow(id) { this.allowed.add(id); this.onChange?.(); }
  remove(id) {
    this.book.remotes = forget(this.book.remotes, id);
    this.present.delete(id); this.seenAt.delete(id); this.allowed.delete(id);
    this.save(); this.onChange?.();
  }
  isPresent(id) { return this.present.has(id); }
  connected() { return this.book.remotes.filter((r) => this.present.has(r.id)); }
  /** A remote that was here this visit and has gone quiet. */
  missing() { return this.book.remotes.filter((r) => this.everPresent.has(r.id) && !this.present.has(r.id)); }

  async onMessage(topic, m) {
    if (this.code && topic === pairTopic(this.code)) { await this.onPair(m); return; }
    if (topic !== cmdTopic(this.book.id)) return;
    const v = await verifyCommand(this.book, m, Date.now(), this.seenCmd);
    if (!v.ok) return;
    this.seenCmd.add(m.id);
    if (this.seenCmd.size > 500) this.seenCmd.delete(this.seenCmd.values().next().value);
    const r = v.remote;
    this.here(r);
    if (m.type === 'hello') return;
    if (m.type === 'sync') { this.wantFull = true; this.ack(m.id, true); this.push(); return; }
    if (!this.book.auto && !this.allowed.has(r.id)) {
      this.ack(m.id, false, 'Tap Allow on the camera phone first');
      this.onAsk?.(r);
      this.push();
      return;
    }
    let res;
    try { res = await this.onCommand(m, r); } catch (e) { res = { ok: false, note: e?.message || 'Failed' }; }
    this.ack(m.id, !!res?.ok, res?.note);
    this.wantFull = true;
    this.push();
  }
  ack(id, ok, note) {
    this.acks.push(note ? { id, ok, note } : { id, ok });
    if (this.acks.length > 30) this.acks.shift();
  }
  here(r) {
    const now = Date.now();
    this.seenAt.set(r.id, now);
    if (!r.last || now - r.last > 60000) { r.last = now; this.save(); }
    if (!this.present.has(r.id)) {
      this.present.add(r.id);
      this.everPresent.add(r.id);
      this.wantFull = true;
      this.onPresence?.(r, true);
      this.onChange?.();
    }
  }
  checkPresence() {
    const now = Date.now();
    for (const id of [...this.present]) {
      if (now - (this.seenAt.get(id) ?? 0) > GONE_MS) {
        this.present.delete(id);
        const r = this.book.remotes.find((x) => x.id === id);
        if (r) this.onPresence?.(r, false);
        this.onChange?.();
      }
    }
  }
  async onPair(m) {
    if (m?.v !== 1 || m.type !== 'pair' || typeof m.rid !== 'string' || typeof m.pub !== 'string') return;
    const code = this.code;
    const keys = await this.keysP;
    if (code !== this.code || !keys) return;
    let key;
    try { key = await sharedKey(keys.privateKey, m.pub, `${this.book.id}|${m.rid}`); } catch { return; }
    const name = String(m.name || '').trim().slice(0, 30) || 'Remote';
    const isNew = !this.book.remotes.some((r) => r.id === m.rid);
    this.book.remotes = remember(this.book.remotes, { id: m.rid, name, key, added: Date.now(), last: Date.now() });
    this.save();
    this.allowed.add(m.rid); // paired just now, in front of this phone
    this.bus.publish(pairTopic(code), { v: 1, type: 'paired', rid: m.rid, hid: this.book.id, name: this.book.name, pub: keys.pub });
    if (isNew) this.onChange?.();
  }
}

/** The coach's phone. */
export class RemoteClient {
  constructor({ store, onChange, onLate, onDone, bus = null, brokers }) {
    this.store = store;
    this.onChange = onChange;
    this.onLate = onLate;
    this.onDone = onDone;
    this.book = loadClientBook(store);
    saveClientBook(store, this.book);
    this.bus = bus ?? new RelayBus({ brokers, onMessage: (t, m) => this.onMessage(t, m), onStatus: () => this.onChange?.() });
    this.known = new Map();   // host id -> folded state (remoteProto foldState)
    this.current = null;
    this.pending = new Map(); // command id -> { type, at }
    this.pairing = null;
    this.lastSync = 0;
  }
  save() { saveClientBook(this.store, this.book); }
  start() {
    for (const h of this.book.hosts) this.bus.subscribe(stateTopic(h.id));
    this.bus.start();
    clearInterval(this.timer);
    this.timer = bg(setInterval(() => this.tick(), 1000));
    clearInterval(this.helloTimer);
    this.helloTimer = bg(setInterval(() => { if (this.current) this.send('hello'); }, HELLO_MS));
  }
  host(id = this.current) { return this.book.hosts.find((h) => h.id === id) || null; }
  state(id = this.current) { return this.known.get(id) || null; }
  /** Heard from it lately. */
  online(id = this.current) {
    const k = this.known.get(id);
    return !!k && Date.now() - k.receivedAt < STALE_MS;
  }
  setName(name) { this.book.name = String(name || '').trim().slice(0, 30) || 'Coach'; this.save(); }
  rename(id, name) {
    const h = this.host(id);
    if (!h) return;
    h.label = String(name || '').trim().slice(0, 30) || null;
    this.save(); this.onChange?.();
  }
  forgetHost(id) {
    this.book.hosts = forget(this.book.hosts, id);
    if (this.book.last === id) this.book.last = null;
    if (this.current === id) this.disconnect();
    this.bus.unsubscribe(stateTopic(id));
    this.known.delete(id);
    this.save(); this.onChange?.();
  }
  connect(id) {
    if (!this.host(id)) return;
    this.current = id;
    this.book.last = id;
    this.save();
    this.send('hello');
    this.send('sync');
    this.onChange?.();
  }
  disconnect() { this.current = null; this.pending.clear(); this.onChange?.(); }

  /** Pairs with the code from the tripod phone; resolves to the host entry. */
  pair(code, name) {
    this.cancelPairing();
    this.setName(name);
    const topic = pairTopic(code);
    this.bus.subscribe(topic);
    this.bus.start();
    return new Promise((resolve, reject) => {
      const p = { code, topic, resolve, reject, keysP: pairKeys() };
      this.pairing = p;
      const ask = async () => {
        const keys = await p.keysP;
        if (this.pairing !== p) return;
        this.bus.publish(topic, { v: 1, type: 'pair', rid: this.book.id, name: this.book.name, pub: keys.pub });
      };
      ask();
      p.retry = bg(setInterval(ask, 2500));
      p.timeout = bg(setTimeout(() => { if (this.pairing === p) { this.cancelPairing(); reject(new Error('No answer. Is the code still showing on the camera phone?')); } }, 30000));
    });
  }
  cancelPairing() {
    const p = this.pairing;
    if (!p) return;
    clearInterval(p.retry); clearTimeout(p.timeout);
    this.bus.unsubscribe(p.topic);
    this.pairing = null;
  }

  /** Sends a command to the connected camera phone; null when it isn't there. */
  send(type, args = null) {
    const h = this.host();
    if (!h) return null;
    if (!['hello', 'sync'].includes(type) && !this.online()) return null;
    const id = randomId(10);
    if (!['hello', 'sync'].includes(type)) this.pending.set(id, { type, at: Date.now() });
    signCommand(h.key, { rid: this.book.id, id, type, args, at: Date.now() })
      .then((m) => this.bus.publish(cmdTopic(h.id), m)).catch(() => {});
    if (type !== 'hello') this.onChange?.();
    return id;
  }
  /** Commands still waiting for the camera phone's confirmation, by type. */
  waiting(type) { return [...this.pending.values()].some((p) => p.type === type); }

  async onMessage(topic, m) {
    if (this.pairing && topic === this.pairing.topic) {
      if (m?.v !== 1 || m.type !== 'paired' || m.rid !== this.book.id || typeof m.pub !== 'string' || typeof m.hid !== 'string') return;
      const p = this.pairing;
      let key;
      try { key = await sharedKey((await p.keysP).privateKey, m.pub, `${m.hid}|${this.book.id}`); } catch { return; }
      if (this.pairing !== p) return;
      this.cancelPairing();
      this.book.hosts = remember(this.book.hosts, { id: m.hid, name: String(m.name || 'Camera phone').slice(0, 30), key, last: Date.now() });
      this.save();
      this.bus.subscribe(stateTopic(m.hid));
      p.resolve(this.host(m.hid));
      return;
    }
    if (m?.v !== 1 || m.type !== 'state' || typeof m.hid !== 'string' || topic !== stateTopic(m.hid)) return;
    const h = this.host(m.hid);
    if (!h) return;
    const now = Date.now();
    const k = foldState(this.known.get(m.hid) || {}, m, now);
    this.known.set(m.hid, k);
    if (m.name && m.name !== h.name) { h.name = m.name; this.save(); }
    if (now - (h.last || 0) > 60000) { h.last = now; this.save(); }
    if (m.hid === this.current) {
      const { done } = settle(this.pending, m.acks, now);
      for (const d of done) { this.pending.delete(d.id); this.onDone?.(d); }
      if (k.needSync && now - this.lastSync > 3000) { this.lastSync = now; this.send('sync'); }
    }
    this.onChange?.();
  }
  tick() {
    const { late } = settle(this.pending, [], Date.now());
    for (const l of late) { this.pending.delete(l.id); this.onLate?.(l); }
    this.onChange?.();
  }
}
