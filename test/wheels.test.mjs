import test from 'node:test';
import assert from 'node:assert/strict';
import { wheelFill, wheelSplit, wheelsOf, wheelsDiffer } from '../js/wheels.js';

// A bike from the side on a light track: two dark tyres, `spokes` dark spokes `width` px wide in each.
function bike(spokes, width, { w = 100, h = 96, r = 18 } = {}) {
  const px = new Uint8ClampedArray(w * h * 4).fill(190);
  const set = (x, y) => { x = Math.round(x); y = Math.round(y); if (x >= 0 && y >= 0 && x < w && y < h) px.fill(25, (y * w + x) * 4, (y * w + x) * 4 + 3); };
  for (const cx of [r + 3, w - r - 4]) {
    const cy = h - r - 3;
    for (let a = 0; a < 720; a++) for (let k = -1; k <= 1; k += 0.5) set(cx + (r - 1 + k) * Math.cos(a * Math.PI / 360), cy + (r - 1 + k) * Math.sin(a * Math.PI / 360));
    for (let s = 0; s < spokes; s++) for (let q = 0; q < r; q += 0.5) for (let k = -width / 2; k <= width / 2; k += 0.5) {
      const a = s * 2 * Math.PI / spokes;
      set(cx + q * Math.cos(a) - k * Math.sin(a), cy + q * Math.sin(a) + k * Math.cos(a));
    }
  }
  return [px, w, h];
}

test('wheelFill: thin spokes are open, five thick ones and a disc are not', () => {
  const thin = wheelFill(...bike(3, 0)), five = wheelFill(...bike(5, 5)), disc = wheelFill(...bike(40, 4));
  assert.ok(thin < 0.2, `thin ${thin}`);
  assert.ok(five > thin + 0.2, `five ${five}`);
  assert.ok(disc > 0.9, `disc ${disc}`);
});

test('wheelFill says nothing about half a bike or a picture with no wheel', () => {
  assert.equal(wheelFill(...bike(5, 5, { w: 60 })), null);
  assert.equal(wheelFill(new Uint8ClampedArray(100 * 96 * 4).fill(190), 100, 96), null);
});

test('wheelSplit finds two kinds of wheel, not a spread of one', () => {
  const of = (...v) => v.map((wheel) => ({ wheel }));
  assert.deepEqual(wheelSplit(of(0.04, 0.45, 0, 0.07, 0.5, 0.02, 0.38, 0.05, null)), [1, 4, 6]);
  assert.equal(wheelSplit(of(0.05, 0.1, 0.12, 0.15, 0.18, 0.22, 0.27, 0.34)), null);
  assert.equal(wheelSplit(of(0.04, 0, 0.07, 0.02, 0.5, 0.45)), null); // two pictures are not enough
});

test('wheelsDiffer needs a few pictures on each side', () => {
  const a = wheelsOf([{ wheel: 0.05 }, { wheel: 0.1 }, { wheel: 0.02 }]), b = wheelsOf([{ wheel: 0.45 }, { wheel: null }, { wheel: 0.5 }]);
  assert.deepEqual(a, { v: 0.05, n: 3 });
  assert.equal(wheelsDiffer(a, b), false);
  assert.equal(wheelsDiffer(a, wheelsOf([{ wheel: 0.45 }, { wheel: 0.4 }, { wheel: 0.5 }])), true);
  assert.equal(wheelsDiffer(a, undefined), false);
});
