// The phone's back gesture for this one-page app: every back (Android gesture or
// button, browser Back, Telegram's back arrow) takes one step back, like the
// page's own "‹" link. On the main screen there is no step, so back leaves the app.
// No browser APIs of its own: the window and Telegram are handed in (Node-tested).
//
// step(): takes one step back; true if there was one.
// canStep(): whether there is a step back now (without taking it).
// mode:
//   'native'   the Android app: its Java side asks window.ttBack() on each back
//              and closes the app when it answers false.
//   'telegram' Telegram's BackButton shows while there is a step back.
//   'browser'  one extra history entry stands while there is a step back, so the
//              gesture lands here (popstate) and not on the page before.
export function initBack({ win, step, canStep, mode = 'browser', tg = null }) {
  const safeStep = () => { try { return !!step(); } catch { return false; } };
  const can = () => { try { return !!canStep(); } catch { return false; } };

  if (mode === 'native') {
    win.ttBack = safeStep;
    return { sync() {} };
  }

  if (mode === 'telegram' && tg?.BackButton) {
    const bb = tg.BackButton;
    let shown = null;
    const sync = () => {
      const want = can();
      if (want === shown) return;
      shown = want;
      try { if (want) bb.show(); else bb.hide(); } catch { /* older Telegram */ }
    };
    bb.onClick(() => { safeStep(); sync(); });
    sync();
    return { sync };
  }

  const h = win.history;
  const MARK = 'ttBack';
  let guard = false; // our extra entry is the current one
  let dropping = 0;  // history.back() calls of ours still to land
  const sync = () => {
    if (dropping) return; // sync again once the back of ours lands
    const want = can();
    if (want && !guard) {
      try { h.pushState({ [MARK]: 1 }, ''); guard = true; } catch { /* ignored */ }
    } else if (!want && guard) {
      guard = false;
      // Back on the main screen by an on-screen link: take our entry away again,
      // so the next back leaves the app at once. (Someone's replaceState may
      // have taken our mark: the entry is then left.)
      if (h.state?.[MARK]) { dropping++; h.back(); }
    }
  };
  win.addEventListener('popstate', (e) => {
    if (dropping) { dropping--; sync(); return; }
    guard = false;
    if (safeStep()) { sync(); return; }
    // On the main screen with nothing to step back: an entry of ours left from
    // before a reload goes too, so back keeps leaving.
    if (e.state?.[MARK]) h.back();
  });
  sync();
  return { sync };
}
