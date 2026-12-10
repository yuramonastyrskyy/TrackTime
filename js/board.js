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

export const BOARD_SERVICE = '7a1e0001-5c2b-4d8e-9f00-7472616b7469';
export const BOARD_TEXT = '7a1e0002-5c2b-4d8e-9f00-7472616b7469';

const enc = new TextEncoder();

/** The app's native Bluetooth bridge, if this page runs inside the app. */
export const nativeBoard = (w = globalThis) => {
  const n = w?.TrackTimeBoard;
  try { return n && typeof n.version === 'function' && n.version() >= 1 ? n : null; } catch { return null; }
};
export const boardSupported = () => !!(nativeBoard() || (typeof navigator !== 'undefined' && navigator.bluetooth));

export class LapBoard {
  constructor({ onState, onSent } = {}) {
    this.onState = onState;
    this.onSent = onSent;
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
    this.native = nativeBoard();
    if (this.native) {
      // The app pushes its state here; a fresh 'on' gets the current text.
      globalThis.__ttBoard = (st) => {
        const was = this.state;
        this.state = st.state;
        this.nativeName = st.name || '';
        this.emit(st.detail || '');
        if (st.state === 'on' && was !== 'on') this.resend();
      };
      globalThis.__ttBoardSent = (r) => this.onSent?.(r);
      try { const st = JSON.parse(this.native.state()); this.state = st.state; this.nativeName = st.name || ''; } catch { /* keep off */ }
    }
  }

  emit(detail = '') {
    this.onState?.({ state: this.state, name: this.native ? this.nativeName : this.device?.name || '', detail, text: this.last });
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
      this.state = 'on'; this.retry = 0; this.emit();
      this.resend();
    } catch (e) {
      this.char = null;
      this.lost(e?.message);
    }
  }

  lost(detail) {
    this.char = null;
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
  show(text) {
    if (String(text) === this.last && this.state === 'on') return; // nothing new
    this.last = String(text);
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

  async write(text) {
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
