package io.github.yuramonastyrskyy.tracktime;

import java.util.ArrayDeque;
import java.util.Iterator;
import java.util.concurrent.ThreadFactory;

/**
 * Runs the heavy work (rider identification, stitched photo-finish pictures)
 * when it cannot slow the camera down: not while a team crosses the line, and
 * not while detection waits for one. While riders cross, the camera thread only
 * copies what this work will need (YuvFrame, FinishBand.pin).
 *
 * The page says what timing needs (spare):
 *   until above 0: the spare time after a lap, inside the ignore window with
 *              the second team (if timed) already seen; detection starts again
 *              at `until` (ms, frame clock);
 *   0:         detection needs the phone (timing, waiting for the start);
 *   below 0:   not timing (Set up, after Stop): anything may run.
 * In the spare time a job starts once the line has been clear for QUIET_MS
 * (the group, and the riders behind it, have passed), or SPARE_WAIT_MS into it
 * without a line gate (rider identification off) or when the gate stays
 * covered; none starts within STOP_BEFORE_MS of `until`.
 * Until the page says anything (a page older than this app), a job starts once
 * the line has been clear for QUIET_MS, or NO_GATE_WAIT_MS after it came when
 * there is no gate. flush() (camera off, timing stopped) runs everything left,
 * and a job that has waited maxWaitMs runs anyway.
 *
 * One background thread runs the jobs one at a time: photo-finish pictures
 * first, then rider frames in the order they came. Plain Java (no Android): the
 * rules are tested on a desktop (QuietWorkTest).
 */
final class QuietWork {
    static final double QUIET_MS = 1000, SPARE_WAIT_MS = 2500, STOP_BEFORE_MS = 1000, NO_GATE_WAIT_MS = 2500;

    static final class Job {
        final Runnable run;
        final Runnable drop;        // when it is replaced and never runs: give back what it holds
        final boolean photo;        // photo-finish picture (else rider work)
        final boolean replaceable;  // a newer replaceable job right behind it takes its place
        final double maxWaitMs;
        double queued = Double.NaN; // frame clock (ms)

        Job(Runnable run, Runnable drop, boolean photo, boolean replaceable, double maxWaitMs) {
            this.run = run; this.drop = drop; this.photo = photo; this.replaceable = replaceable; this.maxWaitMs = maxWaitMs;
        }
    }

    private final ArrayDeque<Job> photos = new ArrayDeque<>(), riders = new ArrayDeque<>();
    private double now = Double.NaN;                  // newest camera frame (ms, frame clock)
    private double lastBusy = Double.NEGATIVE_INFINITY;
    private boolean gate = false;                     // a line gate reports (rider identification on)
    private boolean told = false;                     // the page has said what timing needs
    private double spareUntil = 0, spareSince = Double.NaN;
    private boolean flushing = false;
    private Job running = null;
    private long started = 0;
    private volatile boolean closed = false;
    private final Thread thread;

    /** threads: makes the worker (the app's runs at background priority); null = no worker (tests call next()). */
    QuietWork(ThreadFactory threads) {
        if (threads == null) { thread = null; return; }
        thread = threads.newThread(this::loop);
        thread.start();
    }

    // ---------- what the camera and the page say ----------

    /** A camera frame came (ms, frame clock). */
    synchronized void frame(double t) {
        if (Double.isNaN(now)) {
            // The first frame (camera start): jobs that came before it count from it.
            for (Job j : photos) if (Double.isNaN(j.queued)) j.queued = t;
            for (Job j : riders) if (Double.isNaN(j.queued)) j.queued = t;
        }
        if (Double.isNaN(now) || t > now) now = t;
    }

    /** The line gate looked at a frame: something on the line or not. */
    synchronized void line(boolean busy, double t) {
        gate = true;
        if (busy && t > lastBusy) lastBusy = t;
    }

    /** No line gate any more (rider identification off). */
    synchronized void noGate() { gate = false; lastBusy = Double.NEGATIVE_INFINITY; }

