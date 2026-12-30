// What the LED time board shows, pixel by pixel, for the preview on the main
// page. Follows the firmware's drawing (board/time_board/time_board.ino:
// drawTime with SHORT_TIME, the riding-line bar, the Bluetooth dot, the
// WAIT_STYLE 1 dots), so the phone shows what the riders see. No browser APIs
// (tested in Node); js/devicesView.js paints it.

export const BOARD_W = 64;
export const BOARD_H = 32;

/** The firmware's colorFor(), as CSS colours. */
export const BOARD_RGB = {
  g: 'rgb(0,255,0)', o: 'rgb(255,90,0)', r: 'rgb(255,0,0)', p: 'rgb(150,0,255)',
  w: 'rgb(255,255,255)', b: 'rgb(0,60,255)', y: 'rgb(255,200,0)', a: 'rgb(255,150,0)',
};
const colour = (c) => BOARD_RGB[c] || BOARD_RGB.a;
const LINK_DOT = 'rgb(0,0,255)';

// 7-segment bits as in the firmware: a top, b top-right, c bottom-right, d bottom, e bottom-left, f top-left, g middle.
const SEG = [0x3f, 0x06, 0x5b, 0x4f, 0x66, 0x6d, 0x7d, 0x07, 0x7f, 0x6f];
const TOP = 1, H = 30, BAR_W = 3, LEFT_MARGIN = 4;

const charWidth = (ch, w, t) => (/[0-9-]/.test(ch) ? w : ch === '.' || ch === ':' ? t : 0);

/** "23.8" -> "3.8", "1:02.3" -> "2.3"; anything else as is (firmware shortTime). */
export function shortTime(s) {
  const i = s.indexOf('.');
  if (i <= 0 || !/[0-9]/.test(s[i - 1])) return s;
  return s.slice(i - 1);
}

/** A blank frame: one entry per LED, row by row; null = off, else a CSS colour. */
export const blankFrame = () => new Array(BOARD_W * BOARD_H).fill(null);

function rect(f, x, y, w, h, c) {
  for (let yy = Math.max(0, y); yy < Math.min(BOARD_H, y + h); yy++) {
    for (let xx = Math.max(0, x); xx < Math.min(BOARD_W, x + w); xx++) f[yy * BOARD_W + xx] = c;
  }
}

function digit(f, x, bits, w, t, c) {
  const h2 = Math.trunc(H / 2), t2 = Math.trunc(t / 2), y = TOP;
  if (bits & 0x01) rect(f, x, y, w, t, c);
  if (bits & 0x02) rect(f, x + w - t, y, t, h2 + t2, c);
  if (bits & 0x04) rect(f, x + w - t, y + h2 - t2, t, H - h2 + t2, c);
  if (bits & 0x08) rect(f, x, y + H - t, w, t, c);
  if (bits & 0x10) rect(f, x, y + h2 - t2, t, H - h2 + t2, c);
  if (bits & 0x20) rect(f, x, y, t, h2 + t2, c);
  if (bits & 0x40) rect(f, x, y + h2 - t2, w, t, c);
}

/**
 * The frame for a message the app sent ("g|23.8|b", "a|--", "1:02.3").
 * connected: the blue Bluetooth dot in the bottom corner, as on the board.
 */
export function timeFrame(msg, { connected = true, short = true } = {}) {
  const f = blankFrame();
  let s = String(msg ?? '');
  let c = colour('a');
  if (s[0] && s[1] === '|') { c = colour(s[0]); s = s.slice(2); }
  let line = '';
  const bar = s.indexOf('|');
  if (bar >= 0) { line = s[bar + 1] || ''; s = s.slice(0, bar); }
  s = s.slice(0, 15);
  if (short) s = shortTime(s);
  const area = BOARD_W - LEFT_MARGIN - (line ? BAR_W + 2 : 0);
  if (line) rect(f, BOARD_W - BAR_W, 0, BAR_W, BOARD_H, colour(line));
  const chars = [...s].filter((ch) => charWidth(ch, 1, 1));
  const n = chars.length;
  const gap = n <= 3 ? 5 : 2;
  let w = 22, t = 5, total = 0;
  for (; w >= 6; w--) {
    t = w >= 18 ? 5 : w >= 13 ? 4 : 3;
    total = chars.reduce((sum, ch) => sum + charWidth(ch, w, t), 0) + (n > 1 ? (n - 1) * gap : 0);
    if (total <= area) break;
  }
  let x = LEFT_MARGIN + Math.trunc((area - total) / 2);
  for (const ch of chars) {
    const cw = charWidth(ch, w, t);
    if (/[0-9]/.test(ch)) digit(f, x, SEG[ch.charCodeAt(0) - 48], w, t, c);
    else if (ch === '-') digit(f, x, 0x40, w, t, c);
    else if (ch === '.') rect(f, x, TOP + H - t, t, t, c);
    else if (ch === ':') { rect(f, x, TOP + 8, t, t, c); rect(f, x, TOP + H - 8 - t, t, t, c); }
    x += cw + gap;
  }
  if (connected) f[31 * BOARD_W + (line ? 0 : 63)] = LINK_DOT;
  return f;
}

/** The waiting screen (WAIT_STYLE 1): three dots, one bright at a time; step changes every 400 ms. */
export function waitFrame(step = 0) {
  const f = blankFrame();
  const D = 5, G = 7, y = 14, x0 = Math.trunc((BOARD_W - 3 * D - 2 * G) / 2);
  for (let i = 0; i < 3; i++) rect(f, x0 + i * (D + G), y, D, D, i === step % 3 ? colour('a') : 'rgb(51,30,0)');
  return f;
}

/** True once the board has gone to its waiting screen: a lap time shown, NAP_S seconds ago or more. */
export function isWaiting(msg, shownAt, napSec, now) {
  if (!shownAt || !/[0-9]/.test(String(msg ?? ''))) return false;
  return now - shownAt > (napSec || 14) * 1000;
}

/** Number of lit LEDs (tests). */
export const litCount = (f) => f.reduce((n, c) => n + (c ? 1 : 0), 0);

// The firmware's "UPDATE" screen (drawUpdate): Adafruit's 5x7 letters at (14, 6), a bar below.
const GLYPHS = {
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  D: ['11100', '10010', '10001', '10001', '10001', '10010', '11100'],
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
};

/** The board while it takes a firmware update; pct 0..100. */
export function updateFrame(pct = 0) {
  const f = blankFrame();
  [...'UPDATE'].forEach((ch, i) => GLYPHS[ch].forEach((row, y) => [...row].forEach((on, x) => {
    if (on === '1') f[(6 + y) * BOARD_W + 14 + i * 6 + x] = colour('a');
  })));
  const c = colour('b');
  rect(f, 4, 18, 56, 1, c); rect(f, 4, 25, 56, 1, c); rect(f, 4, 18, 1, 8, c); rect(f, 59, 18, 1, 8, c);
  rect(f, 6, 20, Math.round(52 * Math.max(0, Math.min(100, pct)) / 100), 4, c);
  return f;
}
