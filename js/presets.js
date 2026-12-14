// Workout presets: the coach's saved workouts, kept on the phone. No browser
// APIs (the storage is passed in, localStorage in the app), so it is tested in
// Node. Rules: docs/workouts.md.
//
// Stored under 'tracktime.presets.v1' as
//   { v: 1, selectedId, presets: [workout, …] }
// where each workout is what parseWorkout (js/workout.js) keeps, with its id.
// The first time, the book holds the Warm-up preset; after that nothing is
// added by itself (a deleted Warm-up stays deleted).
//
// Every change returns a new book and leaves the old one as it was. A workout
// being ridden is a session copy (sessionCopy): edits to it never reach the
// saved preset unless the coach chooses Overwrite or Save as new.

import { parseWorkout, warmupPreset } from './workout.js';

export const PRESETS_KEY = 'tracktime.presets.v1';

const clone = (x) => JSON.parse(JSON.stringify(x));
export const newId = () => `w${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** A fresh book with the Warm-up preset, selected. */
export function seedBook() {
  const w = warmupPreset();
  return { v: 1, selectedId: w.id, presets: [w] };
}

/**
 * Reads the book from storage. Returns { book, note }: note is null, or a
 * short text for the person when something could not be read. A book from a
 * newer TrackTime is opened read-only (book.readOnly), so it is never
 * overwritten with less.
 */
export function loadBook(storage) {
  let raw = null;
  try { raw = storage.getItem(PRESETS_KEY); } catch { /* private mode */ }
  if (raw === null || raw === undefined) return { book: seedBook(), note: null };
  let obj;
  try { obj = JSON.parse(raw); } catch { obj = null; }
  if (!obj || typeof obj !== 'object' || !Array.isArray(obj.presets)) {
    // Keep what was there, in case it can be rescued, and start again.
    try { storage.setItem(`${PRESETS_KEY}.broken`, String(raw)); } catch { /* ignored */ }
    return { book: seedBook(), note: 'Saved workouts could not be read, so the list starts again.' };
  }
  if (obj.v !== undefined && obj.v !== 1) {
    return { book: { ...readable(obj), readOnly: true }, note: 'These workouts are from a newer TrackTime and can only be viewed here.' };
  }
  const book = readable(obj);
  const lost = obj.presets.length - book.presets.length;
  return { book, note: lost ? `${lost} saved ${lost === 1 ? 'workout' : 'workouts'} could not be read and ${lost === 1 ? 'was' : 'were'} left out.` : null };
}

/** The presets that still read as workouts, with ids, in order. */
function readable(obj) {
  const presets = [];
  const ids = new Set();
  for (const p of obj.presets) {
    const r = parseWorkout(p);
    if (!r.workout) continue;
    let id = r.workout.id;
    if (!id || ids.has(id)) id = newId(); // every preset needs its own id
    ids.add(id);
    presets.push({ ...r.workout, id });
  }
  const selectedId = presets.some((p) => p.id === obj.selectedId) ? obj.selectedId : presets[0]?.id ?? null;
  return { v: 1, selectedId, presets };
}

/** Writes the book. Returns false when it could not (read-only, full or private mode). */
export function saveBook(storage, book) {
  if (book.readOnly) return false;
  try {
    storage.setItem(PRESETS_KEY, JSON.stringify({ v: 1, selectedId: book.selectedId, presets: book.presets }));
    return true;
  } catch { return false; }
}

export const getPreset = (book, id) => book.presets.find((p) => p.id === id) ?? null;
export const selectedPreset = (book) => getPreset(book, book.selectedId);

/** "Розминка 2" for a name already in the book (the first free number). */
export function uniqueName(book, name, exceptId = null) {
  const taken = new Set(book.presets.filter((p) => p.id !== exceptId).map((p) => p.name.toLowerCase()));
  if (!taken.has(name.toLowerCase())) return name;
  const base = name.replace(/\s+\d+$/, '');
  for (let n = 2; ; n++) {
    const candidate = `${base} ${n}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

function checkName(name) {
  if (typeof name !== 'string' || !name.trim()) return { error: 'Give the workout a name.' };
  if (name.trim().length > 80) return { error: 'The name can be 80 characters at most.' };
  return { name: name.trim() };
}

function guard(book) {
  return book.readOnly ? { error: 'These workouts are from a newer TrackTime and cannot be changed here.' } : null;
}