    /** What timing needs, from the page: see the class comment. */
    synchronized void spare(double until) {
        boolean in = until > 0, was = told && spareUntil > 0;
        if (in && !was) spareSince = now;
        told = true;
        spareUntil = until;
        if (until >= 0) flushing = false; // timing (again): the rules apply
        notifyAll();
    }

    /** Runs everything left, whatever timing needs (camera off, timing stopped). */
    synchronized void flush() { flushing = true; notifyAll(); }

    /** A new camera session: nothing known yet. Queued jobs stay. */
    synchronized void reset() {
        now = Double.NaN;
        lastBusy = Double.NEGATIVE_INFINITY;
        gate = false;
        told = false;
        spareUntil = 0;
        spareSince = Double.NaN;
        flushing = false;
    }

    /** Timing starts again: the rules apply again after a flush. */
    synchronized void unflush() { flushing = false; }

    // ---------- jobs ----------

    void add(Job j) {
        Job replaced = null;
        synchronized (this) {
            j.queued = now;
            ArrayDeque<Job> q = j.photo ? photos : riders;
            if (j.replaceable) {
                Job last = q.peekLast();
                if (last != null && last.replaceable) replaced = q.pollLast();
            }
            q.add(j);
            notifyAll();
        }
        // Outside the lock: a drop takes the caller's own locks.
        if (replaced != null && replaced.drop != null) replaced.drop.run();
    }

    /** Takes every rider job off the queue unrun (a new session starts); their drops run. */
    void dropRiders() {
        Job[] gone;
        synchronized (this) {
            gone = riders.toArray(new Job[0]);
            riders.clear();
        }
        for (Job j : gone) if (j.drop != null) j.drop.run();
    }

    /** Whether job j may start now. */
    synchronized boolean mayStart(Job j) {
        if (flushing) return true;
        double t = now;
        if (Double.isNaN(t)) return false; // no frame yet: the camera is starting
        if (Double.isNaN(j.queued)) j.queued = t; // came before the first frame: counts from it
        if (t - j.queued >= j.maxWaitMs) return true;
        if (told) {
            if (spareUntil < 0) return true;
            if (spareUntil == 0 || t >= spareUntil - STOP_BEFORE_MS) return false;
            if (Double.isNaN(spareSince)) spareSince = t;
            return (gate && t - lastBusy >= QUIET_MS) || t - spareSince >= SPARE_WAIT_MS;
        }
        if (gate) return t - lastBusy >= QUIET_MS;
        return t - j.queued >= NO_GATE_WAIT_MS;
    }

    /**
     * The job that may start now, taken off its queue, or null: photo-finish
     * pictures first (any that may start), then the oldest rider job (they run
     * strictly in order: backgrounds and frames build on each other).
     */
    synchronized Job next() {
        for (Iterator<Job> it = photos.iterator(); it.hasNext(); ) {
            Job p = it.next();
            if (mayStart(p)) { it.remove(); return p; }
        }
        Job r = riders.peekFirst();
        if (r != null && mayStart(r)) return riders.pollFirst();
        return null;
    }

    private void loop() {
        while (!closed) {
            Job j;
            synchronized (this) {
                j = next();
                if (j == null) {
                    try { wait(50); } catch (InterruptedException e) { return; }
                    continue;
                }
                running = j;
                started++;
            }
            try {
                j.run.run();
            } catch (Throwable ignored) {
                // a job reports its own errors
            } finally {
                synchronized (this) { running = null; notifyAll(); }
            }
        }
    }

    void close() {
        closed = true;
        if (thread != null) thread.interrupt();
    }

    // ---------- for info() ----------

    synchronized int queuedPhotos() { return photos.size(); }
    synchronized int queuedRiders() { return riders.size(); }
    synchronized boolean runningRider() { return running != null && !running.photo; }
    synchronized boolean runningPhoto() { return running != null && running.photo; }
    synchronized long jobsStarted() { return started; }

    /** "free", "spare", "detection" or "line" (an older page: the line gate alone), for Settings and logs. */
    synchronized String mode() {
        if (flushing || (told && spareUntil < 0)) return "free";
        if (told) return spareUntil > 0 ? "spare" : "detection";
        return gate ? "line" : "wait";
    }
}
