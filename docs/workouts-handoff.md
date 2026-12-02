# Coach workouts: handoff

Where the coach workout feature stands, how it is built, and what is left.
Written 2026-12-02 when the work changed hands. The confirmed product rules
are in [workouts.md](workouts.md); this file is about the code and the plan.

## In one paragraph

TrackTime is getting **workouts**: a named list of intervals (for example the
Warm-up: 10 min in the corridor at 24.0 s laps, 10 min below blue at 24.5 s,
5 min speeding up from 23.0 to 20.0 s). While a workout runs, the app keeps
timing laps from the video exactly as before, and on top of that it knows
which interval the riders are in, checks each lap against the target, moves
to the next interval at the first crossing after the interval's time is up,
counts down the end, and says it all in the coach's voice. Phases 2–8 (all
the logic, voice and saved presets) are done, tested and pushed. **Phase 9
(the screens, and wiring it into `app.js`) and Phase 10 (stabilisation) are
not started.** Nothing a rider sees has changed yet.

## Sources

- **Velodrome PRD v1.0** and **Velodrome Technical Implementation Brief
  v1.0**: two PDFs from the product owner. They are not in the repository;
  ask the owner for them. Everything they settle is in [workouts.md](workouts.md).
- **Addendum on D1, D2 and voice settings** (product owner, 2026-12-02): full
  lap times, not shorthand; current pace = latest lap; mute = audio only;
  voice settings per workout with interval overrides. Folded into workouts.md.
- **Answers to open questions** (2026-12-02), also folded into workouts.md:
  every lap is valid; no deviation events in progressive intervals; tolerance
  0.0–5.0 s; keep the coach's «ноль» clips; 15–27 s applies only to
  TrackTime workouts; keep the 14 s ignore window; progression anchored at the
  interval start (option a); per-position next-interval commands; «Закінчили!»
  only when the last interval ends on its own; **no Manual lap button** (left
  out on purpose, may come later).

The brief's working rules still apply: don't rewrite video recognition, don't
couple detection to workout rules, keep changes incremental, and **raise
unresolved product questions instead of choosing behaviour**. After each phase
the owner got a report (files changed, why, tests run, results, limitations)
and approved the next one.

## Branch and commits

Branch `feature/workout-model` (pushed to `origin`), seven commits on `main`
at `867ee06`. No pull request yet: the live site (`/`) is unchanged, and
`/preview/` only builds open pull requests.

| Phase | Commit | What |
|---|---|---|
| 1 | — | Audit and plan (approved) |
| 2 | `8f7008f` | Workout model: full-ms targets, shorthand, validation, positions, voice settings, Warm-up |
| 3 | `e0e0fe9` | Engine core: replayed events, states, clocks, pause |
| 4 | `e8dc442` | `LapCounter.editLast`, `crossingEvents`; manual laps dropped |
| 5 | `9241d25` | Current pace, per-lap deviation, progression |
| 6 | `e2c50a7` | Transitions at crossings, advance notice, skip, completion, cues |
| 7 | `da1e46a` | Countdown, phrases, voice queue, `Announcer.playParts`, clip texts |
| 8 | `d69c791` | Presets in localStorage, session copies |
| 9 | — | **Next:** screens and wiring into the app |
| 10 | — | Integration, regression on footage, phone test, pull request |

`npm test`: 159 passed, 3 skipped (the footage tests need `CLIPS_DIR`).

## How it fits together

```
video frames ─► LineDetector ─► onCrossing(t) ─► LapCounter            (unchanged; + editLast)
                                                    │ startTime, laps
                                   crossingEvents() ▼
 Start/Pause/Resume/Skip/Finish taps ──► events ─► runWorkout(workout, events, now) ─► snapshot
                                                                                        │ cues
                                                     VoiceQueue.sync(snapshot) ◄────────┘
                                                        │ parts
                                                        ▼
                                              Announcer.playParts (coach clips / phone voice)
```

