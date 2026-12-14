// Ride types: what the TrackTime button asks first (the Ride type page).
// Only Group ride rides a workout or Free riding (picked on its own step,
// the Workouts list); the others time laps like Free riding for now.
// No browser APIs: tested in Node.

export const RIDE_TYPES = [
  { id: 'group', name: 'Group ride', sub: 'Free riding or a workout, picked next', big: true },
  { id: 'rocket', name: 'Rocket', sub: '3 riders: 2 laps to wind up, then one lead lap each', big: true },
  { id: 'flying', name: 'Flying lap', sub: 'Wind up, then one timed lap at full speed' },
  { id: 'standing', name: 'Standing start', sub: 'From a standstill, like a 500 m or kilo effort' },
  { id: 'pursuit', name: 'Pursuit', sub: 'Set distance, laps counted down to the finish' },
];

export const DEFAULT_RIDE_TYPE = 'group';

/** A known ride type id, or the default for anything else (old settings, typos). */
export function rideTypeId(id) {
  return RIDE_TYPES.some((t) => t.id === id) ? id : DEFAULT_RIDE_TYPE;
}

export function rideTypeName(id) {
  return RIDE_TYPES.find((t) => t.id === rideTypeId(id)).name;
}

/** Whether this ride type rides the workout picked on the Workouts list. */
export function usesWorkout(id) {
  return rideTypeId(id) === 'group';
}
