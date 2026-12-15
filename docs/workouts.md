# Workouts: confirmed rules

The rules for coach workouts (named, ordered intervals with targets, voice and
transitions). Sources: the Velodrome PRD and Technical Implementation Brief
(v1.0), the product owner's addendum on D1, D2 and voice settings, and the
answers to the open questions (all 2026-12-02). Where they differ, the later
one wins. Code, status and next steps: [workouts-handoff.md](workouts-handoff.md).

Nothing here changes video lap detection or the existing stopwatch.

## Times, targets and the shorthand

- All times are whole milliseconds. The coach enters the **full** target lap
  time (24.0 s). It is the only source for timing, comparing and
  interpolating.
- The **shorthand** ("4.0") is for showing and saying only: round the time to
  tenths half up, then keep the units digit and the tenths digit.
  24.51 → 4.5, 24.55 → 4.6, 16.5 → 6.5, 26.5 → 6.5, 19.98 → 0.0, 27.0 → 7.0.
  There is no fixed offset (no "+20 s") anywhere.
- **Targets** (steady target, range ends, progressive start and end):
  13.0–27.0 s inclusive (product owner, 2026-12-02), one decimal. Anything else is refused with a message, never
  clamped or rounded. The range applies only to workouts entered in
  TrackTime, not to Pacemaker link plans.
- **Tolerance**: 0.0–5.0 s, one decimal. Empty means no deviation warnings.
- **Measured laps** have no range: 14.0 s and 28.0 s laps are recorded as they
  are. The existing ignore window (14 s by default, Settings) still applies,
  so a lap faster than it cannot be counted.

## Blocks, like Pacemaker's track builder (product owner, 2026-12-02)

The builder looks and works like Pacemaker's: a list of blocks, each with a
length, where and a lap time, plus rests and repeats, dragged to reorder.

- **Where**: top to bottom: Above blue («Під бортом»), Below blue («Під
  синьою»), Middle («Середина»), Corridor («Коридор»). Middle is between the
  red and the blue line (product owner, 2026-12-14); the other three are
  Pacemaker's. km/h shown in the builder uses the lap lengths 268 / 259 / 255
  (approximate) / 251 m.
- **Length**: minutes or laps. A laps block ends at the crossing that
  completes its last lap; its advance notice comes one lap before; its
  countdown counts the laps actually left.
- **Lap time**: one time = Hold (± tolerance, a new block starts at ±0.3);
  two times with a dash = Between (stored as middle ± half the gap, so it is
  checked like a Hold); two times with the arrow = Build up. A build-up in a
  minutes block moves with time; in a laps block it moves lap by lap.
- **Rest**: a length only. No target and no warnings, but lap times are still
  called. Nothing is said before a rest.
- **Repeat ×N** (2–20 times, 1–10 blocks, no repeat inside a repeat): ridden
  as the blocks written out round by round. The workout strip shows
  "Repeat · round 2 of 4 · block 1 of 3".
