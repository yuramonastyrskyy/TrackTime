// Record + log mode: films the finish line while timing and keeps a log of
// everything the detector did, so a session at the track can be replayed and
// tuned at home.
//
// Video is cut into parts (10 minutes by default) so each file stays a
// sensible size to share. Every few seconds the recorder hands over a chunk,
// which goes straight into IndexedDB: if the page crashes or the phone locks,
// what was recorded so far is still there under Settings -> Recordings.

import { partStartMs } from './nativeCamera.js';

const DB_NAME = 'tracktime-rec';
const DB_VERSION = 3; // 2: timing sessions ('timings'); 3: their photo-finish pictures ('finishes')

export const REC_DEFAULTS = {
  partMinutes: 10,
  videoBitsPerSecond: 2_500_000, // about 19 MB a minute
  chunkMs: 4000,
};

/**
 * First format the browser can record. H.264 MP4 first: it plays everywhere,
 * including Windows and the iPhone Photos app. Plain types let the browser
 * choose codecs itself.
 */
export function pickMimeType(isTypeSupported, withAudio = false) {
  const candidates = [
    withAudio ? 'video/mp4;codecs=avc1,mp4a.40.2' : 'video/mp4;codecs=avc1',
    ...(withAudio ? ['video/mp4;codecs=avc1,opus'] : []),
    'video/mp4',                         // Safari, recent Chrome
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
  ];
  for (const t of candidates) {
    try { if (isTypeSupported(t)) return t; } catch { /* ignored */ }
  }
  return '';
}

export function extensionFor(mimeType) {
  return /mp4/.test(mimeType) ? 'mp4' : 'webm';
}

