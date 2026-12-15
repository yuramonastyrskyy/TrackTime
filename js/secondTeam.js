// The second team: rides a short gap behind the first one, and gets its own
// lap times. The first team's laps stay with LapCounter (js/detector.js),
// which ignores the line after each crossing; this looks at what passes in
// that window. No browser APIs: tested in Node.
//
// The gap is measured, never entered. The first time, the second team is the
// first group at least MIN_GAP_MS behind that covers the line like a team.
// From then on it is expected near its last gap (± GAP_TOL_MS), which follows
// it as the gap grows or shrinks; after FORGET_LAPS laps without it the gap is
// measured afresh.
//
// Only its crossing times are kept. Which lap each one belongs to is worked
// out from the first team's crossings every time, so Undo, Edit last lap and
// a pause need nothing here.

export const SECOND = {
  minGapMs: 1000,    // closer than this it is still the first team's tail (TEAMS.minTeamMs)
  maxGapMs: 8000,    // the ignore window is never shorter (AUTO_IGNORE.minMs)
  gapTolMs: 1500,    // how much the gap may change from one lap to the next
  forgetLaps: 2,     // laps in a row without it before the gap is measured again
  clusterMs: 1500,   // wheels this close together can be one strung-out team
  settleMs: 500,     // loose wheels further than this from its usual gap: wait for a better match
};

// Teams behind the first one, at their first wheel (no team check): measured
// on 14 field parts (Nov + 15 Dec), riders inside a team leave the line quiet
// for under 0.2 s (rarely up to 0.5 s); the next team comes after 0.5-3 s of
// quiet line, its first wheel 1.5-3.5 s behind (a third team 3.5-5 s).
export const TEAMS = {
  gapMs: 500,       // the line quiet at least this long: the team in front has passed
  minTeamMs: 1000,  // a team's first wheel at least this long after the one in front's
  spanMs: 8000,     // how long after the first team the second can still come...
  perTeamMs: 4000,  // ...and each further team
};

/** How long after the first team's crossing the last of `teams` can still come (0 for one team). */
export function teamsSpanMs(teams, o = TEAMS) {
  return teams > 1 ? o.spanMs + o.perTeamMs * (teams - 2) : 0;
}

/**
 * First wheels of the teams behind the crossing at leadAt, oldest first, at
 * most `n`: a team starts at the first pass after the line was quiet `gapMs`,
 * `minTeamMs` or more after the team in front started. passes: the
 * detector's { time, last } (LineDetector.passes), oldest first.
 */
export function teamsBehind(passes, leadAt, n, o = TEAMS) {
  const out = [];
  let start = leadAt, end = leadAt;
  const until = leadAt + teamsSpanMs(n + 1, o);
  for (const p of passes) {
    if (p.time < leadAt) continue;
    if (p.time > until || out.length >= n) break;
    if (p.time - end >= o.gapMs && p.time - start >= o.minTeamMs) { out.push(p.time); start = p.time; }
    end = Math.max(end, p.last);
  }
  return out;
}

/** The first team's counted crossings, oldest first: { at, lap } (0 = start, null = new lap after a pause). */
export function leadCrossings({ startTime, laps, restarts = [] }) {
  if (startTime === null || startTime === undefined) return [];
  return [{ at: startTime, lap: 0 }, ...laps.map((l) => ({ at: l.at, lap: l.lap })), ...restarts.map((at) => ({ at, lap: null }))]
    .sort((a, b) => a.at - b.at);
}

/** For each first-team crossing, when the second team followed it, or null. */
function follow(leads, crossings, o) {
  return leads.map((l, i) => {
    const next = leads[i + 1]?.at ?? Infinity;
    return crossings.find((at) => at < next && at - l.at >= o.minGapMs && at - l.at <= o.maxGapMs) ?? null;
  });
}

/**
 * The second team's laps: { lap, ms, at, gap }, lap = the first team's lap it
 * rode behind. A lap needs both its crossings: when one was missed, or the
 * workout was paused in between, there is no lap rather than a wrong one.
 */
export function secondLaps(leads, crossings, o = SECOND) {
  const at = follow(leads, crossings, o);
  const out = [];
  for (let i = 1; i < leads.length; i++) {
    if (leads[i].lap === null || at[i] === null || at[i - 1] === null) continue;
    out.push({ lap: leads[i].lap, ms: at[i] - at[i - 1], at: at[i], gap: at[i] - leads[i].at });
  }
  return out;
}

