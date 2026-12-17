// Time board firmware updates over Bluetooth: the packets, the board's answers
// and the send loop. No browser APIs (tested in Node); js/board.js gives it a
// way to write to the board and to hear its notifications.
//
// The board (board/time_board/time_board.ino) has an update characteristic
// next to the text one. Reading it gives "fw <version> mtu <link MTU>".
// Writes, byte 0 says what it is, numbers little-endian:
//   'B' + size (4)              start an update of that many bytes
//   'D' + offset (4) + bytes    a piece of the file
//   'E'                         the end: the board checks it and restarts
//   'A'                         abort
// The board notifies "ok", "need <offset>" (a piece went missing: go back
// there), "done" (restarting into the new version) or "err <why>".
// Older firmware has no update characteristic: it needs one USB upload.

export const BOARD_UPDATE = '7a1e0003-5c2b-4d8e-9f00-7472616b7469';

/** "fw 3 mtu 517" -> { fw: 3, mtu: 517 }; anything else -> null. */
export function parseInfo(text) {
  const m = /fw\s+(\d+)(?:\s+mtu\s+(\d+))?/.exec(String(text || ''));
  return m ? { fw: Number(m[1]), mtu: m[2] ? Number(m[2]) : 23 } : null;
}

/** Most bytes one Bluetooth write may carry: Android (13+) throws on more, and Chrome refuses it. */
export const MAX_WRITE = 512;

/** Bytes of file per 'D' packet for a link MTU (3 bytes ATT header, 5 ours), never over MAX_WRITE in all. */
export const pieceSize = (mtu) => Math.max(12, Math.min((Number(mtu) || 23) - 3, MAX_WRITE) - 5);

const le32 = (out, at, v) => { out[at] = v & 255; out[at + 1] = (v >>> 8) & 255; out[at + 2] = (v >>> 16) & 255; out[at + 3] = (v >>> 24) & 255; };
export function beginPacket(size) { const p = new Uint8Array(5); p[0] = 66; le32(p, 1, size); return p; }
export function dataPacket(offset, bytes) { const p = new Uint8Array(5 + bytes.length); p[0] = 68; le32(p, 1, offset); p.set(bytes, 5); return p; }
export const endPacket = () => Uint8Array.of(69);
export const abortPacket = () => Uint8Array.of(65);

/** The board's notification -> { kind: 'ok'|'need'|'done'|'err'|'link', offset?, why? }. */
export function parseReply(text) {
  const s = String(text || '').trim();
  // "link 15" / "link 300 nap": sent with each lap time (firmware 4), not an update answer.
  if (/^link\s+\d+/.test(s)) return { kind: 'link' };
  const need = /^need\s+(\d+)/.exec(s);
  if (need) return { kind: 'need', offset: Number(need[1]) };
  if (s === 'ok' || s === 'done') return { kind: s };
  return { kind: 'err', why: s.replace(/^err\s*/, '') || 'no answer' };
}

/** A firmware file the board can take: ESP32 app images start with 0xE9. */
export const looksLikeFirmware = (bytes) => bytes?.length > 1024 && bytes[0] === 0xe9;

/**
 * What to offer. board: parseInfo() of the connected board, or null when its
 * firmware has no update characteristic; latest: the version built from main
 * (null if unknown).
 */
export function updateOffer(board, latest) {
  if (!board) return 'usb';
  if (latest == null) return 'unknown';
  return board.fw < latest ? 'update' : 'current';
}

/** Plain words for the board's "err ..." reasons. */
export function explainError(why) {
  const s = String(why || '');
  if (/nospace|partition|begin/i.test(s)) {
    return "The board has no room for updates yet. Upload once by USB cable in Arduino IDE with Tools > Partition Scheme > \"Minimal SPIFFS (1.9MB APP with OTA)\"; after that updates come from here.";
  }
  if (/check|magic|verify/i.test(s)) return `The board didn't accept the file (${s}). It keeps its old version.`;
  return `Update failed: ${s}. The board keeps its old version.`;
}

/**
 * Sends a firmware file. io: { write(bytes, withResponse) -> Promise,
 * listen(fn) -> unlisten } where fn gets each notification as text.
 * Every SYNC-th piece is written with a response so the phone never runs far
 * ahead of the board. Resolves when the board says "done"; throws an Error
 * with a plain message otherwise.
 */
export async function sendFirmware(io, bytes, { mtu = 23, onProgress, timeoutMs = 15000, sync = 16, isCancelled } = {}) {
  const replies = [];
  let wake = null;
  let need = null;
  const unlisten = io.listen((text) => {
    const r = parseReply(text);
    if (r.kind === 'link') return;
    if (r.kind === 'need') need = r.offset; // handled in the send loop
    replies.push(r);
    wake?.();
  });
  const answer = async (want) => {
    const until = Date.now() + timeoutMs;
    for (;;) {
      const i = replies.findIndex((r) => want.includes(r.kind) || r.kind === 'err');
      if (i >= 0) return replies.splice(0, i + 1).pop();
      const left = until - Date.now();
      if (left <= 0) throw new Error("The board didn't answer. Keep it close to the phone and try again.");
      await new Promise((res) => { wake = res; setTimeout(res, Math.min(left, 500)); });
      wake = null;
    }
  };
  const dropNeeds = () => { for (let i = replies.length - 1; i >= 0; i--) if (replies[i].kind === 'need') replies.splice(i, 1); };
  const fail = (r) => { throw new Error(explainError(r.why)); };
  try {
    await io.write(beginPacket(bytes.length), true);
    const first = await answer(['ok']);
    if (first.kind === 'err') fail(first);
    replies.length = 0;
    const size = pieceSize(mtu);
    let off = 0, n = 0, ends = 0;
    for (;;) {
      while (off < bytes.length || need != null) {
        if (isCancelled?.()) { await io.write(abortPacket(), true).catch(() => {}); throw new Error('Update cancelled. The board keeps its old version.'); }
        const err = replies.find((r) => r.kind === 'err');
        if (err) fail(err);
        if (need != null) { off = need; need = null; dropNeeds(); }
        const piece = bytes.subarray(off, off + size);
        await io.write(dataPacket(off, piece), ++n % sync === 0);
        off += piece.length;
        onProgress?.(off / bytes.length);
      }
      dropNeeds();
      await io.write(endPacket(), true);
      const r = await answer(['done', 'need']);
      if (r.kind === 'done') return;
      if (r.kind === 'err') fail(r);
      if (++ends > 5) throw new Error('The board kept missing pieces. Try again closer to it.');
      off = r.offset; need = null; // resend from where the board is
    }
  } finally {
    unlisten?.();
  }
}
