import test from 'node:test';
import assert from 'node:assert/strict';
import { RIDE_TYPES, DEFAULT_RIDE_TYPE, rideTypeId, rideTypeName, usesWorkout } from '../js/rideTypes.js';

test('ride types: Group ride and Rocket first, then the rest', () => {
  assert.deepEqual(RIDE_TYPES.map((t) => t.id), ['group', 'rocket', 'flying', 'standing', 'pursuit']);
  assert.deepEqual(RIDE_TYPES.filter((t) => t.big).map((t) => t.id), ['group', 'rocket']);
  assert.equal(DEFAULT_RIDE_TYPE, 'group');
});

test('ride types: unknown ids fall back to Group ride', () => {
  assert.equal(rideTypeId('rocket'), 'rocket');
  assert.equal(rideTypeId(undefined), 'group');
  assert.equal(rideTypeId('sprint'), 'group');
  assert.equal(rideTypeName('pursuit'), 'Pursuit');
  assert.equal(rideTypeName('nope'), 'Group ride');
});

test('ride types: only Group ride rides the picked workout', () => {
  assert.equal(usesWorkout('group'), true);
  for (const id of ['rocket', 'flying', 'standing', 'pursuit']) assert.equal(usesWorkout(id), false);
});
