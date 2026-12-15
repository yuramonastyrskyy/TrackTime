// Workout voice: what to say for each engine cue, and a queue that says it
// one phrase at a time. No browser APIs (the player is passed in), so it is
// tested in Node. Rules: docs/workouts.md.
//
// A phrase is a list of parts { key, text }: key is a coach clip
// (audio/coach/<name>.m4a, "coach/43" for a lap call), text is the same words
// for the phone's voice when that clip is missing. An older
// position without a command has text only.
//
// The queue keeps speech apart from timing: the engine never waits for it,
// and a failed or missing sound just moves on. It never says a cue twice,
// drops one whose lap was undone, drops anything older than STALE_MS, and
// says nothing while muted or paused; what came in meanwhile is not replayed.

import { shorthand, effectiveVoice, checkTolerance, positionLabel, positionById, TRACK_POSITIONS } from './workout.js';

/** A cue older than this when its turn comes is not said. */
export const STALE_MS = 6000;

const DIGITS = ['нуль', 'один', 'два', 'три', 'чотири', "п'ять", 'шість', 'сім', 'вісім', "дев'ять"];

/**
 * Coach clips the workout voice uses beyond the lap calls 00..99, with the
 * words (the text for the phone's voice until the clip is recorded).
 */
export const WORKOUT_WORDS = {
  need: 'Треба',
  min3: 'Три хвилини!',
  min2: 'Дві хвилини!',
  laps4: 'Чотири кола!',
  laps3: 'Три кола!',
  laps2: 'Два кола!',
  last: 'Останнє!',
  done: 'Закінчили!',
};

const word = (name) => ({ key: `coach/${name}`, text: WORKOUT_WORDS[name] });

/** The coach's call for a time: its two shorthand digits, "23.2" -> «три-два». */
export function callFor(ms) {
  const [u, t] = shorthand(ms).split('.');
  return { key: `coach/${u}${t}`, text: `${DIGITS[u]}-${DIGITS[t]}` };
}

/** Every coach clip the workout voice can use besides the lap calls. */
export const WORKOUT_CLIPS = Object.keys(WORKOUT_WORDS).concat(TRACK_POSITIONS.map((p) => `next-${p.id}`));

/**
 * The standard instruction for an interval: the coach's command for its
 * position («Наступне під синю!»); none before a rest. A position without a command (added
 * later, or from older data) or no position: its label or the interval's
 * name, by the phone's voice.
 */
export function standardInstruction(interval) {
  if (interval.kind === 'rest') return null; // a rest has no command
  const pos = positionById(interval.position);
  if (pos?.next) return [{ key: `coach/next-${pos.id}`, text: pos.next }];
  const where = positionLabel(interval.position, 'uk') || interval.name || '';
  return [{ key: null, text: where ? `Наступне ${where}!` : 'Наступне!' }];
}

/**
 * True when the next interval's instruction is said at the crossing at `t`:
 * it takes the place of that lap's call and pace warning (owner, 2026-12-14).
 * With nothing to say (a rest, the feature off) the lap is called as usual.
 */
const nextSaidAt = (t, snap, workout, muted) =>
  snap.cues.some((c) => c.type === 'nextInterval' && c.t === t && phraseFor(c, snap, workout, muted));

/**
 * The phrase for a cue, or null when nothing is said (feature off, muted,
 * or a cue with no words). `snap` is the engine snapshot the cue came from.
 */
export function phraseFor(cue, snap, workout, muted = false) {
  const voice = (i) => effectiveVoice(workout, i, muted);
  switch (cue.type) {
    case 'lap': {
      const lap = snap.laps[cue.lap - 1];
      if (!lap || !voice(lap.interval).lapTime) return null;
      if (nextSaidAt(cue.t, snap, workout, muted)) return null;
      return [callFor(lap.ms)];
    }
    case 'deviation': {
      // «Треба чотири-нуль!», right after the lap call that gave it
      // («Три-два. Треба чотири-нуль!»). No «Поточний темп»: the lap call
      // already says it (owner, 2026-12-03).
      const lap = snap.laps[cue.lap - 1];
      if (!lap || !voice(lap.interval).deviation) return null;
      // Next to «Наступне …» the target would sound like the next interval's.
      if (nextSaidAt(cue.t, snap, workout, muted)) return null;
      const target = workout.intervals[lap.interval].targetMs;
      return [word('need'), { ...callFor(target), text: `${callFor(target).text}!` }];
    }
    case 'nextInterval': {
      // Said in the interval that ends, so its setting decides; the words
      // belong to the next interval.
      if (!voice(cue.interval - 1).nextInterval) return null;
      return standardInstruction(workout.intervals[cue.interval]);
    }
    case 'countdown': {
      const v = voice(cue.interval);
      if (cue.unit === 'min') return v.minutesLeft && WORKOUT_WORDS[`min${cue.n}`] ? [word(`min${cue.n}`)] : null;
      if (!v.lapsCountdown) return null;
      if (cue.n === 1) return [word('last')];
      return WORKOUT_WORDS[`laps${cue.n}`] ? [word(`laps${cue.n}`)] : null;
    }
    case 'completed':
      // Only when the last interval is done, not on a manual Finish.
      if (cue.reason !== 'done' || !voice(workout.intervals.length - 1).completion) return null;
      return [word('done')];
    default:
      return null; // transition: nothing to say
  }
}

