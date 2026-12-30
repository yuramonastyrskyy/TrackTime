// Offline cache: the app works at the velodrome without internet after one visit.
// Only this app's own old caches are deleted: the preview copy under /preview/
// shares the site and keeps its caches under 'tracktime-preview-v…'.
const VERSION = 'tracktime-v110';
const CLIPS = [...Array(100).keys()].map((n) => `audio/en/${n}.m4a`).concat(['point', 'minute', 'start', 'plus', 'minus', 'nextblock'].map((w) => `audio/en/${w}.m4a`));
// Coach clips (see js/speech.js COACH_CLIPS): whole calls 00..99 and the words in
// her AI-cloned voice, plus the older digit clips (no a6/b6).
const COACH = [...Array(100).keys()].map((n) => String(n).padStart(2, '0'))
  .concat(['start', 'plus', 'minus', 'nextblock'])
  .concat([0, 1, 2, 3, 4, 5, 7, 8, 9].flatMap((d) => [`a${d}`, `b${d}`]))
  // Workouts (js/workoutVoice.js WORKOUT_CLIPS): «Треба», countdown, finish, next-interval commands.
  .concat(['need', 'min3', 'min2', 'laps4', 'laps3', 'laps2', 'last', 'done', 'next-above', 'next-blue', 'next-corridor', 'next-middle'])
  .map((n) => `audio/coach/${n}.m4a`);
const SHELL = ['./', 'index.html', 'styles.css', 'js/app.js', 'js/i18n.js', 'js/i18n/core.js', 'js/i18n/uk.js', 'js/detector.js', 'js/secondTeam.js', 'js/speech.js', 'js/recorder.js', 'js/glsampler.js', 'js/lapLink.js', 'js/board.js', 'js/boardFw.js', 'js/boardPreview.js', 'js/devicesView.js', 'js/plan.js', 'js/session.js', 'js/lists.js', 'js/history.js', 'js/sessionsView.js', 'js/ridersBookView.js', 'js/riderEditor.js', 'js/riderProfile.js', 'js/riderProfileView.js', 'js/photofinish.js', 'js/finishView.js', 'js/nativeCamera.js', 'js/riders.js', 'js/wheels.js', 'js/ridersView.js', 'js/workout.js', 'js/workoutEngine.js', 'js/workoutVoice.js', 'js/presets.js', 'js/workoutView.js', 'js/rideTypes.js', 'js/backNav.js', 'js/screenRect.js', 'js/remoteProto.js', 'js/remote.js', 'js/remoteView.js', 'js/vendor/qrcode.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png', ...CLIPS, ...COACH];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION && k.startsWith('tracktime-v')).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
// Network first, so updates show up straight away; the cache covers offline use.
// 'no-cache' makes every request check with the server (a cheap 304 when
// nothing changed), so the browser's own HTTP cache (GitHub Pages allows 10
// min, in-app browsers sometimes longer) can never hand back an old version.
const fresh = (req) => (req.mode === 'navigate'
  ? fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' })
  : fetch(new Request(req, { cache: 'no-cache' })));
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(
    fresh(e.request)
      .then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); }
        return res;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match('index.html'))),
  );
});