export class SecondTeam {
  constructor(opts = {}) {
    this.o = { ...SECOND, ...opts };
    this.crossings = []; // its crossing times, oldest first
  }

  /** Its latest gap behind the first team in ms, or null when not known (yet, or any more). */
  gap(leads) {
    const at = follow(leads, this.crossings, this.o);
    // The newest crossing may still be waiting for it: that is not a lap without it.
    const last = leads.length - 1;
    const from = at[last] === null ? last - 1 : last;
    for (let i = from; i >= 0 && i > from - this.o.forgetLaps; i--) if (at[i] !== null) return at[i] - leads[i].at;
    return null;
  }

  /** Gaps behind the latest first-team crossing where it can be: { lo, hi, known }. */
  window(leads) {
    const { minGapMs, maxGapMs, gapTolMs } = this.o;
    const known = this.gap(leads);
    if (known === null) return { lo: minGapMs, hi: maxGapMs, known };
    return { lo: Math.max(minGapMs, known - gapTolMs), hi: Math.min(maxGapMs, known + gapTolMs), known };
  }

  /** True while it can still come after the latest first-team crossing (so the app must keep looking). */
  waiting(leads, now) {
    const lead = leads[leads.length - 1];
    if (!lead || now < lead.at) return false;
    if (follow([lead], this.crossings, this.o)[0] !== null) return false;
    return now - lead.at <= this.window(leads).hi + this.o.clusterMs;
  }

  /**
   * Looks for it among the detector's passes ({ time, covered }, see
   * LineDetector.passes). teamMs: how long a team covers the line at least.
   * Returns its crossing { at, leadAt, gap, lap } once, when found; lap is null when
   * it finished none (its first crossing, one missed, or a pause).
   */
  look(passes, leads, now, teamMs) {
    if (!this.waiting(leads, now)) return null;
    const lead = leads[leads.length - 1];
    const { lo, hi, known } = this.window(leads);
    const near = passes.filter((p) => p.time - lead.at >= lo && p.time - lead.at <= hi);
    const at = known === null ? near.find((p) => p.covered >= teamMs)?.time : this.nearest(near, lead.at + known, now, teamMs);
    if (at === undefined) return null;
    this.crossings.push(at);
    const lap = secondLaps(leads, this.crossings, this.o).find((l) => l.at === at) ?? null;
    return { at, leadAt: lead.at, gap: at - lead.at, lap };
  }

  /**
   * With the gap known: among the wheels that, close together, add up to a
   * team, the one nearest to where it was expected is its first. So stragglers
   * of the first team just ahead of it, or a gap inside it, do not move its
   * time. An early match made of loose wheels waits until the expected moment
   * has passed.
   */
  nearest(near, expected, now, teamMs) {
    const { clusterMs, settleMs } = this.o;
    const off = (p) => Math.abs(p.time - expected);
    let best = null;
    near.forEach((first, i) => {
      const group = near.slice(i).filter((p) => p.time - first.time <= clusterMs);
      if (group.reduce((n, p) => n + p.covered, 0) < teamMs) return;
      for (const p of group) if (!best || off(p) < off(best)) best = p;
    });
    if (!best) return undefined;
    if (best.covered < teamMs && off(best) > settleMs && now < expected + settleMs) return undefined;
    return best.time;
  }

  /**
   * Takes `at` as its crossing behind the latest first-team one (found by
   * teamsBehind). Returns { at, leadAt, gap, lap } like look(), or null when
   * it was taken already or is not behind the latest first-team crossing.
   */
  take(at, leads) {
    const lead = leads[leads.length - 1];
    if (!lead || at <= lead.at || this.crossings.includes(at)) return null;
    if (at - lead.at < this.o.minGapMs || follow([lead], this.crossings, this.o)[0] !== null) return null;
    this.crossings.push(at);
    const lap = secondLaps(leads, this.crossings, this.o).find((l) => l.at === at) ?? null;
    return { at, leadAt: lead.at, gap: at - lead.at, lap };
  }

  reset() { this.crossings = []; }
}
