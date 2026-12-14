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
the logic, voice and saved presets) and Phase 9 (the screens, wired into
`app.js`, with a Pacemaker-style builder) are done. **Phase 10
(stabilisation: field test, the gaps listed under Phase 9) is next.**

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
| 9 | branch `claude/project-thread-7wowk7` | Pacemaker-style blocks (laps, rests, ranges, repeats), pause restarts the lap, screens and wiring |
| 10 | — | Integration, regression on footage, phone test, pull request |

`npm test`: 169 passed, 3 skipped (the footage tests need `CLIPS_DIR`).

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
| `scripts/coach-voice/calls.txt`, `calls.mjs` | — | 14 clip lines and names for the workout words |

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

## Phase 9: the screens and the wiring (done, 2026-12-02)

Built on branch `claude/project-thread-7wowk7` (PR to main, on /preview/).
The owner asked for the builder to look like Pacemaker's track builder, so
the model grew: laps-long blocks, rests, ranges (Between), repeats ×N, only
Pacemaker's 3 lines, targets 13–27 s. Rules: [workouts.md](workouts.md),
section "Blocks, like Pacemaker's track builder".

- `js/workoutView.js` (browser): the Workout card in Set up (name, length,
  laps, profile chart, Change), the list sheet (No workout / the Pacemaker
  plan / presets; ··· Edit, Rename, Duplicate, Delete with two taps), the
  builder sheet (blocks, rests, repeats, drag by the ⠿ grip, live summary and
  chart, km/h, per-block "Voice"), the save choice (This
  session only / Overwrite / Save as new), Edit last lap (±0.1 or typed),
  the running strip (`renderStrip`) and the summary's intervals
  (`renderIntervals`). `toForm`/`fromForm` turn a workout into the form and
  back; errors read like Pacemaker's ("Block 3 needs a length and a lap time.").
- `app.js`, section "coach workouts": `wk` holds the session's workout
  (`def`, unrolled `run`, `taps`, `muted`, `paused`, `voice`). Events =
  `wk.taps` + `crossingEvents(counter)`, replayed by `wkTick()` every 250 ms
  and on each crossing. `nowDet()` is now on the detector clock (see below),
  never before the newest frame. Completion (last block, or Finish) calls
  `stopTiming()`. While a workout runs: Pause / Skip / Mute / Finish replace
  Start/Stop and Settings; Undo and Edit sit by the lap chips; the lap is
  said by the VoiceQueue (not `sayLap`); lap colours come from the engine's
  checks (`lapResults`, plan-style bands); the board's riding bar follows
  the block's line. `planMode()` is true only for a plan without a workout.
- Pause: `counter.restartNext()` on Resume; crossings while paused are not
  counted at all; the first one after Resume is a `'restart'` (no lap).
  Undo of that crossing waits for it again.
- Sessions keep `workout: { def, taps }`; Settings → Sessions shows the
  workout's name. `sessionEdit` in `session.js` follows Edit last lap.
- `#pm=` plans become a workout (`workoutFromPlan`), picked by default and
  savable; "No workout" in the list brings back the old plan strip.

- Opening flow: `#home` (list, `renderHome` in workoutView.js; Free riding
  card `#homeFree`) → builder (Ride with these numbers / Save / Save as new)
  → `#ride` Ride settings (`fillRide`, `rideDef` turns off warnings or next
  block/countdown for the ride; `settings.rideRecord` makes Start record)
  → Turn on camera. The old intro shows only for camera errors.
  `scripts/screenshot.mjs --click cameraBtn` still works (it goes through
  Free riding).

Not done yet:
- A workout running across a page reload is not resumed (the session and
  its taps are saved, so it could be; prime the VoiceQueue with the old cues).
- Saved-session Review shows laps, not the intervals.
- The ignore window (14 s by default) still blocks laps faster than it; a
  target under it needs the setting lowered.

### Clock for taps (Pause, Resume, Skip, Finish, Edit's `now`)

Engine times are on the detector clock. `frameEpoch(t)` in `app.js` maps it to
wall time with an offset per `timeSource`; `nowDet()` is its inverse:

- `capture` and `now`: `performance.now()`.
- `native`: `Date.now() - ncam.epochOffset`.
- `media`: `Date.now() - mediaEpoch` (approximate).

The workout's start tap uses `lastFrameT`, so it is always before the first
crossing.

## Coach clips (done 2026-12-03)

The 12 workout clips the app uses are in `audio/coach/` and in `COACH` in
`sw.js`: `need` («Треба»), `min3`, `min2`, `laps4`, `laps3`, `laps2`, `last`,
`done`, `next-above` («Наступне вгору!»), `next-blue` («Наступне під синю!»),
`next-corridor` («Наступне вниз!»), `next-middle` («Наступне на середину!»,
added 2026-12-14). A test checks that every clip in
`WORKOUT_CLIPS` is recorded and cached.

- Made with the ElevenLabs connector in Claude (this Mac has no API key for
  `generate.mjs`): the coach's clone "Pani Trenerka Julia"
  (`eQsesw6FHnkdtr4WpSPV`), model `eleven_v4`, the same `[loud][fast][screaming]`
  tags; the owner picked take A of each. ElevenLabs flow "TrackTime workout
  clips". The connector has no Ukrainian language setting, so listen for a
  Russian sound when redoing one.
- Then `node scripts/coach-voice/generate.mjs --process` (MP3s in
  `out/raw/<name>.mp3`) trims and levels them like the lap calls; copy only
  the new `.m4a` files into `audio/coach/` (`--install` copies every clip in
  `out/`).
- «Поточний темп» (`pace`) was dropped from the warning; the commands have no
  dash (owner, 2026-12-03).
- `calls.txt` still has `next-aboveRed`, `next-belowBoards`
  (positions no longer offered); they are not recorded.
- `next-middle`: the stress came out wrong, so `calls.txt` marks it with an
  accent («середи́ну»); the owner picked take A of the redo.
- Ask the owner before generating more: it spends their ElevenLabs credits,
  and the coach's texts are written the way she speaks (surzhyk). Don't
  "correct" spelling in `calls.txt` without the owner's OK, and the clips must
  not sound Russian. A new clip goes into `audio/coach/` first, then `COACH`
  in `sw.js` (a missing file there makes the offline install fail).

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
