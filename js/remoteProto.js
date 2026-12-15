// Coach remote: the rules both phones agree on. No browser APIs beyond
// crypto.subtle (also in Node), so it is tested in Node.
//
// Two phones, each on its own internet, talk through the public MQTT relays
// the stopwatch link uses (js/lapLink.js). The tripod phone ("host") times;
// the coach's phone ("remote") sends commands and shows what the host sends.
//
// Pairing: the host shows a 6-letter code (and a QR link #remote=CODE) while
// its Coach remote sheet is open. The remote sends its ECDH public key on the
// code's topic; the host answers with its own public key and its id. Both
// derive the same secret, so the key never travels. From then on:
//   tracktime/v1/r/<hostId>     host -> remotes: state, every 2 s and at once on change
//   tracktime/v1/r/<hostId>/c   remote -> host: commands, each signed (HMAC-SHA256)
// The host drops commands it cannot verify, old ones (clock skew allowed) and
// repeats. Removing a remote on the host forgets its key: its commands stop working.
//
// Both phones remember each other (pair once). Books are plain JSON in
// localStorage, kept by the callers.

export const PAIR_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I
export const pairTopic = (code) => `tracktime/v1/pair/${code}`;
export const stateTopic = (hostId) => `tracktime/v1/r/${hostId}`;
export const cmdTopic = (hostId) => `tracktime/v1/r/${hostId}/c`;
export const HEARTBEAT_MS = 2000;   // host state
export const HELLO_MS = 4000;       // remote "I'm here"
export const STALE_MS = 6000;       // no state for this long: the remote greys out
export const GONE_MS = 10000;       // no hello for this long: the host shows "coach offline"
export const CMD_MAX_AGE_MS = 120000;
export const CMD_TIMEOUT_MS = 6000; // no confirmation: the remote says so
export const HOST_KEY = 'tracktime.remote.host.v1';
export const CLIENT_KEY = 'tracktime.remote.client.v1';
/** Commands a remote may send. */
export const COMMANDS = ['hello', 'sync', 'start', 'stop', 'pause', 'resume', 'skip', 'mute', 'workout', 'voice', 'record', 'send', 'teams'];

