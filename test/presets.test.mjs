// Tests for workout presets (js/presets.js): the seed, saving and loading,
// create / rename / duplicate / delete / select, overwrite or save as new, and
// session copies that never change the saved preset.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PRESETS_KEY, loadBook, saveBook, seedBook, createPreset, overwritePreset, renamePreset, duplicatePreset,
  deletePreset, selectPreset, movePreset, sessionCopy, isChanged, getPreset, selectedPreset, uniqueName,
} from '../js/presets.js';
import { warmupPreset } from '../js/workout.js';

/** A localStorage stand-in. */
function memStorage(init = {}, { failWrites = false } = {}) {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { if (failWrites) throw new Error('QuotaExceededError'); m.set(k, String(v)); },
    map: m,
  };
}
const sprint = { name: 'Sprint', intervals: [{ durationMs: 120000, targetMs: 18000, toleranceMs: 300, position: 'above' }] };
const ok = (r) => { assert.ok(!r.error, r.error); return r; };

test('the first time there is the Warm-up, selected', () => {
  const { book, note } = loadBook(memStorage());
  assert.equal(note, null);
  assert.deepEqual(book.presets.map((p) => p.name), ['Розминка']);
  assert.deepEqual(selectedPreset(book), warmupPreset());
});

test('saved and loaded back as it was; a deleted Warm-up stays deleted', () => {
  const s = memStorage();
  let { book } = ok(createPreset(seedBook(), sprint, { id: 'w1' }));
  book = ok(deletePreset(book, 'warmup')).book;
  assert.equal(saveBook(s, book), true);
  assert.equal(JSON.parse(s.getItem(PRESETS_KEY)).v, 1);
  const back = loadBook(s).book;
  assert.deepEqual(back, book);
  assert.deepEqual(back.presets.map((p) => p.name), ['Sprint']);
  // Even with nothing left, the Warm-up does not come back.
  saveBook(s, ok(deletePreset(back, 'w1')).book);
  assert.deepEqual(loadBook(s).book.presets, []);
});

test('unreadable storage starts again and keeps the old text aside', () => {
  const s = memStorage({ [PRESETS_KEY]: '{not json' });
  const { book, note } = loadBook(s);
  assert.match(note, /could not be read/);
  assert.deepEqual(book, seedBook());
  assert.equal(s.getItem(`${PRESETS_KEY}.broken`), '{not json');
});

test('a preset that no longer reads is left out, the rest kept', () => {
  const bad = { id: 'old', name: 'Old', intervals: [{ durationMs: 60000, targetMs: 4 }] }; // shorthand from an early draft
  const s = memStorage({ [PRESETS_KEY]: JSON.stringify({ v: 1, selectedId: 'old', presets: [bad, warmupPreset()] }) });
  const { book, note } = loadBook(s);
  assert.match(note, /1 saved workout could not be read/);
  assert.deepEqual(book.presets.map((p) => p.id), ['warmup']);
  assert.equal(book.selectedId, 'warmup');
});

test('a book from a newer TrackTime is read-only and never overwritten', () => {
  const raw = JSON.stringify({ v: 2, selectedId: 'warmup', presets: [warmupPreset()] });
  const s = memStorage({ [PRESETS_KEY]: raw });
  const { book, note } = loadBook(s);
  assert.equal(book.readOnly, true);
  assert.match(note, /newer TrackTime/);
  assert.match(createPreset(book, sprint).error, /newer TrackTime/);
  assert.match(deletePreset(book, 'warmup').error, /newer TrackTime/);
  assert.equal(saveBook(s, book), false);
  assert.equal(s.getItem(PRESETS_KEY), raw);
  assert.ok(selectPreset(book, 'warmup').book); // choosing one to ride is fine
});

test('saving when storage is full or private says so', () => {
  assert.equal(saveBook(memStorage({}, { failWrites: true }), seedBook()), false);
  assert.deepEqual(loadBook({ getItem: () => { throw new Error('private'); } }).book, seedBook());
});

test('create: named, checked, made unique and selected', () => {
  const r = ok(createPreset(seedBook(), sprint, { id: 'w1' }));
  assert.equal(r.book.selectedId, 'w1');
  assert.equal(getPreset(r.book, 'w1').intervals[0].targetMs, 18000);
  assert.equal(ok(createPreset(r.book, sprint, { id: 'w2' })).book.presets[2].name, 'Sprint 2');
  assert.match(createPreset(seedBook(), sprint, { name: '  ' }).error, /name/);
  assert.match(createPreset(seedBook(), sprint, { name: 'x'.repeat(81) }).error, /80/);
  assert.match(createPreset(seedBook(), { name: 'Bad', intervals: [{ durationMs: 60000, targetMs: 12900 }] }).error, /target must be/);
});

test('unique names count up and ignore case', () => {
  const book = { presets: [{ id: 'a', name: 'Розминка' }, { id: 'b', name: 'Розминка 2' }] };
  assert.equal(uniqueName(book, 'розминка'), 'розминка 3');
  assert.equal(uniqueName(book, 'Розминка 2'), 'Розминка 3');
  assert.equal(uniqueName(book, 'Розминка', 'a'), 'Розминка'); // its own name is free
  assert.equal(uniqueName(book, 'Спринт'), 'Спринт');
});

