// LED time board: shows the lead team's lap time on a 64x32 LED panel driven
// by an ESP32 (firmware: time-board/time_board.ino in the project files).
//
// The phone talks to the board over Bluetooth LE: Web Bluetooth in Chrome (or
// Brave with its flag on), or in the Android app through its native bridge
// window.TrackTimeBoard (TrackBoardPlugin.java), which has no Web Bluetooth. The board has one writable
// characteristic: we write what to show as colour|time|line ("g|23.8|b",
// "a|--"), or "!B<0-255>" to set the brightness, optionally followed by
// "N<seconds>": the lap ignore time, so the board's radio can nap after each
// time ("!B60N14"; older firmware reads just the brightness). We always send
// the whole time; the firmware trims it to "3.8" itself (SHORT_TIME).
//
// Every write waits for the board's reply, and onSent({text, ms}) gets the
// round trip: how long the Bluetooth link took (fast link ~20-60 ms, napping
// link ~0.5-1.2 s). The board shows the text as soon as it arrives.
// Firmware updates go over the same link (js/boardFw.js has the protocol):
// update(bytes) sends a new version; this.info is the board's version, or null
// when its firmware is too old to take updates this way.

export const BOARD_SERVICE = '7a1e0001-5c2b-4d8e-9f00-7472616b7469';
export const BOARD_TEXT = '7a1e0002-5c2b-4d8e-9f00-7472616b7469';

import { BOARD_UPDATE, parseInfo, sendFirmware } from './boardFw.js';

const enc = new TextEncoder();
const dec = new TextDecoder();
const toB64 = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };

/** The app's native Bluetooth bridge, if this page runs inside the app. */
export const nativeBoard = (w = globalThis) => {
  const n = w?.TrackTimeBoard;
  try { return n && typeof n.version === 'function' && n.version() >= 1 ? n : null; } catch { return null; }
};
/** The app's bridge can send firmware updates (TrackBoardPlugin VERSION 2+). */
export const nativeCanUpdate = (n = nativeBoard()) => { try { return !!n && n.version() >= 2; } catch { return false; } };
export const boardSupported = () => !!(nativeBoard() || (typeof navigator !== 'undefined' && navigator.bluetooth));

/**
 * iPhone or iPad. Every browser there runs on Apple's engine, which has no Web
 * Bluetooth: it comes from the Bluefy browser or a Safari extension (beacio),
 * and then navigator.bluetooth works here like in Chrome.
 */
export const isApplePhone = (n = globalThis.navigator) => !!n
  && (/iPhone|iPad|iPod/.test(n.userAgent || '') || (n.platform === 'MacIntel' && n.maxTouchPoints > 1)); // iPadOS says it's a Mac

export class LapBoard {
  constructor({ onState, onSent, onLink } = {}) {
    this.onState = onState;
    this.onSent = onSent;
    this.onLink = onLink;
    this.device = null;
    this.char = null;
    this.state = 'off';        // off | connecting | on | lost
    this.last = '--';          // last text asked for, re-sent after a reconnect
    this.busy = false;
    this.next = null;
    this.napSec = null;        // lap ignore time sent with the brightness
    this.retry = 0;
    this.timer = 0;
    this.wanted = false;       // user asked to be connected
    this.showing = null;       // the last text written to the board (a test sample too), for the preview
    this.shownAt = 0;          // when it was written (the board's waiting screen follows NAP_S later)
    this.testTimer = 0;
    this.info = null;          // { fw, mtu } of the connected board; null = can't update by Bluetooth
    this.upd = null;           // web: the update characteristic
    this.updating = false;
    this.updListeners = new Set();
    // Firmware 4 says, with each lap time, how often the link checked in when
    // the time arrived: "link 15", or "link 300 nap" (the radio was napping).
    this.updListeners.add((t) => {
      const m = /^link\s+(\d+)(\s+nap)?/.exec(String(t).trim());
      if (m) this.onLink?.({ ms: Number(m[1]), napping: !!m[2] });
    });
    this.native = nativeBoard();
    if (this.native) {
      // The app pushes its state here; a fresh 'on' gets the current text.
      globalThis.__ttBoard = (st) => {
        const was = this.state;
        this.state = st.state;
        this.nativeName = st.name || '';
        this.info = parseInfo(st.info);
        this.emit(st.detail || '');
        if (st.state === 'on' && was !== 'on') this.resend();
      };
      globalThis.__ttBoardSent = (r) => this.onSent?.(r);
      // Update traffic: { wrote: ok } after each write, { note: text } from the board.
      globalThis.__ttBoardUpd = (m) => {
        if ('wrote' in m) { const w = this.nativeWrote; this.nativeWrote = null; w?.(m.wrote); }
        if (m.note != null) this.updListeners.forEach((f) => f(m.note));
      };
      try { const st = JSON.parse(this.native.state()); this.state = st.state; this.nativeName = st.name || ''; this.info = parseInfo(st.info); } catch { /* keep off */ }
    }
  }

