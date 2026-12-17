import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseInfo, pieceSize, beginPacket, dataPacket, parseReply, updateOffer, explainError,
  looksLikeFirmware, sendFirmware,
} from '../js/boardFw.js';

const le32 = (p, at) => p[at] | (p[at + 1] << 8) | (p[at + 2] << 16) | (p[at + 3] << 24 >>> 0);

/** A board that behaves like time_board.ino's UpdateCb; drop(n) loses the n-th data packet. */
function fakeBoard({ drop = () => false, partition = true } = {}) {
  const b = { got: [], size: 0, active: false, asked: false, done: false, listeners: new Set(), n: 0, writes: 0, withResp: 0 };
  const say = (t) => queueMicrotask(() => b.listeners.forEach((f) => f(t)));
  b.io = {
    listen(fn) { b.listeners.add(fn); return () => b.listeners.delete(fn); },
    async write(p, withResponse) {
      b.writes++; if (withResponse) b.withResp++;
      b.biggest = Math.max(b.biggest || 0, p.length);
      const op = String.fromCharCode(p[0]);
      if (op === 'B') {
        if (!partition) { say('err nospace Partition Could Not be Found'); return; }
        b.size = le32(p, 1); b.got = []; b.active = true; b.asked = false; say('ok');
      } else if (op === 'D') {
        if (!b.active) return;
        if (drop(b.n++)) return;
        const off = le32(p, 1);
        if (off !== b.got.length) { if (off > b.got.length && !b.asked) { b.asked = true; say(`need ${b.got.length}`); } return; }
        b.asked = false;
        b.got.push(...p.subarray(5));
      } else if (op === 'E') {
        if (b.got.length !== b.size) { say(`need ${b.got.length}`); return; }
        b.active = false; b.done = true; say('done');
      } else if (op === 'A') { b.active = false; say('ok'); }
    },
  };
  return b;
}

const file = (n) => { const f = new Uint8Array(n); f[0] = 0xe9; for (let i = 1; i < n; i++) f[i] = (i * 31) & 255; return f; };

test('board info and piece sizes', () => {
  assert.deepEqual(parseInfo('fw 3 mtu 517'), { fw: 3, mtu: 517 });
  assert.deepEqual(parseInfo('fw 7'), { fw: 7, mtu: 23 });
  assert.equal(parseInfo(''), null);
  assert.equal(pieceSize(517), 507); // 512-byte writes: Android 13+ crashes on 514
  assert.equal(pieceSize(247), 239);
  assert.equal(pieceSize(23), 15);
  assert.equal(pieceSize(9999), 507);
  assert.equal(pieceSize(515), 507);
  assert.equal(pieceSize(514), 506);
});

test('packets', () => {
  assert.deepEqual([...beginPacket(0x01020304)], [66, 4, 3, 2, 1]);
  assert.deepEqual([...dataPacket(300, Uint8Array.of(9, 8))], [68, 44, 1, 0, 0, 9, 8]);
  assert.deepEqual(parseReply('need 512'), { kind: 'need', offset: 512 });
  assert.deepEqual(parseReply('done'), { kind: 'done' });
  assert.deepEqual(parseReply('link 300 nap'), { kind: 'link' }); // a lap time's link report, not an update answer
  assert.equal(parseReply('err check Magic').why, 'check Magic');
});

test('what to offer', () => {
  assert.equal(updateOffer(null, 3), 'usb');
  assert.equal(updateOffer({ fw: 2 }, 3), 'update');
  assert.equal(updateOffer({ fw: 3 }, 3), 'current');
  assert.equal(updateOffer({ fw: 4 }, 3), 'current');
  assert.equal(updateOffer({ fw: 2 }, null), 'unknown');
  assert.match(explainError('nospace Partition Could Not be Found'), /Minimal SPIFFS/);
  assert.ok(looksLikeFirmware(file(2000)));
  assert.ok(!looksLikeFirmware(Uint8Array.of(1, 2, 3)));
});

test('sends the whole file', async () => {
  const b = fakeBoard();
  const f = file(20000);
  let last = 0;
  await sendFirmware(b.io, f, { mtu: 517, onProgress: (p) => { last = p; } });
  assert.ok(b.done);
  assert.deepEqual(Uint8Array.from(b.got), f);
  assert.equal(last, 1);
  assert.ok(b.withResp >= 2 && b.withResp < b.writes / 4, 'mostly writes without response');
  assert.equal(b.biggest, 512, 'no write over 512 bytes (the app crashed on 514)');
});

test('goes back for lost pieces', async () => {
  const lost = new Set([3, 4, 40]);
  const b = fakeBoard({ drop: (n) => lost.has(n) });
  const f = file(30000);
  await sendFirmware(b.io, f, { mtu: 247 });
  assert.ok(b.done);
  assert.deepEqual(Uint8Array.from(b.got), f);
});

test('the last piece lost: the end asks for it', async () => {
  const f = file(5000);
  const pieces = Math.ceil(f.length / pieceSize(517));
  const b = fakeBoard({ drop: (n) => n === pieces - 1 });
  await sendFirmware(b.io, f, { mtu: 517 });
  assert.deepEqual(Uint8Array.from(b.got), f);
});

test('no spare slot: plain message about the USB upload', async () => {
  const b = fakeBoard({ partition: false });
  await assert.rejects(sendFirmware(b.io, file(4000), { mtu: 517 }), /Minimal SPIFFS/);
});

test('silent board times out', async () => {
  const io = { listen: () => () => {}, write: async () => {} };
  await assert.rejects(sendFirmware(io, file(4000), { timeoutMs: 50 }), /didn't answer/);
});

test('cancel aborts on the board', async () => {
  const b = fakeBoard();
  let k = 0;
  await assert.rejects(sendFirmware(b.io, file(20000), { mtu: 517, isCancelled: () => ++k > 5 }), /cancelled/);
  assert.ok(!b.active && !b.done);
});
