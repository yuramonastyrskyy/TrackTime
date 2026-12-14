import test from 'node:test';
import assert from 'node:assert/strict';
import { initBack } from '../js/backNav.js';

/** A small same-document history: entries, a pointer, popstate on back(). */
function fakeWindow() {
  const listeners = [];
  const queue = [];
  const win = {
    exited: false,
    history: {
      entries: [{ state: null }], at: 0,
      get state() { return this.entries[this.at].state; },
      get length() { return this.entries.length; },
      pushState(state) { this.entries.splice(this.at + 1); this.entries.push({ state }); this.at++; },
      replaceState(state) { this.entries[this.at].state = state; },
      back() { queue.push(() => win.goBack()); },
    },
    addEventListener(type, fn) { if (type === 'popstate') listeners.push(fn); },
    /** The phone's back gesture (and history.back() as it lands). */
    goBack() {
      const hh = win.history;
      if (hh.at === 0) { win.exited = true; return; }
      hh.at--;
      for (const fn of listeners) fn({ state: hh.state });
    },
    /** Lets queued history.back() calls land, as the browser does a moment later. */
    settle() { while (queue.length) queue.shift()(); },
  };
  return win;
}

/** Pages as a stack: hub at the bottom. */
function app(win, stack = ['hub']) {
  const s = { stack, steps: 0 };
  s.ctl = initBack({
    win,
    canStep: () => s.stack.length > 1,
    step: () => { if (s.stack.length < 2) return false; s.stack.pop(); s.steps++; return true; },
  });
  s.open = (p) => { s.stack.push(p); s.ctl.sync(); win.settle(); };
  s.link = () => { s.stack.pop(); s.ctl.sync(); win.settle(); }; // an on-screen "‹" link
  return s;
}

test('back: on the hub, back leaves the app', () => {
  const win = fakeWindow();
  app(win);
  win.goBack(); win.settle();
  assert.equal(win.exited, true);
});

test('back: steps back through the pages, then leaves from the hub', () => {
  const win = fakeWindow();
  const s = app(win);
  s.open('rideType'); s.open('groupStep'); s.open('ride');
  win.goBack(); win.settle();
  assert.deepEqual(s.stack, ['hub', 'rideType', 'groupStep']);
  win.goBack(); win.settle();
  win.goBack(); win.settle();
  assert.deepEqual(s.stack, ['hub']);
  assert.equal(win.exited, false);
  win.goBack(); win.settle();
  assert.equal(win.exited, true);
});

test('back: only one extra entry stands, however deep', () => {
  const win = fakeWindow();
  const s = app(win);
  s.open('a'); s.open('b'); s.open('c');
  assert.equal(win.history.length, 2);
});

test('back: home by an on-screen link takes the extra entry away again', () => {
  const win = fakeWindow();
  const s = app(win);
  s.open('sessions');
  s.link();
  assert.equal(win.history.at, 0);
  win.goBack(); win.settle();
  assert.equal(win.exited, true);
});

test('back: a step that keeps the page (timing) keeps the entry', () => {
  const win = fakeWindow();
  initBack({ win, canStep: () => true, step: () => true });
  win.goBack(); win.settle();
  win.goBack(); win.settle();
  assert.equal(win.exited, false);
  assert.equal(win.history.length, 2);
});

test('back: a step that throws counts as none', () => {
  const win = fakeWindow();
  initBack({ win, canStep: () => false, step: () => { throw new Error('x'); } });
  win.goBack(); win.settle();
  assert.equal(win.exited, true);
});

test('back: the Android app asks window.ttBack()', () => {
  const win = fakeWindow();
  let open = true;
  initBack({ win, mode: 'native', canStep: () => open, step: () => { if (!open) return false; open = false; return true; } });
  assert.equal(win.history.length, 1, 'no history entries in the app');
  assert.equal(win.ttBack(), true);
  assert.equal(win.ttBack(), false);
});

test("back: Telegram's back arrow shows while there is a step", () => {
  let shown = false, click = null;
  const tg = { BackButton: { show() { shown = true; }, hide() { shown = false; }, onClick(fn) { click = fn; } } };
  const pages = ['hub', 'sessions'];
  const ctl = initBack({ win: fakeWindow(), mode: 'telegram', tg, canStep: () => pages.length > 1, step: () => (pages.length > 1 ? !!pages.pop() : false) });
  assert.equal(shown, true);
  click();
  assert.deepEqual(pages, ['hub']);
  assert.equal(shown, false);
  pages.push('riders'); ctl.sync();
  assert.equal(shown, true);
});