  emit(detail = '') {
    this.onState?.({ state: this.state, name: this.native ? this.nativeName : this.device?.name || '', detail, text: this.last, info: this.info, updating: this.updating });
  }

  /** Must be called from a click: the browser shows its device picker. */
  async connect() {
    if (this.native) { this.wanted = true; this.native.connect(); return; }
    if (!boardSupported()) throw new Error('This browser has no Bluetooth. Use Chrome on Android, or Brave with Web Bluetooth turned on.');
    const device = await navigator.bluetooth.requestDevice({ filters: [{ services: [BOARD_SERVICE] }] });
    this.useDevice(device);
    await this.open();
  }

  /** Reconnect to a board picked in an earlier visit, if the browser allows it. */
  async restore() {
    if (this.native) return this.state === 'on';
    if (!navigator.bluetooth?.getDevices) return false;
    try {
      const devs = await navigator.bluetooth.getDevices();
      const d = devs.find((x) => /TrackTime/i.test(x.name || '')) || null;
      if (!d) return false;
      this.useDevice(d);
      this.open().catch(() => {});
      return true;
    } catch { return false; }
  }

  useDevice(device) {
    if (this.device === device) return;
    this.device?.removeEventListener('gattserverdisconnected', this.onLost);
    this.device = device;
    this.onLost = () => this.lost();
    device.addEventListener('gattserverdisconnected', this.onLost);
  }

  async open() {
    if (!this.device) return;
    this.wanted = true;
    clearTimeout(this.timer);
    this.state = 'connecting'; this.emit();
    try {
      const server = await this.device.gatt.connect();
      const svc = await server.getPrimaryService(BOARD_SERVICE);
      this.char = await svc.getCharacteristic(BOARD_TEXT);
      await this.openUpdate(svc);
      this.state = 'on'; this.retry = 0; this.emit();
      this.resend();
    } catch (e) {
      this.char = null;
      this.lost(e?.message);
    }
  }

  /** Web: the update characteristic and the board's version (older firmware has neither). */
  async openUpdate(svc) {
    this.upd = null; this.info = null;
    try {
      const upd = await svc.getCharacteristic(BOARD_UPDATE);
      this.info = parseInfo(dec.decode(await upd.readValue()));
      upd.addEventListener('characteristicvaluechanged', (e) => {
        const t = dec.decode(e.target.value);
        this.updListeners.forEach((f) => f(t));
      });
      await upd.startNotifications();
      this.upd = upd;
    } catch { /* firmware without updates over Bluetooth */ }
  }

  /** Can this board take an update from here? */
  canUpdate() {
    return this.state === 'on' && !!this.info && (this.native ? nativeCanUpdate(this.native) : !!this.upd);
  }

