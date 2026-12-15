import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LapBoard } from '../js/board.js';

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