/**
 * Adds a workout as a new preset (also "Save as new"), selected. The name is
 * made unique. Returns { book, id } or { error }. select: false keeps the
 * workout picked for Group ride (the Workouts page only manages the list),
 * unless none is picked.
 */
export function createPreset(book, workout, { name = workout?.name, id = newId(), select = true } = {}) {
  const g = guard(book); if (g) return g;
  const n = checkName(name); if (n.error) return n;
  const r = parseWorkout({ ...workout, id, name: n.name });
  if (r.error) return r;
  const preset = { ...r.workout, id, name: uniqueName(book, n.name) };
  return { book: { ...book, presets: [...book.presets, preset], selectedId: pickAfter(book, id, select) }, id };
}

/** Replaces a saved preset with an edited workout ("Overwrite"); keeps its id. */
export function overwritePreset(book, id, workout) {
  const g = guard(book); if (g) return g;
  if (!getPreset(book, id)) return { error: 'That workout is no longer saved.' };
  const n = checkName(workout?.name); if (n.error) return n;
  const r = parseWorkout({ ...workout, id, name: n.name });
  if (r.error) return r;
  const preset = { ...r.workout, id, name: uniqueName(book, n.name, id) };
  return { book: { ...book, presets: book.presets.map((p) => (p.id === id ? preset : p)) }, id };
}

export function renamePreset(book, id, name) {
  const g = guard(book); if (g) return g;
  const p = getPreset(book, id);
  if (!p) return { error: 'That workout is no longer saved.' };
  const n = checkName(name); if (n.error) return n;
  const renamed = { ...p, name: uniqueName(book, n.name, id) };
  return { book: { ...book, presets: book.presets.map((x) => (x.id === id ? renamed : x)) }, id };
}

const pickAfter = (book, id, select) => (select || !getPreset(book, book.selectedId) ? id : book.selectedId);

/** A copy right after the original, named "<name> 2", selected (select: false as in createPreset). */
export function duplicatePreset(book, id, newPresetId = newId(), { select = true } = {}) {
  const g = guard(book); if (g) return g;
  const p = getPreset(book, id);
  if (!p) return { error: 'That workout is no longer saved.' };
  const copy = { ...clone(p), id: newPresetId, name: uniqueName(book, p.name) };
  const at = book.presets.indexOf(p) + 1;
  const presets = [...book.presets.slice(0, at), copy, ...book.presets.slice(at)];
  return { book: { ...book, presets, selectedId: pickAfter(book, newPresetId, select) }, id: newPresetId };
}

/** Moves a preset by `by` places (-1 up, +1 down), stopping at the ends. */
export function movePreset(book, id, by) {
  const g = guard(book); if (g) return g;
  const i = book.presets.findIndex((p) => p.id === id);
  if (i < 0) return { error: 'That workout is no longer saved.' };
  const to = Math.max(0, Math.min(book.presets.length - 1, i + by));
  const presets = [...book.presets];
  presets.splice(to, 0, ...presets.splice(i, 1));
  return { book: { ...book, presets }, id };
}

/** Removes a preset; the selection moves to the next one (or the one before). */
export function deletePreset(book, id) {
  const g = guard(book); if (g) return g;
  const i = book.presets.findIndex((p) => p.id === id);
  if (i < 0) return { error: 'That workout is no longer saved.' };
  const presets = book.presets.filter((p) => p.id !== id);
  const selectedId = book.selectedId === id ? (presets[i] ?? presets[i - 1])?.id ?? null : book.selectedId;
  return { book: { ...book, presets, selectedId }, id };
}

export function selectPreset(book, id) {
  if (!getPreset(book, id)) return { error: 'That workout is no longer saved.' };
  return { book: { ...book, selectedId: id }, id };
}

/**
 * An independent copy of a preset to ride and edit for this session only.
 * presetId says where it came from (for Overwrite and Save as new).
 */
export function sessionCopy(preset) {
  return { ...clone(preset), presetId: preset.id };
}

/** True when a session copy differs from its preset (then offer Overwrite / Save as new). */
export function isChanged(copy, preset) {
  if (!preset) return true;
  const strip = ({ id, presetId, ...rest }) => rest; // eslint-disable-line no-unused-vars
  return JSON.stringify(strip(parseWorkout(copy).workout ?? copy)) !== JSON.stringify(strip(preset));
}