  /**
   * Sends a new firmware (bytes of the .bin). Lap times wait meanwhile; the
   * board restarts when it is done and the link comes back by itself.
   */
  async update(bytes, { onProgress, isCancelled } = {}) {
    if (!this.canUpdate()) throw new Error('Connect the board first.');
    if (this.upd) { try { this.info = parseInfo(dec.decode(await this.upd.readValue())) || this.info; } catch { /* keep the one from connecting */ } }
    const io = {
      listen: (fn) => { this.updListeners.add(fn); return () => this.updListeners.delete(fn); },
      write: (data, withResponse) => this.native
        ? new Promise((res, rej) => {
          this.nativeWrote = (ok) => (ok ? res() : rej(new Error('Bluetooth write failed. Keep the board close and try again.')));
          this.native.updWrite(toB64(data), !!withResponse);
        })
        : (withResponse || !this.upd.writeValueWithoutResponse ? this.upd.writeValueWithResponse?.(data) ?? this.upd.writeValue(data) : this.upd.writeValueWithoutResponse(data)),
    };
    this.updating = true; this.emit();
    try {
      await sendFirmware(io, bytes, { mtu: this.info.mtu, onProgress, isCancelled });
    } finally {
      this.updating = false; this.nativeWrote = null; this.emit();
    }
  }

  lost(detail) {
    this.char = null;
    this.upd = null;
    if (!this.wanted) { this.state = 'off'; this.emit(); return; }
    this.state = 'lost'; this.emit(detail || 'Reconnecting…');
    clearTimeout(this.timer);
    const wait = Math.min(15000, 1000 * 2 ** this.retry++);
    this.timer = setTimeout(() => this.open(), wait);
  }

  disconnect() {
    this.wanted = false;
    if (this.native) { this.native.disconnect(); return; }
    clearTimeout(this.timer);
    try { this.device?.gatt?.disconnect(); } catch { /* already gone */ }
    this.char = null;
    this.state = 'off'; this.emit();
  }

  /** Show text on the board (only the newest text is kept while a write is in flight). */
  show(text, force = false) {
    // force: a new lap with the same time as the last one still goes out, so
    // the board leaves its waiting screen and the riders see their time.
    if (!force && String(text) === this.last && this.state === 'on') return; // nothing new
    this.last = String(text);
    if (this.testTimer) return; // the test puts it back when it ends
    this.write(this.last);
  }

  /** After a (re)connect: brightness, then the current text. */
  resend() {
    if (this.level != null) this.write(this.config());
    this.write(this.last);
  }

  config() { return `!B${this.level}${this.napSec ? `N${this.napSec}` : ''}`; }

  brightness(level) {
    this.level = Math.max(0, Math.min(255, Math.round(level)));
    this.write(this.config());
  }

  /** Lap ignore time (s): after each time the board's radio naps until shortly before the next lap can come. */
  nap(sec) {
    this.napSec = Math.max(3, Math.min(60, Math.round(sec))) || null;
    if (this.level != null) this.write(this.config());
  }

  /** Board Test: sample times in three colours, a second each, then what was there. */
  test(samples = ['g|23.8|b', 'o|24.6|y', 'p|22.9|r']) {
    if (this.state !== 'on' || this.updating) return;
    clearTimeout(this.testTimer);
    let i = 0;
    const step = () => {
      if (this.state !== 'on') return;
      if (i < samples.length) { this.write(samples[i++]); this.testTimer = setTimeout(step, 1000); }
      else { this.testTimer = 0; this.write(this.last); }
    };
    step();
  }

  get testing() { return !!this.testTimer; }

  async write(text) {
    if (this.updating) return; // the board is busy; resend() follows its restart
    if (!String(text).startsWith('!') && this.state === 'on') {
      this.showing = String(text); this.shownAt = Date.now();
      this.onShow?.();
    }
    if (this.native) { if (this.state === 'on') this.native.write(text); return; }
    if (!this.char) return;
    if (this.busy) { this.next = text; return; }
    this.busy = true;
    try {
      const data = enc.encode(text);
      const t0 = performance.now();
      // With the board's reply, so the round trip can be measured (the board
      // shows the text when it arrives; the reply only holds back the next write).
      if (this.char.writeValueWithResponse) await this.char.writeValueWithResponse(data);
      else await this.char.writeValue(data);
      this.onSent?.({ text, ms: Math.round(performance.now() - t0) });
    } catch (e) {
      this.emit(`Send failed: ${e?.message || e}`);
    } finally {
      this.busy = false;
      if (this.next !== null) { const n = this.next; this.next = null; this.write(n); }
    }
  }
}