/**
 * What the second team hears as it crosses (js/secondTeam.js), or null. It
 * rides the same workout, so it hears what the first team heard at its
 * crossing just ahead (`leadAt`): the next interval's instruction instead of
 * the lap, laps left, the finish. Only the lap call and the correction are its
 * own. Minutes left come on the clock, for both teams at once: not repeated.
 *   lap: { lap, ms } of the second team, or null when it finished none (its
 *   first crossing, a missed one, a pause): the instructions are still said.
 */
export function secondTeamPhrase(leadAt, lap, snap, workout, muted = false) {
  const parts = [];
  for (const cue of snap.cues) {
    if (cue.t !== leadAt || cue.type === 'deviation' || cue.unit === 'min') continue;
    parts.push(...((cue.type === 'lap' ? ownLap(cue, lap, snap, workout, muted) : phraseFor(cue, snap, workout, muted)) ?? []));
  }
  return parts.length ? parts : null;
}
/** The second team's lap call and correction, against the block of the first team's lap. */
function ownLap(cue, lap, snap, workout, muted) {
  if (!lap || nextSaidAt(cue.t, snap, workout, muted)) return null;
  const { interval } = snap.laps[cue.lap - 1];
  const voice = effectiveVoice(workout, interval, muted);
  const iv = workout.intervals[interval];
  const parts = voice.lapTime ? [callFor(lap.ms)] : [];
  const check = iv.kind !== 'rest' && iv.type === 'steady' ? checkTolerance(lap.ms, iv.targetMs, iv.toleranceMs) : null;
  if (voice.deviation && check && !check.ok) {
    const call = callFor(iv.targetMs);
    parts.push(word('need'), { ...call, text: `${call.text}!` });
  }
  return parts;
}

/**
 * Says cues one at a time, in order.
 *   play(parts): starts saying a phrase, resolves when it has finished (a
 *     rejection or a throw counts as finished).
 *   stop(): cuts off whatever is playing.
 *   clock(): now, on the detector clock (the same clock as cue.t).
 */
export class VoiceQueue {
  constructor({ play, stop = () => {}, clock, staleMs = STALE_MS }) {
    this.play = play;
    this.stopPlayer = stop;
    this.clock = clock;
    this.staleMs = staleMs;
    this.seen = new Set();
    this.queue = [];
    this.playing = null; // id being said
    this.said = [];      // ids said, in order (for tests and the log)
  }

  /** Marks cues as already handled, e.g. after a reload, so none is replayed. */
  prime(cues) {
    for (const c of cues) this.seen.add(c.id);
  }

  /**
   * Takes the engine's latest snapshot. New cues are queued (or dropped when
   * muted, paused or stale); queued cues that no longer exist are dropped.
   * Cues at or after `holdFrom` wait for a later sync.
   */
  sync(snap, workout, { muted = false, paused = false, holdFrom = Infinity } = {}) {
    const ids = new Set(snap.cues.map((c) => c.id));
    this.queue = this.queue.filter((q) => q.extra || ids.has(q.id));
    const quiet = muted || paused;
    if (quiet) this.clear();
    const now = this.clock();
    for (const cue of snap.cues) {
      if (this.seen.has(cue.id)) continue;
      if (cue.t >= holdFrom) continue; // not sure yet (a quick lap being checked): taken on a later sync
      this.seen.add(cue.id);
      if (quiet || now - cue.t > this.staleMs) continue;
      const parts = phraseFor(cue, snap, workout, muted);
      if (parts) this.queue.push({ id: cue.id, t: cue.t, parts });
    }
    this.pump();
  }

  /** Queues a phrase that is not an engine cue (what the second team hears), once per id. */
  add(id, t, parts) {
    if (this.seen.has(id) || !parts) return;
    this.seen.add(id);
    this.queue.push({ id, t, parts, extra: true });
    this.pump();
  }

  /** Drops everything waiting and cuts off the phrase being said. */
  clear() {
    this.queue = [];
    if (this.playing !== null) {
      this.playing = null;
      try { this.stopPlayer(); } catch { /* ignored */ }
    }
  }

  async pump() {
    while (this.playing === null && this.queue.length) {
      const item = this.queue.shift();
      if (this.clock() - item.t > this.staleMs) continue;
      this.playing = item.id;
      this.said.push(item.id);
      try { await this.play(item.parts); } catch { /* a failed sound just moves on */ }
      if (this.playing !== item.id) return; // cleared meanwhile; a new pump runs
      this.playing = null;
    }
  }
}
