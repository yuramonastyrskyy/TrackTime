import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LapBoard, isApplePhone, BOARD_TEXT } from '../js/board.js';

test('board: the same text is not sent twice, unless forced (a new lap with the same time)', async () => {
  const sent = [];
  const b = new LapBoard({ onSent: (r) => sent.push(r.text) });
  b.char = { writeValueWithResponse: async () => {} };
  b.state = 'on';
  b.show('g|24.3');
  await new Promise((r) => setTimeout(r, 0));
  b.show('g|24.3');
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(sent, ['g|24.3']);
  b.show('g|24.3', true);
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(sent, ['g|24.3', 'g|24.3']);
});

test('board: firmware 4 says the link interval with each lap time', () => {
  const got = [];
  const b = new LapBoard({ onLink: (r) => got.push(r) });
  b.updListeners.forEach((f) => { f('link 15'); f('link 300 nap'); f('ok'); });
  assert.deepEqual(got, [{ ms: 15, napping: false }, { ms: 300, napping: true }]);
});

test('board: iPhone and iPad are recognised, Android and Mac are not', () => {
  const ua = (userAgent, platform = '', maxTouchPoints = 0) => isApplePhone({ userAgent, platform, maxTouchPoints });
  assert.equal(ua('Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)'), true);
  assert.equal(ua('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 'MacIntel', 5), true); // iPadOS
  assert.equal(ua('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 'MacIntel', 0), false);
  assert.equal(ua('Mozilla/5.0 (Linux; Android 17; Pixel 6)', 'Linux armv8l', 5), false);
  assert.equal(isApplePhone(undefined), false);
});

test('board: connects and shows a lap in a browser with only the basic Web Bluetooth calls (no getDevices, plain writeValue)', async () => {
  const wrote = [];
  const char = { writeValue: async (d) => { wrote.push(new TextDecoder().decode(d)); } };
  const svc = { getCharacteristic: async (id) => { if (id === BOARD_TEXT) return char; throw new Error('none'); } };
  const device = { name: 'TrackTime Board', addEventListener() {}, gatt: { connect: async () => ({ getPrimaryService: async () => svc }) } };
  const had = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { bluetooth: { requestDevice: async () => device } } });
  try {
    const b = new LapBoard();
    assert.equal(await b.restore(), false);
    await b.connect();
    assert.equal(b.state, 'on');
    b.show('g|23.8|b');
    await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual(wrote, ['--', 'g|23.8|b']);
  } finally { if (had) Object.defineProperty(globalThis, 'navigator', had); else delete globalThis.navigator; }
});
