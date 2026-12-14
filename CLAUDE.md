# TrackTime: notes for Claude

Static web app (no build step) on GitHub Pages: velodrome lap timing from the phone camera. User guide: README.md.

## Commands
- `npm test`: quiet (failures + one summary line). `npm run test:verbose` for every test.
- `node scripts/screenshot.mjs out.png --click cameraBtn,settingsBtn`: phone-size screenshot with a fake camera; prints app errors, exit 1 on any. `--hash '#pm=…'`, `--size 844x390`, `--scale 2`. The app opens in the last mode used (Record the first time; no mode page, a top-right Record / Remote switch `#modeSwitch`); `modeRemote` taps that switch. Elements hidden before the camera is on need `cameraBtn` first (it picks Free riding, taps Record, turns on the camera).
- `node test/remote-e2e.mjs [shots-dir]`: coach remote end to end (two pages, local MQTT brokers; needs `ws`).
- `node test/run-clip.mjs part.mp4 --log log.json [--rest]`: replay a recorded clip through the detector (needs ffmpeg).
- `bash scripts/build-pages.sh <live> <pr> <num> <out>`: the Pages build (live at /, newest open PR at /preview/).

## Every release (hard rules)
- Bump `?v=N` on both `styles.css` and `js/app.js` in index.html, and `VERSION` in sw.js.
- A new file the app loads goes into sw.js `SHELL`, or it won't work offline.
- Storage keys keep the `'tracktime.` / `'tracktime-rec'` / `'tracktime-v` prefixes: build-pages.sh rewrites them for the preview copy.
- `js/detector.js`, `js/boardFw.js`, `js/plan.js`, `js/session.js`, `js/riders.js`, `js/history.js`, `js/workout.js`, `js/workoutEngine.js`, `js/workoutVoice.js`, `js/presets.js`, `js/rideTypes.js`, `js/backNav.js`, `js/i18n/core.js`, `js/i18n/uk.js` use no browser APIs (tested in Node). Keep it that way.
- New text on screen (index.html or JS) needs its Ukrainian in `js/i18n/uk.js`; `npm test` lists what index.html lacks.

## Where things live (read the part you need; app.js is ~50 KB, grep `// ----------` for its sections)
- `js/app.js`: wiring: state, camera (✕ `camClose` → `stopCamera()` back to the tabs; ⋯ `camMore` → `#camMenu`; after Stop `rideDone()` / `renderDone()` = the after-ride sheet), frame loop, timing, laps, overlay/markers, settings dialog, record mode.
- `js/lists.js`: Recordings (video files), Send to Pacemaker. Settings is a sheet over the camera and a page from the hub (`openSettings({ page, back })`). `js/sessionsView.js` Sessions page + review + lap view (rules in `js/history.js`, Node-tested). `js/ridersBookView.js` Riders page. The main screen is the hub (TrackTime button in the middle, Workouts, Sessions, Riders, Settings tiles around it): app.js section "hub". The TrackTime button opens Ride type (`#rideType`, list in `js/rideTypes.js`, Node-tested): Group ride goes on to the Workouts page as its step (`groupStep`, Next button `#homeNextBtn`; there it picks, from the hub's tile it manages the list: `listMode` in the workouts' ctx), the others straight to Ride settings and ride without a workout for now: app.js section "opening pages".
- Back (Android gesture/button, browser Back, Telegram's back arrow): app.js section "back" `backStep()` takes one step the way the screen's own back goes (sheet, "‹" links, camera like ✕; never while timing/recording); `js/backNav.js` wires it (browser: one extra history entry; Telegram: BackButton; Android app: `MainActivity` asks `window.ttBack()`, false leaves the app). A new page's back link goes into `BACK_LINKS`.
- Photo-finish: `js/photofinish.js` (one column per frame; `buildBandLine` for the app) · `js/finishView.js` viewer · `FinishBand.java` stitched picture in the app (`android/tools/FinishBandReplay.java` runs it on a video)
- `js/detector.js` line sampling + lap logic · `js/glsampler.js` GPU pixel reads · `js/speech.js` voice/clips
- `js/recorder.js` Record + time (video parts, IndexedDB, log/CSV) and session storage
- `js/plan.js` Pacemaker plans · `js/session.js` sessions + sending · `js/lapLink.js` link to the laptop stopwatch
- `styles.css` (~34 KB, tokens at the top; `--tt-ui-scale` sets UI size) · `index.html` markup + SVG icon sprite
- `js/riders.js` rider identification (crossings, matching, review data; Node-tested) · `js/ridersView.js` leaders under the summary + review sheet. App side: `RiderEngine.java`/`RiderVision.java` (plain Java + ONNX Runtime, models in `android/app/src/main/assets/riders/`); `android/tools/RiderReplay.java` replays a clip through them on a desktop.
- `js/board.js` LED time board over Web Bluetooth, or in the app via `window.TrackTimeBoard` (`TrackBoardPlugin.java`, own VERSION) (service 7a1e0001-…) · `board/time_board/time_board.ino` its ESP32 firmware (HUB75 64x32 panel, Arduino IDE), `board/pin_test/` wiring check. Keep the UUIDs in both in step. Firmware updates over Bluetooth: protocol + send loop in `js/boardFw.js` (Node-tested), `UpdateCb` in the sketch (bump `FW_VERSION` each change), `.github/workflows/board.yml` builds it (arduino-cli, min_spiffs) into release `board-fw`, Pages serves it at `board-fw/`.
- `js/nativeCamera.js` the Android app's camera (window.TrackTimeNative) · `android/` Capacitor shell; native camera in `TrackCameraPlugin.java`. Gradle builds only in GitHub Actions (`android.yml`; Google's Maven is blocked in Claude's cloud container). Bump `TrackCameraPlugin.VERSION` + `NATIVE_MIN` when the interface changes.
- Coach remote: `js/remoteProto.js` pairing/signing/books/state rules (Node-tested, crypto.subtle only) · `js/remote.js` RelayBus, RemoteHost (tripod), RemoteClient (coach) · `js/remoteView.js` the Remote page · app.js sections "modes" and "coach remote" · `js/vendor/qrcode.js` (MIT, vendored).
- Language: `js/i18n.js` translates the page where it shows (aria-label, placeholder, title, alt too), so the code keeps writing English; `translate="no"` opts out. Ukrainian in `js/i18n/uk.js` (keyed by the English text, patterns with `{}`, plurals), rules in `js/i18n/core.js`. Text that never reaches the page (speech, canvas, clipboard) goes through `t()`. Setting: localStorage `tracktime.lang` (none = Telegram's, else the phone's language).
- `audio/en/*.m4a`: voice clips, binary; never read them.
- Coach workouts: rules in `docs/workouts.md` (confirmed by the owner, don't change without them), status, design and next steps in `docs/workouts-handoff.md`. `js/workout.js` model + rules (blocks, rests, repeats like Pacemaker) · `js/workoutEngine.js` `runWorkout()` replays events into a snapshot · `js/workoutVoice.js` phrases + `VoiceQueue` · `js/presets.js` saved workouts · `js/workoutView.js` card, list, builder, running strip, summary · app.js section "coach workouts" (`wk`, `wkTick`).
- `scripts/coach-voice/calls.txt`: the coach's words, written the way she speaks (surzhyk). Don't correct spelling without the owner's OK; generating clips spends their ElevenLabs credits.