- Workouts have no date.
- **Flow** (product owner, 2026-12-02): the app opens on the workout list
  (saved workouts + Free riding). Tapping a workout opens the full builder;
  **Ride with these numbers** rides it (changes for today only), or Save /
  Save as new. Then Ride settings, then the camera. Updated 2026-12-11
  (product owner: "the workouts page that we access from the main screen
  should be a place where we can manage workouts, add new ones, edit,
  delete"; "Workouts can be selected from within the group ride"): the hub's
  Workouts page manages the list (tap = builder with Save and Delete, no
  Ride; ⋯ Duplicate, Rename, Move up / down, Delete; New workout) and never
  changes the pick. Picking (Free riding or a workout) happens on Group
  ride's step, where ⋯ has Edit only. Line swatches: Below blue
  is blue over red, Above blue is yellow over blue, Corridor red over black.
- When the last block ends, the workout is done and timing stops by itself.
- **Pacemaker link plans** (#pm=) run through the workout engine (Hold blocks
  get ±0.3) and can be saved as workouts. Their limits stay Pacemaker's
  (8–120 s). The session keeps the plan, so Send checks it in Pacemaker.
- A workout made in TrackTime is sent to Pacemaker without a plan (just the
  laps).
- **Pause**: the lap counter restarts the lap too: the first crossing after
  Resume starts a new lap and records none, so the lap across a pause counts
  nowhere (on screen, in the session or in Pacemaker).

## Pace and deviation

- **Current pace** is the latest valid completed lap in shorthand. No
  averaging. Every recorded lap is valid (there is no break rule in
  workouts).
- **Deviation**: each lap on its own, raw time against the full target. Out
  only when |lap − target| > tolerance; both edges are inside (24.0 ± 0.5:
  23.50 and 24.50 ok, 23.49 and 24.51 out). Every out-of-tolerance lap gives
  its own warning, also several in a row.
- **Progressive intervals** produce no deviation events at all. Their laps
  are still coloured (on target / fast / slow, on screen and on the time
  board) against the moving target with ±0.3 s: the target at the middle of
  the lap, or lap by lap in a laps-long block (product owner, 2026-12-08).
- Warning, for target 24.0 ± 0.5 and a 23.2 lap:
  «Три-два. Треба чотири-нуль!» A 23.8 lap: «Три-вісім.» (The PRD's
  «Поточний темп три-два» in the middle was dropped by the owner on
  2026-12-03: the lap call already says it. The current pace is still shown.)

## Voice

- Ukrainian. A lap call is the two shorthand digits, in the coach's recorded
  clips (`audio/coach/00…99`). Her own pronunciation stays («ноль», not
  «нуль»); the written form in documents does not change the clips.
- The next interval's instruction is said instead of that crossing's lap time
  and pace warning (product owner, 2026-12-14; before, it came after them).
  Both stay on screen. When nothing is said for the next interval (a rest,
  the feature off), the lap is called as usual.
- **Settings**: a workout sets defaults, an interval may override any of
  them, without changing the workout's defaults. Features, each on unless
  switched off: lap time, deviation warnings, upcoming interval, minutes
  left, laps countdown, completion.
- **Mute** silences audio only and beats every setting. Laps, pace,
  deviation, timers, progression, forecasts, transitions and completion all
  carry on unchanged. Nothing said while muted is replayed after unmuting.

### How it is said (`js/workoutVoice.js`, `Announcer.playParts` in `js/speech.js`)

- Each engine cue becomes a phrase:
  - lap: the lap call («три-два»);
  - deviation: «Треба чотири-нуль!», right after that lap's call;
  - next interval: the coach's command for its position. Said in the
    interval that ends, so that interval's "upcoming interval" setting
    decides. Custom instructions were removed (product owner, 2026-12-14:
    they had no recordings); one in an older workout is ignored. Commands (confirmed 2026-12-02):

    | Position | Command |
    |---|---|
    | Corridor | «Наступне вниз!» |
    | Middle | «Наступне на середину!» |
    | Below blue | «Наступне під синю!» |
    | Above blue | «Наступне вгору!» |

  - countdown (interval marked countdown, the final progressive one):
    «Три хвилини!», «Дві хвилини!» on the clock (one already passed when the
    interval starts is skipped), then «Чотири кола!», «Три кола!»,
    «Два кола!», «Останнє!» at crossings, from the time left and the mean of
    the last 3 laps. Only downwards: no repeats; a jump says the newer count;
  - completed: «Закінчили!» only when the last interval ends on its own, never
    on Finish (confirmed 2026-12-02).
- A queue says one phrase at a time in cue order (lap time first). It never
  says a cue twice, drops one whose lap was undone, drops anything older
  than 6 s, and says nothing while muted or paused; what came in meanwhile is
  not replayed. A failed sound moves on; timing never waits for speech.
- Words: all coach clips. The lap calls, plus `audio/coach/need.m4a`, `min3`,
  `min2`, `laps4`, `laps3`, `laps2`, `last`, `done` and `next-<position>`
  (recorded 2026-12-03, `next-middle` 2026-12-14; texts in `scripts/coach-voice/calls.txt`, same tags
  as the lap calls). If a clip is missing, the whole phrase goes to the
  phone's Ukrainian voice, and without one only the clips that exist are
  played.

## Second team (`js/secondTeam.js`, product owner, 2026-12-14)

Switch **Second team** in Ride settings (Group ride, off by default): the team
a few seconds behind gets its own laps and pace calls.

Confirmed by the owner:

- It **repeats the first team's workout** and hears the same instructions at
  its own crossing: «Наступне …» (instead of the lap time, as for the first
  team), «Два кола!», «Останнє!», «Закінчили!» (2026-12-14). Only the lap time
  and the correction are its own.
- It hears **its own lap time**, and in a workout the correction too
  («Три-два. Треба чотири-нуль!»), against the same target and tolerance as
  the first team.
- The **gap is measured**, never entered, and followed from lap to lap.
- It is told apart **by the moment**: the call comes as it crosses the line.
  No extra word or sound.

How it follows from that:

- It is looked for 1.5–8 s behind the first team. Only a team counts (the
  same 0.36 s of coverage), unless Count single riders is on. Once the gap is
  known, it is expected within ±1.5 s of it; after two laps without it the
  gap is measured again.
- Its first crossing only starts its clock. A missed crossing or a pause gives
  no lap, never a double one.
- Its lap is checked against the block of the first team's lap just ahead of
  it. The instructions are repeated even when it has no lap of its own.
  Minutes left are said on the clock, once for both teams.
- Its call waits for the first team's to end. With a gap under about 4 s and
  a correction for the first team, it comes a little late.
- The last block ends at the first team's crossing; timing then stays on until
  the second team has crossed too (a few seconds at most). Finish stops at once.
- The voice settings and Mute are the same for both teams.
- The first team's laps, blocks, time board, laptop stopwatch, coach remote
  and Pacemaker are unchanged. Its laps are kept in the session
  (`session.second`) and shown on the timing screen, after Stop and in the
  session review.
- While it is looked for, "Rest between laps" waits, so the phone works a
  little more.

## Warm-up (Розминка), the default preset

| Interval | Length | Position | Type | Target | Tolerance |
|---|---|---|---|---|---|
| 1 | 10 min | Corridor | Steady | 24.0 s | ±0.5 s |
| 2 | 10 min | Below blue | Steady | 24.5 s | none |
| 3 | 5 min | Corridor | Progressive | 23.0 → 20.0 s, final countdown | — |

## How the engine works (`js/workoutEngine.js`)

- The app keeps a list of events (start, crossing, pause, resume, finish),
  each with its time on the detector clock. `runWorkout(workout, events, now)`
  replays the whole list every time, so the result depends only on the
  events: a late event lands at its own time, a crossing given twice counts
  once, and an undo or edit is just a changed list.
- Events are taken in time order; at the same time: start, crossing, pause,
  resume, finish.
- States: idle → waiting (Start tapped, no crossing yet) → running ⇄ paused
  → completed. Controls in the wrong state are refused and logged.
- Clocks: workout active time from the first crossing, without pauses;
  interval active time from the interval's start, without pauses. Paused or
  completed clocks stand still.
- Crossings while paused or after finish do not count.
- Transitions: the first interval starts at the first crossing. Once an
  interval's length is reached (or Skip is tapped), it ends at the next
  counted crossing, never mid-lap; that crossing starts the next interval.
  The lap it completes belongs to the interval that ends. A crossing exactly
  at the length counts as "at or after". The last interval's crossing
  completes the workout and stops the clocks.
- Skip: allowed while running or paused (then it applies at the first
  crossing after resume), once per interval; refused before the first
  crossing. The summary marks that interval "skipped".
- Advance notice: at each crossing the next one is predicted from the mean of
  the last 3 laps; if it lands at or after the length, the next interval's
  instruction is cued now (said instead of the lap time). Missed (laps varied, Skip
  mid-lap, or no laps yet): it is cued at the transition, also instead of the lap time.
  Never repeated, and a prediction never delays a transition.
- Cues (for the voice and screen, phase 7), each with a stable id so nothing
  is said twice: lap, deviation, nextInterval, transition, completed. An undo
  removes the cues of the undone crossing, and rolls back its transition.
- Summary: each interval is done, skipped, partial (Finish tapped during it)
  or not started, with its times and lap count.
- Each lap carries its tolerance check (steady intervals with a target and a
  tolerance only). The snapshot gives the current pace (latest lap and its
  shorthand), one deviation event per lap outside the tolerance, the steady
  target and tolerance for showing, and the progressive target for the engine
  only.

## Lap timing: edit and undo (`LapCounter`, `js/detector.js`)

- Laps come only from video detection. There is **no Manual lap button**
  (product owner, 2026-12-02: left out so nothing is mixed up; it may be
  added later). So there is no manual/automatic merging either.
- Undo removes the latest crossing (the next lap absorbs its time). Edit sets
  the latest lap's time by moving the crossing that ended it, never past now;
  the next lap is timed from there. Older laps cannot be changed. The workout
  engine replays the corrected crossings, so everything after follows.

## Presets (`js/presets.js`)

- Kept on the phone in localStorage, `tracktime.presets.v1`:
  `{ v: 1, selectedId, presets: [workout, …] }`. The preview copy keeps its
  own (the build rewrites the `tracktime.` prefix).
- The first time, the list holds the Warm-up, selected. Nothing is added by
  itself after that: a deleted Warm-up stays deleted.
- Create, rename, duplicate (placed after the original, named "<name> 2"),
  delete (the selection moves to the next one) and select. Names are 1–80
  characters and made unique ("Розминка 2"), ignoring case. Every workout
  is checked by the same rules as the editor (targets, tolerance, lengths);
  one that breaks them is refused with a message, never saved.
- Riding a preset uses a session copy. Edits to it never reach the saved
  preset; if it was changed, the coach chooses Overwrite (same preset) or
  Save as new (a new one, selected), or keeps the change for this session
  only.
- Unreadable storage: the list starts again with the Warm-up and the old
  text is kept aside under `tracktime.presets.v1.broken`. A preset that no
  longer reads is left out with a note. A list from a newer TrackTime is
  read-only and never overwritten.
- No migration: nothing was stored before this version.

## Other settled decisions

- The workout clock starts at the first crossing. Interval lengths are
  minimums: an interval ends at the first accepted crossing at or after it.
- Progression is linear over active time from the interval's first recorded
  lap, frozen during pause, and reaches its end by the interval's minimum
  length, then stays there until the interval ends. Its anchor is the
  crossing that **starts** that first lap, which is the interval's start
  (decided 2026-12-02, option (a)). Ramps across a tens boundary
  (23.0 → 19.0) are not needed yet.
- Undo or edit only the latest lap, before the next crossing; either may roll
  back a transition that lap caused.
- After resume, the first crossing restarts the lap with no lap recorded.
- Forecasts use the mean of the last 3 laps. If the one-lap-ahead warning is
  missed, the next instruction is said at the transition, instead of the lap call.
- The countdown only moves forward: no repeats; if several thresholds pass at
  once, only the latest is said. Minutes on the clock, laps at crossings.
- Finish takes two taps; the summary includes the unfinished interval, marked
  partial.
- Pacemaker link plans stay; one plan or workout is active at a time. "No
  workout" in the list gives plain lap timing (with a plan link, the old plan
  strip).
- New coach phrases are generated in her cloned voice, each approved before
  use.