/** "2026-11-14_0812" in local time, for file names. */
export function stamp(date) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}_${p(date.getHours())}${p(date.getMinutes())}`;
}

/** Works out which video part (and where in it) a session time falls. */
export function locate(parts, ms) {
  let found = null;
  for (const p of parts) if (p.startMs <= ms) found = p;
  if (!found) return { part: null, partTime: null };
  return { part: found.n, partTime: (ms - found.startMs) / 1000 };
}

/** CSV of the log's events, one row each, with the video part and time inside it. */
export function logToCsv(log, parts) {
  const cols = ['session_s', 'part', 'part_time_s', 'event', 'lap', 'lap_s', 'since_s', 'detail'];
  const rows = [cols.join(',')];
  const q = (v) => {
    if (v === undefined || v === null) return '';
    const s = String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  for (const e of log.events) {
    if (e.type === 'second') continue; // per-second stats stay in the JSON
    const { part, partTime } = locate(parts, e.ms);
    rows.push([
      (e.ms / 1000).toFixed(3), part ?? '', partTime === null ? '' : partTime.toFixed(3), e.type,
      e.lap ?? '', e.lapMs === undefined ? '' : (e.lapMs / 1000).toFixed(3),
      e.sinceMs === undefined ? '' : (e.sinceMs / 1000).toFixed(3),
      // A lap time's way to the board: the team check's wait and the Bluetooth round trip.
      e.type === 'board' ? `team check ${e.detectMs} ms, Bluetooth ${e.linkMs} ms`
        : e.type === 'boardLink' ? `board link every ${e.intervalMs || '?'} ms${e.napping ? ' (napping)' : ''}` : e.detail ?? '',
    ].map(q).join(','));
  }
  return rows.join('\n') + '\n';
}

// ---------- IndexedDB ----------
let dbPromise = null;
function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!('indexedDB' in globalThis)) { reject(new Error('No IndexedDB')); return; }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('sessions')) db.createObjectStore('sessions', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('chunks')) db.createObjectStore('chunks');
      if (!db.objectStoreNames.contains('timings')) db.createObjectStore('timings', { keyPath: 'id' });
      // Photo-finish pictures of a timing session, key [session id, crossing key (0 = start, n = lap n)].
      if (!db.objectStoreNames.contains('finishes')) db.createObjectStore('finishes');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  dbPromise.catch(() => { dbPromise = null; });
  return dbPromise;
}
function tx(store, mode, fn) {
  return openDb().then((db) => new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    let out;
    Promise.resolve(fn(s)).then((v) => { out = v; });
    t.oncomplete = () => resolve(out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('aborted'));
  }));
}
const finishRange = (sid) => IDBKeyRange.bound([sid, 0], [sid, Number.MAX_SAFE_INTEGER]);
const reqP = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export const store = {
  saveSession: (rec) => tx('sessions', 'readwrite', (s) => { s.put(rec); }),
  putChunk: (id, part, idx, blob) => tx('chunks', 'readwrite', (s) => { s.put(blob, [id, part, idx]); }),
  listSessions: () => tx('sessions', 'readonly', (s) => reqP(s.getAll())),
  partBlob: (id, part, type) => tx('chunks', 'readonly', (s) => reqP(
    s.getAll(IDBKeyRange.bound([id, part, 0], [id, part, Number.MAX_SAFE_INTEGER])),
  )).then((blobs) => new Blob(blobs, { type })),
  // Timing sessions (laps of every Start timing / Record + time run).
  saveTiming: (session) => tx('timings', 'readwrite', (s) => { s.put(session); }),
  listTimings: () => tx('timings', 'readonly', (s) => reqP(s.getAll())),
  /** Deletes a timing session and its photo-finish pictures. */
  deleteTiming: (id) => openDb().then((db) => new Promise((resolve, reject) => {
    const t = db.transaction(['timings', 'finishes'], 'readwrite');
    t.objectStore('timings').delete(id);
    t.objectStore('finishes').delete(finishRange(id));
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  })),
  // Photo-finish pictures of a timing session: { blob, width, height, t0, stepMs, frames, frameMs, rowInner, ... }.
  saveFinish: (sid, key, pic) => tx('finishes', 'readwrite', (s) => { s.put(pic, [sid, key]); }),
  deleteFinish: (sid, key) => tx('finishes', 'readwrite', (s) => { s.delete([sid, key]); }),
  /** Every picture's key [session id, crossing key], to count them per session. */
  finishKeys: () => tx('finishes', 'readonly', (s) => reqP(s.getAllKeys())),
  /** Map crossing key -> picture, for one session. */
  listFinishes: (sid) => tx('finishes', 'readonly', (s) => Promise.all([reqP(s.getAllKeys(finishRange(sid))), reqP(s.getAll(finishRange(sid)))]))
    .then(([keys, vals]) => new Map(keys.map((k, i) => [k[1], vals[i]]))),
  deleteSession: (id) => openDb().then((db) => new Promise((resolve, reject) => {
    const t = db.transaction(['sessions', 'chunks'], 'readwrite');
    t.objectStore('sessions').delete(id);
    t.objectStore('chunks').delete(IDBKeyRange.bound([id, 0, 0], [id, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER]));
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  })),
};

// ---------- the recorder ----------
export class SessionRecorder {
  /**
   * @param {MediaStream} stream camera (and optional microphone) stream
   * @param {object} info anything worth keeping about the setup (settings, camera, device)
   */
  constructor(stream, info = {}, opts = {}) {
    this.stream = stream;
    this.opts = { ...REC_DEFAULTS, ...opts };
    this.mimeType = stream
      ? pickMimeType((t) => MediaRecorder.isTypeSupported(t), stream.getAudioTracks().length > 0)
      : 'video/mp4'; // the Android app films itself (NativeSessionRecorder)
    const started = new Date();
    this.id = `rec-${started.getTime()}`;
    this.rec = {
      id: this.id,
      name: `tracktime-${stamp(started)}`,
      startedAt: started.toISOString(),
      endedAt: null,
      mimeType: this.mimeType,
      ext: extensionFor(this.mimeType),
      parts: [],        // {n, startMs, endMs, bytes, chunks}
      setupJpeg: null,  // Blob
      log: { app: 'TrackTime', version: 1, info, events: [] },
      problems: [],
    };
    this.t0 = performance.now();
    this.active = null;   // current MediaRecorder
    this.partN = 0;
    this.stopping = false;
    this.bytes = 0;
    this.saveTimer = null;
    this.pending = Promise.resolve(); // keeps chunk writes in order
    this.memoryOnly = false;
    this.memChunks = new Map();       // fallback when IndexedDB fails: "part" -> Blob[]
    this.onchange = null;
  }

  /** Milliseconds since the session (and the first video part) started. */
  now() { return performance.now() - this.t0; }

  async start() {
    try { await navigator.storage?.persist?.(); } catch { /* ignored */ }
    try { await store.saveSession(this.rec); } catch (e) { this._problem(`storage: ${e?.message || e}`); this.memoryOnly = true; }
    this.t0 = performance.now();
    this._startPart();
    this.partTimer = setInterval(() => this._rotate(), this.opts.partMinutes * 60_000);
  }

  log(type, fields = {}) {
    this.rec.log.events.push({ ms: Math.round(this.now()), type, ...fields });
    this._scheduleSave();
  }

  setSetupImage(blob) { this.rec.setupJpeg = blob; this._scheduleSave(); }
  /** Keeps a photo-finish picture with the recording (saved with the log). */
  addFinish(name, blob) {
    (this.rec.finishes ||= []).push({ name, blob });
    this._scheduleSave();
  }

  _startPart() {
    const n = ++this.partN;
    let mr;
    try {
      mr = new MediaRecorder(this.stream, {
        ...(this.mimeType ? { mimeType: this.mimeType } : {}),
        videoBitsPerSecond: this.opts.videoBitsPerSecond,
      });
    } catch (e) {
      this._problem(`recorder: ${e?.message || e}`);
      return null;
    }
    if (!this.mimeType && mr.mimeType) {
      this.mimeType = this.rec.mimeType = mr.mimeType;
      this.rec.ext = extensionFor(mr.mimeType);
    }
    const part = { n, startMs: Math.round(this.now()), endMs: null, bytes: 0, chunks: 0 };
    this.rec.parts.push(part);
    let idx = 0;
    mr.ondataavailable = (ev) => {
      if (!ev.data || !ev.data.size) return;
      const i = idx++;
      part.bytes += ev.data.size; part.chunks = idx; this.bytes += ev.data.size;
      this._writeChunk(n, i, ev.data);
      this.onchange?.();
    };
    mr.onstart = () => { part.startMs = Math.round(this.now()); };
    mr.onerror = (ev) => this._problem(`part ${n}: ${ev?.error?.name || 'recorder error'}`);
    mr.onstop = () => {
      part.endMs = Math.round(this.now());
      this._scheduleSave(0);
      // Stopped by the browser (camera lost, app in background): carry on if we can.
      if (this.active === mr && !this.stopping) {
        this.active = null;
        this.log('video-interrupted', { detail: `part ${n}` });
        if (this.stream.getVideoTracks().some((t) => t.readyState === 'live')) this._startPart();
      }
      mr._done?.();
    };
    mr._stopped = new Promise((r) => { mr._done = r; });
    try { mr.start(this.opts.chunkMs); } catch (e) { this._problem(`start: ${e?.message || e}`); this.rec.parts.pop(); return null; }
    this.active = mr;
    this._scheduleSave();
    return mr;
  }

  /** Starts the next part before stopping this one, so no frames are lost in between. */
  _rotate() {
    const old = this.active;
    if (!old || this.stopping) return;
    this.active = null;
    const next = this._startPart();
    if (!next) { this.active = old; return; }
    try { old.stop(); } catch { /* ignored */ }
  }

  _writeChunk(part, idx, blob) {
    if (this.memoryOnly) { this._memKeep(part, blob); return; }
    this.pending = this.pending
      .then(() => store.putChunk(this.id, part, idx, blob))
      .catch((e) => {
        this._problem(`saving video failed (${e?.name || e}); keeping the rest in memory`);
        this.memoryOnly = true;
        this._memKeep(part, blob);
      });
  }
  _memKeep(part, blob) {
    if (!this.memChunks.has(part)) this.memChunks.set(part, []);
    this.memChunks.get(part).push(blob);
  }

  _problem(msg) {
    this.rec.problems.push({ ms: Math.round(this.now()), msg });
    this.rec.log.events.push({ ms: Math.round(this.now()), type: 'problem', detail: msg });
    this.onchange?.();
    this._scheduleSave();
  }

  _scheduleSave(delay = 2000) {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.flush(), delay);
  }
  flush() {
    clearTimeout(this.saveTimer);
    if (this.memoryOnly && !this.rec.parts.length) return Promise.resolve();
    return store.saveSession(this.rec).catch(() => {});
  }

  /** Stops recording and resolves with the finished session record. */
  async stop() {
    this.stopping = true;
    clearInterval(this.partTimer);
    const mr = this.active;
    this.active = null;
    if (mr && mr.state !== 'inactive') {
      try { mr.stop(); } catch { /* ignored */ }
      await Promise.race([mr._stopped, new Promise((r) => setTimeout(r, 4000))]);
    }
    await this.pending;
    this.rec.endedAt = new Date().toISOString();
    this.log('end');
    await this.flush();
    return this.rec;
  }

  get recording() { return !!this.active; }
}

// ---------- the recorder in the Android app ----------
/**
 * Record + time in the app: the app films MP4 parts (no sound) into the
 * phone's Movies/TrackTime folder and rotates them itself; this keeps the same
 * log and session record as the browser recorder, with each part's start
 * time taken from the app. The parts are not in IndexedDB (rec.where = 'phone').
 */
export class NativeSessionRecorder extends SessionRecorder {
  /** api: window.TrackTimeNative; opts.partMinutes, opts.bitrate. */
  constructor(api, info = {}, opts = {}) {
    super(null, info, opts);
    this.api = api;
    this.rec.where = 'phone';
    this.rec.folder = 'Movies/TrackTime';
    this.rec.ext = 'mp4';
    this.started = false;
    this.seenErrors = new Set();
  }

  info() {
    try { return JSON.parse(this.api.recInfo()); } catch { return { state: 'error', error: 'no answer from the app', parts: [] }; }
  }

  async start() {
    try { await store.saveSession(this.rec); } catch (e) { this._problem(`storage: ${e?.message || e}`); this.memoryOnly = true; }
    this.t0 = performance.now();
    this.api.recStart(JSON.stringify({ name: this.rec.name, partMinutes: this.opts.partMinutes, bitrate: this.opts.bitrate || 0 }));
    let i = this.info();
    const end = Date.now() + 8000;
    while (i.state !== 'recording' && i.state !== 'error' && Date.now() < end) {
      await new Promise((r) => setTimeout(r, 150));
      i = this.info();
    }
    this._sync(i);
    if (i.state !== 'recording') {
      this._problem(`video: ${i.error || `did not start (${i.state})`}`);
      try { this.api.recStop(); } catch { /* ignored */ }
      return;
    }
    this.started = true;
    this.active = true;
    this.poll = setInterval(() => this._sync(), 1000);
  }

  /** Copies the app's part list into the record (start/end times on our clock, sizes). */
  _sync(i = this.info()) {
    const off = i.rtEpochOffsetMs ?? 0;
    let bytes = 0;
    for (const p of i.parts || []) {
      let part = this.rec.parts.find((x) => x.n === p.n);
      if (!part) {
        part = { n: p.n, startMs: null, endMs: null, bytes: 0, chunks: 0, file: p.name };
        this.rec.parts.push(part);
      }
      const start = partStartMs(p.startRt, off, performance.timeOrigin, this.t0);
      if (start !== null) part.startMs = start;
      part.bytes = p.bytes || 0;
      part.durMs = Math.round(p.durMs || 0);
      if (p.done && part.startMs !== null) part.endMs = part.startMs + part.durMs;
      if (p.uri) part.uri = p.uri;
      bytes += part.bytes;
      if (p.error && !this.seenErrors.has(`p${p.n}`)) { this.seenErrors.add(`p${p.n}`); this._problem(`part ${p.n}: ${p.error}`); }
    }
    if (i.state === 'error' && i.error && !this.seenErrors.has(i.error)) {
      this.seenErrors.add(i.error);
      this._problem(`video: ${i.error}`);
      this.active = false;
    }
    this.bytes = bytes;
    this.onchange?.();
    this._scheduleSave();
    return i;
  }

  _rotate() { /* the app starts each new part itself */ }

  async stop() {
    this.stopping = true;
    clearInterval(this.poll);
    if (this.started) {
      try { this.api.recStop(); } catch { /* ignored */ }
      const end = Date.now() + 10000;
      let i = this.info();
      while ((i.state === 'recording' || i.state === 'stopping') && Date.now() < end) {
        await new Promise((r) => setTimeout(r, 200));
        i = this.info();
      }
      this._sync(i);
    }
    this.active = null;
    this.rec.endedAt = new Date().toISOString();
    this.log('end');
    await this.flush();
    return this.rec;
  }
}

// ---------- turning a stored session into files ----------
/** Builds File objects for a session: video parts, JSON log, CSV, setup photo. */
export async function sessionFiles(rec, memChunks = null) {
  const files = [];
  const type = rec.mimeType || 'video/mp4';
  for (const p of rec.where === 'phone' ? [] : rec.parts) {
    let blob;
    const mem = memChunks?.get(p.n);
    try {
      blob = await store.partBlob(rec.id, p.n, type);
      if (mem?.length) blob = new Blob([blob, ...mem], { type });
    } catch {
      blob = new Blob(mem || [], { type });
    }
    if (!blob.size) continue;
    files.push(new File([blob], `${rec.name}-part${p.n}.${rec.ext}`, { type }));
  }
  const json = JSON.stringify({ ...rec.log, id: rec.id, startedAt: rec.startedAt, endedAt: rec.endedAt, mimeType: rec.mimeType, parts: rec.parts, problems: rec.problems }, null, 1);
  files.push(new File([json], `${rec.name}-log.json`, { type: 'application/json' }));
  files.push(new File([logToCsv(rec.log, rec.parts)], `${rec.name}-events.csv`, { type: 'text/csv' }));
  if (rec.setupJpeg) files.push(new File([rec.setupJpeg], `${rec.name}-setup.jpg`, { type: 'image/jpeg' }));
  for (const f of rec.finishes || []) {
    files.push(new File([f.blob], `${rec.name}-finish-${f.name}.jpg`, { type: 'image/jpeg' }));
  }
  return files;
}

/** Shares files with the phone's share sheet, or downloads them. Call straight from a tap. */
export function shareOrDownload(files) {
  const list = Array.isArray(files) ? files : [files];
  // In the Android app (no share sheet, no downloads in its web view): the app saves them.
  const app = globalThis.TrackTimeNative;
  if (app && typeof app.saveFile === 'function') return saveInApp(app, list);
  if (navigator.canShare && navigator.share) {
    let ok = false;
    try { ok = navigator.canShare({ files: list }); } catch { ok = false; }
    if (ok) {
      return navigator.share({ files: list }).then(() => 'shared', (e) => {
        if (e && e.name === 'AbortError') return 'cancelled';
        list.forEach(download);
        return 'downloaded';
      });
    }
  }
  list.forEach(download);
  return Promise.resolve('downloaded');
}

async function saveInApp(app, list) {
  let ok = 0;
  for (const f of list) {
    const bytes = new Uint8Array(await f.arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    let where = '';
    try { where = app.saveFile(f.name, f.type || '', btoa(bin)); } catch { where = ''; }
    if (where) ok++;
  }
  return ok === list.length ? 'saved' : ok ? 'partly' : 'failed';
}

function download(file) {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url; a.download = file.name; a.rel = 'noopener';
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function formatBytes(n) {
  if (n < 1e6) return `${Math.max(1, Math.round(n / 1e3))} KB`;
  if (n < 1e9) return `${Math.round(n / 1e6)} MB`;
  return `${(n / 1e9).toFixed(1)} GB`;
}