const subtle = () => globalThis.crypto.subtle;
const rand = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n));
export function randomId(len = 12) {
  return [...rand(len)].map((b) => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join('');
}
export function newCode(len = 6) {
  return [...rand(len)].map((b) => PAIR_ALPHABET[b % PAIR_ALPHABET.length]).join('');
}
/** Code as typed: upper case, letters and digits only. */
export const cleanCode = (s) => String(s || '').toUpperCase().replace(/[^0-9A-Z]/g, '').slice(0, 6);
export const codeFromHash = (hash) => {
  const m = /[#&]remote=([0-9A-Za-z]{4,8})/.exec(String(hash || ''));
  return m ? m[1].toUpperCase() : null;
};

const b64 = (bytes) => {
  let s = '';
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s);
};
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

// ---------- pairing (ECDH P-256) ----------
/** A fresh key pair; `pub` is what goes in the pairing message. */
export async function pairKeys() {
  const kp = await subtle().generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  const pub = b64(await subtle().exportKey('raw', kp.publicKey));
  return { privateKey: kp.privateKey, pub };
}
/** The shared secret (base64), the same on both sides. */
export async function sharedKey(privateKey, theirPub, context) {
  const pub = await subtle().importKey('raw', unb64(theirPub), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const bits = await subtle().deriveBits({ name: 'ECDH', public: pub }, privateKey, 256);
  // Bind it to both ids, so a key from one pairing means nothing in another.
  const mixed = await subtle().digest('SHA-256', new Uint8Array([...new Uint8Array(bits), ...new TextEncoder().encode(context)]));
  return b64(mixed);
}

// ---------- signed commands ----------
const hmacKey = (key) => subtle().importKey('raw', unb64(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
const signedText = (m) => JSON.stringify([m.rid, m.id, m.type, m.at, m.args ?? null]);
export async function signCommand(key, { rid, id, type, args = null, at }) {
  const m = { v: 1, rid, id, type, at, args };
  const sig = await subtle().sign('HMAC', await hmacKey(key), new TextEncoder().encode(signedText(m)));
  return { ...m, sig: b64(sig) };
}
/**
 * Checks a command against the host's book. `seen` is a Set of command ids
 * already done (the caller trims it). Resolves to { ok, remote?, why? }.
 */
export async function verifyCommand(book, m, now, seen) {
  if (!m || m.v !== 1 || typeof m.rid !== 'string' || typeof m.id !== 'string' || typeof m.sig !== 'string') return { ok: false, why: 'bad message' };
  if (!COMMANDS.includes(m.type)) return { ok: false, why: 'unknown command' };
  const remote = book.remotes.find((r) => r.id === m.rid);
  if (!remote) return { ok: false, why: 'not paired' };
  if (!Number.isFinite(m.at) || Math.abs(now - m.at) > CMD_MAX_AGE_MS) return { ok: false, why: 'too old', remote };
  if (seen.has(m.id)) return { ok: false, why: 'repeat', remote };
  let good = false;
  try { good = await subtle().verify('HMAC', await hmacKey(remote.key), unb64(m.sig), new TextEncoder().encode(signedText(m))); } catch { good = false; }
  if (!good) return { ok: false, why: 'bad signature', remote };
  return { ok: true, remote };
}

// ---------- books (what each phone remembers) ----------
const parse = (store, key) => { try { return JSON.parse(store?.getItem(key)) || null; } catch { return null; } };
const write = (store, key, v) => { try { store?.setItem(key, JSON.stringify(v)); } catch { /* private mode */ } };
/** Tripod side: its id and name, the remotes it trusts, auto-connect. */
export function loadHostBook(store) {
  const b = parse(store, HOST_KEY) || {};
  return {
    id: typeof b.id === 'string' && b.id ? b.id : randomId(),
    name: typeof b.name === 'string' && b.name.trim() ? b.name : 'Camera phone',
    auto: b.auto !== false,
    remotes: Array.isArray(b.remotes) ? b.remotes.filter((r) => r && typeof r.id === 'string' && typeof r.key === 'string') : [],
  };
}
export const saveHostBook = (store, b) => write(store, HOST_KEY, b);
/** Coach side: its id and name, the camera phones it knows, the last one used. */
export function loadClientBook(store) {
  const b = parse(store, CLIENT_KEY) || {};
  return {
    id: typeof b.id === 'string' && b.id ? b.id : randomId(),
    name: typeof b.name === 'string' && b.name.trim() ? b.name : 'Coach',
    last: typeof b.last === 'string' ? b.last : null,
    hosts: Array.isArray(b.hosts) ? b.hosts.filter((h) => h && typeof h.id === 'string' && typeof h.key === 'string') : [],
  };
}
export const saveClientBook = (store, b) => write(store, CLIENT_KEY, b);
/** Adds or refreshes an entry (by id), newest first. */
export function remember(list, entry) {
  const rest = list.filter((x) => x.id !== entry.id);
  return [{ ...list.find((x) => x.id === entry.id), ...entry }, ...rest];
}
export const forget = (list, id) => list.filter((x) => x.id !== id);

// ---------- state ----------
/** Laps as sent: [[ms, at], ...] on the host's detector clock, whole ms. */
export const packLaps = (laps) => laps.map((l) => [Math.round(l.ms), Math.round(l.at)]);
export const unpackLaps = (packed) => (Array.isArray(packed) ? packed : []).map(([ms, at], i) => ({ lap: i + 1, ms, at }));
/** Cheap fingerprint: changes on a new lap, Undo or Edit. */
export const lapsKey = (laps) => `${laps.length}:${laps.reduce((n, l) => n + Math.round(l.ms), 0)}`;

/**
 * Host side: decides whether this state message carries the full lap list
 * (it changed, a remote asked, or every 5th heartbeat so a newcomer catches up).
 */
export function wantsLaps(prevKey, key, beat, asked) {
  return asked || prevKey !== key || beat % 5 === 0;
}

/**
 * Remote side: folds a state message into what it knows. Keeps the last full
 * lap list until a newer one comes; `needSync` says to ask for it.
 */
export function foldState(known, st, receivedAt) {
  const next = { ...known, st, receivedAt, offset: st.now - receivedAt };
  if (Array.isArray(st.laps)) { next.laps = unpackLaps(st.laps); next.lapsKey = st.lk; }
  next.needSync = st.lk !== next.lapsKey;
  return next;
}
/** The host's detector clock now, from the remote's clock. */
export const hostNow = (known, now) => now + (known?.offset ?? 0);

/** Pending command ids the host has confirmed, and those that ran out of time. */
export function settle(pending, acks, now) {
  const done = [], late = [];
  const ackIds = new Map((acks || []).map((a) => [a.id, a]));
  for (const [id, p] of pending) {
    if (ackIds.has(id)) done.push({ ...p, id, ack: ackIds.get(id) });
    else if (now - p.at > CMD_TIMEOUT_MS) late.push({ ...p, id });
  }
  return { done, late };
}