| File | Browser APIs? | Role |
|---|---|---|
| `js/workout.js` | no | Model and rules: `parseWorkout`, `parseTargetSeconds`, `shorthand`, `roundTenths`, `checkTolerance`, `TRACK_POSITIONS` (with the coach's commands), `effectiveVoice`, `warmupPreset` |
| `js/workoutEngine.js` | no | `runWorkout(workout, events, now)`: replays events into a snapshot. `crossingEvents(counter)`, `progressionAt` |
| `js/workoutVoice.js` | no | `phraseFor(cue, snap, workout, muted)`, `VoiceQueue`, `WORKOUT_CLIPS` |
| `js/presets.js` | no (storage passed in) | `loadBook`/`saveBook`, create, rename, duplicate, delete, select, `sessionCopy`, `isChanged` |
| `js/detector.js` | no | `LapCounter.editLast(ms, now)` added; everything else as on `main` |
| `js/speech.js` | yes | `Announcer.playParts`, `stopParts`, `loadCoachWords`, `hasUkrainianVoice` added; `playClips` now returns its length |
| `scripts/coach-voice/calls.txt`, `calls.mjs` | — | 15 new clip lines and names for the workout words |

Key ideas:

- **Replay, not state.** The engine keeps nothing between calls. The app keeps
  an event list; every snapshot replays it. A late event lands at its own
  time, a duplicate counts once, and Undo/Edit of the latest lap (which
  change `LapCounter`, hence `crossingEvents`) roll back anything they caused,
  transitions included. Cheap: a 30-minute workout is a few hundred events.
- **One clock.** Every `t` and `now` is on the detector clock, the clock
  `onCrossing(t)` already uses (`lastFrameT`). See "Clock for taps" below.
- **Cues with stable ids** (`lap:7`, `deviation:7`, `next:1`, `transition:1`,
  `min:2:3`, `laps:2:4`, `completed`). The voice queue remembers ids it has
  handled, so nothing is said twice, and a cue whose lap was undone vanishes.
- **Speech never blocks timing.** The queue is fed snapshots; the engine never
  waits for audio, and a failing sound just moves on (10 s cap per phrase).
- **Shorthand is display only.** Everything is compared and interpolated in
  full milliseconds.

Tests: `test/workout.test.mjs`, `workoutEngine`, `lapTiming`, `workoutPace`,
`workoutTransitions` (the brief's required scenarios), `workoutVoice`,
`presets`. All use made-up times, no waiting.

## Phase 9: the screens and the wiring (not started)

The plan approved by the owner, with what the code already gives you.

### Screens (PRD §10–12; brief §11)

1. **Before Start:** pick a preset (default the selected one), or run without
   a workout (today's behaviour). Create, edit, rename, duplicate, delete.
   Editor fields per interval: length (min), type steady/progressive,
   position (`TRACK_POSITIONS`), target or start/end target in seconds
   (`parseTargetSeconds` gives the error text), tolerance
   (`parseToleranceSeconds`), custom instruction, voice overrides; plus the
   workout's voice settings and the countdown flag. After editing a saved
   preset: Overwrite / Save as new / This session only (`isChanged`,
   `overwritePreset`, `createPreset`, `sessionCopy`).
2. **Workout screen** (readable at a glance): last lap time, time left in the
   interval, task and track position, total active time, lap count, steady
   target as "4.0 · 24.0 s". **Never show the progressive target**
   (`snapshot.interval.progressionMs` is for the engine only).
3. **Controls:** Pause/Resume, Finish (two taps, like Stop: use `arm()`),
   Skip interval, Mute/Unmute, Undo last lap (exists), Edit last lap (new).
   No Manual lap. Clear disabled states (e.g. Skip before the first
   crossing, Edit with no lap).
4. **Summary** after completion or Finish: total time, lap count, each lap
   with its check, and each interval's status from `snapshot.intervals`
   (done / skipped / partial / not started).
5. **Pacemaker `#pm=` plans** stay; only one of plan or workout is active at a
   time.

Keep the existing screens; add, don't replace. App UI text is English; the
voice is Ukrainian.

### Wiring into `app.js`

- Keep `workoutEvents` (start, pause, resume, skip, finish). On each crossing
  and once a second (like `renderPlan`'s `setInterval`):
  `snap = runWorkout(activeWorkout, [...workoutEvents, ...crossingEvents(counter)], now)`.
  Render the screen from `snap`, then `voiceQueue.sync(snap, activeWorkout, { muted, paused })`.
- **Start:** add `{ type: 'start', t }` when timing starts. The first crossing
  starts the workout clock, as it starts the lap clock today.
- **Completion:** when `snap.state === 'completed'` stop the workout (and
  decide with the owner whether timing itself stops too; PRD §12 says "stop
  timing").
- **Voice:** while a workout runs, **don't** also call `announcer.sayLap` in
  `onCrossing`; the queue says the lap. Create
  `new VoiceQueue({ play: (p) => announcer.playParts(p), stop: () => announcer.stopParts(), clock: () => nowOnDetectorClock() })`;
  call `announcer.loadCoachWords(WORKOUT_CLIPS)` after `unlock()`. After a
  reload, `voiceQueue.prime(snap.cues)` first so old cues aren't replayed.
- **Edit last lap:** `counter.editLast(ms, now)`, then update the timing
  session: `session.js` has `sessionUndo` but no edit yet; add one, and
  `persistSession()`. Undo already exists.
- **Presets:** `loadBook(localStorage)` at start (show `note` as a toast);
  `saveBook(localStorage, book)` after each change.
- **Keep a running workout across a reload:** store the session copy and
  `workoutEvents` with the timing session (IndexedDB, `recorder.js` /
  `session.js`), the way laps are kept now.
- **Send to Pacemaker:** leave workout data out of the payload until the
  Pacemaker side agrees a format.

### Clock for taps (Pause, Resume, Skip, Finish, Edit's `now`)

Engine times are on the detector clock. `frameEpoch(t)` in `app.js` maps it to
wall time with an offset per `timeSource`, so the inverse is
`t = (performance.timeOrigin + performance.now()) - offset`:

- `capture` and `now`: offset is `performance.timeOrigin`, so `t = performance.now()`.
- `native`: offset is `ncam.epochOffset`.
- `media`: offset is `mediaEpoch` (approximate).

Don't use `lastFrameT` alone for "now": it stops when frames stop.

### Decision needed: pause and the lap counter

The engine drops the lap that spans a pause (the first crossing after resume
starts a new lap and records none). `LapCounter` doesn't know about pause, so
the lap chips, the timing session and Pacemaker would still get one long
lap. Options: (a) add a `LapCounter` method that makes the next crossing
restart the lap (return type `'restart'`, no lap), called on Pause; (b) show
the engine's laps during a workout and keep the counter as is. (a) keeps
everything consistent. Ask the owner.

### Release rules for Phase 9 (CLAUDE.md)

- Add `js/workout.js`, `js/workoutEngine.js`, `js/workoutVoice.js`,
  `js/presets.js` and any new view file to `SHELL` in `sw.js` (the app loads
  them from then on).
- Bump `?v=` on `styles.css` and `js/app.js` in `index.html` and `VERSION` in
  `sw.js` (now `v45` / `tracktime-v35`).
- Storage keys keep the `'tracktime.` prefix (`tracktime.presets.v1` does).

## Coach clips still to make

`scripts/coach-voice/calls.txt` has 15 new lines (end of file): `pace`,
`need`, `min3`, `min2`, `laps4`, `laps3`, `laps2`, `last`, `done`, and
`next-<position>` for the six positions. Until the clips exist the voice uses
the phone's Ukrainian voice (or only the lap calls if there is none).

- **Ask the owner before generating.** It spends their ElevenLabs credits,
  and the coach's texts are written the way she speaks (surzhyk). Don't
  "correct" any spelling in `calls.txt` without the owner's OK, and the
  clips must not sound Russian.
- The six `next-…` lines are the owner's own words. The other nine are in
  standard spelling from the PRD and still need the owner's dialect check.
- The owner wrote « - » with spaces in the commands; the file's own notes say
  a hyphen without spaces joins words, so listen for the pause on review.
- "Above red" and "above blue" are both «Наступне - вгору!» (two identical
  clips; harmless).
- Generate, review, install:
  `node scripts/coach-voice/generate.mjs --only pace,need,min3,min2,laps4,laps3,laps2,last,done,next-corridor,next-aboveRed,next-middle,next-blue,next-above,next-belowBoards`,
  listen on `scripts/coach-voice/review.html`, then `--install`.
- **Only after they are in `audio/coach/`**, add the names to `COACH` in
  `sw.js` (a missing file there makes the offline install fail).

## Phase 10: stabilisation

- Full regression: `npm test`, plus the footage tests with `CLIPS_DIR` and
  `node test/run-clip.mjs` on a recorded clip, so detection and the
  stopwatch behave exactly as on `main`.
- Phone test through `/preview/` (open the pull request): iPhone Safari,
  Android Chrome, the Android app, Telegram. Check audio unlock, the
  Ukrainian phone voice fallback, pause/resume, a full Warm-up.
- Open the pull request; it builds `/preview/` and, if `android/` changed,
  the preview app.

## Known limitations and risks

- **Nothing has been tried in a browser yet.** `Announcer.playParts` and
  everything browser-side are untested in a real page. In the previous
  environment the local server (`python3 -m http.server`, `.claude/launch.json`)
  wouldn't start and Playwright wasn't installed for `scripts/screenshot.mjs`.
- **Very short intervals:** an interval shorter than a lap gets its "next"
  notice only at the transition (no crossing in between to predict from).
- **Lap countdown** predicts from the mean of the last 3 laps; a sudden change
  of pace can skip a number (it then says the newer one, never repeats).
- **The 14 s ignore window** still applies: a lap shorter than it can't be
  counted (documented in the README).
- **Phone Ukrainian voice** varies by phone; the coach clips avoid this once
  made.

## Working on it with Claude Code

`CLAUDE.md` lists the workout files. Point Claude at this file and
[workouts.md](workouts.md) first; the rules there are confirmed by the owner,
so changes to them need the owner too.
