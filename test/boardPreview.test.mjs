import { test } from 'node:test';
import assert from 'node:assert/strict';
import { timeFrame, waitFrame, shortTime, isWaiting, litCount, BOARD_RGB, BOARD_W } from '../js/boardPreview.js';

const at = (f, x, y) => f[y * BOARD_W + x];

test('short time like the firmware', () => {
  assert.equal(shortTime('23.8'), '3.8');
  assert.equal(shortTime('1:02.3'), '2.3');
  assert.equal(shortTime('9.9'), '9.9');
  assert.equal(shortTime('--'), '--');
  assert.equal(shortTime('.5'), '.5');
});

test('"g|23.8|b": green 3.8, blue bar on the right, link dot bottom-left', () => {
  const f = timeFrame('g|23.8|b');
  assert.equal(at(f, 62, 10), BOARD_RGB.b, 'bar');
  assert.equal(at(f, 0, 31), 'rgb(0,0,255)', 'link dot moves left with a bar');
  // "3.8": 4 empty columns on the left, then 20 px digits, 5 px gaps = 55 px, left of the bar
  assert.equal(at(f, 3, 1), null, 'left margin');
  assert.equal(at(f, 4, 1), BOARD_RGB.g, 'top of the 3');
  assert.equal(at(f, 4, 10), null, 'a 3 has no top-left stroke');
  assert.equal(at(f, 29, 28), BOARD_RGB.g, 'the dot');
  assert.equal(at(f, 34, 10), null, 'gap after the dot');
  assert.equal(at(f, 39, 10), BOARD_RGB.g, 'left stroke of the 8');
});

test('no colour: amber; no bar: link dot bottom-right', () => {
  const f = timeFrame('--');
  assert.equal(at(f, 63, 31), 'rgb(0,0,255)');
  assert.ok(f.some((c) => c === BOARD_RGB.a));
  assert.equal(at(f, 62, 10), null);
  assert.equal(timeFrame('--', { connected: false })[63 * 1 + 31 * BOARD_W], null);
});

test('long text shrinks to fit', () => {
  const f = timeFrame('w|1:02.3', { short: false });
  assert.ok(litCount(f) > 100);
  assert.ok(litCount(timeFrame('w|1:02.3')) > litCount(f), 'the short time (2.3) gets bigger digits');
});

test('waiting dots and when they show', () => {
  assert.notEqual(litCount(waitFrame(0)), 0);
  assert.notDeepEqual(waitFrame(0), waitFrame(1));
  assert.equal(isWaiting('g|23.8', 1000, 14, 1000 + 14001), true);
  assert.equal(isWaiting('g|23.8', 1000, 14, 1000 + 13000), false);
  assert.equal(isWaiting('a|--', 1000, 14, 99999), false);
  assert.equal(isWaiting('g|23.8', 0, 14, 99999), false);
});

test('update screen fills its bar', async () => {
  const { updateFrame } = await import('../js/boardPreview.js');
  assert.ok(litCount(updateFrame(100)) > litCount(updateFrame(0)));
  assert.equal(updateFrame(0)[6 * BOARD_W + 14], BOARD_RGB.a, 'U starts at (14, 6)');
});
