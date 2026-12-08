// Builder form <-> workout (js/workoutView.js), and the plain sentence under a block.
import test from 'node:test';
import assert from 'node:assert/strict';
import { toForm, fromForm, blockSentence } from '../js/workoutView.js';

const ride = (o) => ({ kind: 'ride', len: '10', unit: 'min', where: 'corridor', mode: 'hold', a: '24.0', b: '', tol: '0.5', instruction: '', voice: {}, countdown: false, name: null, ...o });
const words = (parts) => parts.map(([t]) => t).join('');

test('Hold, Range and Build-up survive a round trip through the form', () => {
  const form = { name: 'Mix', voice: {}, steps: [
    ride({}),
    ride({ mode: 'range', a: '23.0', b: '24.0', len: '8', unit: 'laps', where: 'blue' }),
    ride({ mode: 'build', a: '23.0', b: '20.0', where: 'above' }),
  ] };
  const { workout, error } = fromForm(form);
  assert.equal(error, undefined);
  const back = toForm(workout).steps.map((b) => [b.mode, b.a, b.b, b.unit]);
  assert.deepEqual(back, [['hold', '24.0', '', 'min'], ['range', '23.0', '24.0', 'laps'], ['build', '23.0', '20.0', 'min']]);
});

test('Range or Build-up without a second time says so', () => {
  assert.match(fromForm({ name: 'x', voice: {}, steps: [ride({ mode: 'range', b: '' })] }).error, /range needs two different lap times/);
  assert.match(fromForm({ name: 'x', voice: {}, steps: [ride({ mode: 'build', b: '24.0' })] }).error, /build-up needs two different/);
  assert.match(fromForm({ name: 'x', voice: {}, steps: [ride({ len: '' })] }).error, /Block 1 needs a length/);
});

test('Hold ignores a leftover second time', () => {
  const { workout } = fromForm({ name: 'x', voice: {}, steps: [ride({ b: '20.0' })] });
  assert.equal(workout.intervals[0].targetMs, 24000);
  assert.equal(workout.intervals[0].toleranceMs, 500);
});

test('the block reads as a sentence', () => {
  assert.equal(words(blockSentence(ride({}))), 'Ride 10 minutes in the corridor, every lap 24.0 s. The phone warns when a lap is slower than 24.5 or faster than 23.5.');
  assert.equal(words(blockSentence(ride({ tol: '' }))), 'Ride 10 minutes in the corridor, every lap 24.0 s. No pace warnings.');
  assert.equal(words(blockSentence(ride({ mode: 'range', a: '24.0', b: '23.0', unit: 'laps', len: '1', where: 'blue' }))), 'Ride 1 lap below the blue line, every lap between 23.0 and 24.0 s. The phone warns outside that.');
  assert.match(words(blockSentence(ride({ mode: 'build', a: '23.0', b: '20.0', where: 'above' }))), /^Ride 10 minutes above the blue line, building from 23.0 s to 20.0 s a lap\./);
  assert.match(words(blockSentence({ kind: 'rest', len: '2', unit: 'min' })), /^Rest 2 minutes\./);
});