test('rename, duplicate, delete and select', () => {
  let book = ok(createPreset(seedBook(), sprint, { id: 'w1' })).book;
  book = ok(renamePreset(book, 'w1', ' Sprint 18 ')).book;
  assert.equal(getPreset(book, 'w1').name, 'Sprint 18');
  assert.match(renamePreset(book, 'w1', '').error, /name/);
  // Duplicate lands right after the original, selected, with its own id.
  book = ok(duplicatePreset(book, 'warmup', 'w2')).book;
  assert.deepEqual(book.presets.map((p) => [p.id, p.name]), [['warmup', 'Розминка'], ['w2', 'Розминка 2'], ['w1', 'Sprint 18']]);
  assert.equal(book.selectedId, 'w2');
  assert.deepEqual(getPreset(book, 'w2').intervals, getPreset(book, 'warmup').intervals);
  // Deleting the selected one selects the next, else the one before.
  book = ok(deletePreset(book, 'w2')).book;
  assert.equal(book.selectedId, 'w1');
  book = ok(deletePreset(book, 'w1')).book;
  assert.equal(book.selectedId, 'warmup');
  book = ok(deletePreset(book, 'warmup')).book;
  assert.equal(book.selectedId, null);
  assert.match(deletePreset(book, 'warmup').error, /no longer saved/);
  assert.match(selectPreset(book, 'nope').error, /no longer saved/);
});

test('the Workouts page keeps the pick: add and duplicate with select false', () => {
  let book = seedBook(); // Warm-up picked
  book = ok(createPreset(book, sprint, { id: 'w1', select: false })).book;
  assert.equal(book.selectedId, 'warmup');
  book = ok(duplicatePreset(book, 'w1', 'w2', { select: false })).book;
  assert.equal(book.selectedId, 'warmup');
  assert.deepEqual(book.presets.map((p) => p.id), ['warmup', 'w1', 'w2']);
  // With nothing picked, the new one is picked (as loading the list would do).
  book = ok(deletePreset(ok(deletePreset(ok(deletePreset(book, 'warmup')).book, 'w1')).book, 'w2')).book;
  assert.equal(book.selectedId, null);
  book = ok(createPreset(book, sprint, { id: 'w3', select: false })).book;
  assert.equal(book.selectedId, 'w3');
});

test('move up and down, stopping at the ends; the pick stays', () => {
  let book = ok(createPreset(seedBook(), sprint, { id: 'w1' })).book;
  book = ok(createPreset(book, { ...sprint, name: 'Long' }, { id: 'w2' })).book;
  const order = (b) => b.presets.map((p) => p.id);
  book = ok(movePreset(book, 'w2', -1)).book;
  assert.deepEqual(order(book), ['warmup', 'w2', 'w1']);
  book = ok(movePreset(book, 'w2', -1)).book;
  assert.deepEqual(order(book), ['w2', 'warmup', 'w1']);
  book = ok(movePreset(book, 'w2', -1)).book; // already first
  assert.deepEqual(order(book), ['w2', 'warmup', 'w1']);
  book = ok(movePreset(book, 'warmup', 1)).book;
  assert.deepEqual(order(book), ['w2', 'w1', 'warmup']);
  assert.equal(book.selectedId, 'w2');
  assert.match(movePreset(book, 'nope', 1).error, /no longer saved/);
  assert.match(movePreset({ ...book, readOnly: true }, 'w1', 1).error, /newer TrackTime/);
});

test('every change leaves the old book as it was', () => {
  const book = seedBook();
  const before = JSON.stringify(book);
  createPreset(book, sprint);
  duplicatePreset(book, 'warmup');
  renamePreset(book, 'warmup', 'Other');
  deletePreset(book, 'warmup');
  movePreset(createPreset(book, sprint).book, 'warmup', 1);
  movePreset(book, 'warmup', 1);
  overwritePreset(book, 'warmup', { ...warmupPreset(), name: 'Changed' });
  assert.equal(JSON.stringify(book), before);
});

test('session copy: edits never reach the saved preset', () => {
  const book = seedBook();
  const preset = selectedPreset(book);
  const copy = sessionCopy(preset);
  assert.equal(copy.presetId, 'warmup');
  assert.equal(isChanged(copy, preset), false);
  copy.intervals[1].toleranceMs = 500;
  copy.intervals.push({ ...copy.intervals[0] });
  assert.equal(preset.intervals[1].toleranceMs, null);
  assert.equal(preset.intervals.length, 3);
  assert.deepEqual(selectedPreset(book), warmupPreset());
  assert.equal(isChanged(copy, preset), true);
});

test('after an edit: overwrite keeps the id, save as new adds one', () => {
  const book = seedBook();
  const copy = sessionCopy(selectedPreset(book));
  copy.intervals[1].toleranceMs = 500;
  const over = ok(overwritePreset(book, copy.presetId, copy)).book;
  assert.equal(over.presets.length, 1);
  assert.equal(getPreset(over, 'warmup').intervals[1].toleranceMs, 500);
  assert.equal(getPreset(over, 'warmup').presetId, undefined); // the copy's marker is not stored
  const asNew = ok(createPreset(book, copy, { id: 'w9' })).book;
  assert.deepEqual(asNew.presets.map((p) => [p.id, p.name]), [['warmup', 'Розминка'], ['w9', 'Розминка 2']]);
  assert.equal(getPreset(asNew, 'warmup').intervals[1].toleranceMs, null);
  assert.equal(asNew.selectedId, 'w9');
  assert.match(overwritePreset(book, 'gone', copy).error, /no longer saved/);
  // An edit that breaks a rule is refused, nothing saved.
  assert.match(overwritePreset(book, 'warmup', { ...copy, intervals: [{ durationMs: 60000, targetMs: 30000 }] }).error, /target must be/);
});
