package io.github.yuramonastyrskyy.tracktime;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import java.util.ArrayList;
import java.util.List;
import org.junit.Test;

/** When the heavy work may run (QuietWork), without a thread: next() is what the worker would start. */
public class QuietWorkTest {
    private final List<String> ran = new ArrayList<>(), dropped = new ArrayList<>();
    private final QuietWork w = new QuietWork(null);

    private QuietWork.Job job(String name, boolean photo, boolean replaceable, double maxWaitMs) {
        return new QuietWork.Job(() -> ran.add(name), () -> dropped.add(name), photo, replaceable, maxWaitMs);
    }
    private QuietWork.Job rider(String name) { return job(name, false, false, Double.POSITIVE_INFINITY); }
    private QuietWork.Job photo(String name) { return job(name, true, false, 30000); }

    /** Frames every 1000/60 ms up to t (ms); the line gate busy or not on each. */
    private void frames(double from, double to, boolean busy, boolean gate) {
        for (double t = from; t <= to + 1e-9; t += 1000.0 / 60) {
            w.frame(t);
            if (gate) w.line(busy, t);
        }
    }

    /** Runs what may start now, as the worker would; returns what ran. */
    private List<String> runNow() {
        ran.clear();
        for (QuietWork.Job j; (j = w.next()) != null; ) j.run.run();
        return new ArrayList<>(ran);
    }

    @Test
    public void spareTimeWaitsForTheLineToClear() {
        w.spare(0);                              // timing: riders may cross
        frames(0, 1000, true, true);             // the team crosses
        w.add(rider("a"));
        w.add(photo("pf"));
        w.add(rider("b"));
        frames(1000, 3000, false, true);         // quiet, but detection still needs the phone
        assertEquals(List.of(), runNow());
        w.spare(14000);                          // the spare time after the lap, until 14 s
        frames(3000, 3500, true, true);          // stragglers still on the line
        assertEquals(List.of(), runNow());
        frames(3500, 4400, false, true);         // 0.9 s quiet
        assertEquals(List.of(), runNow());
        frames(4400, 4520, false, true);         // 1 s quiet: photo-finish first, then riders in order
        assertEquals(List.of("pf", "a", "b"), runNow());
    }

    @Test
    public void nothingStartsJustBeforeDetectionComesBack() {
        w.spare(0);
        frames(0, 500, true, true);
        w.spare(5000);
        frames(500, 3999, false, true);
        w.add(rider("late"));                    // came 1 s before the end
        frames(4000, 4100, false, true);
        assertEquals(List.of(), runNow());
        w.spare(0);                              // detection is back
        frames(4100, 30000, false, true);
        assertEquals(List.of(), runNow());       // rider work waits for the next spare time
        w.spare(60000);
        frames(30000, 30100, false, true);
        assertEquals(List.of("late"), runNow());
    }

    @Test
    public void aLineThatStaysCoveredDoesNotHoldTheWorkForever() {
        w.spare(0);
        frames(0, 1000, true, true);
        w.add(rider("a"));
        w.spare(20000);                          // spare time from 1 s
        frames(1000, 3400, true, true);          // gate covered all along (light changed)
        assertEquals(List.of(), runNow());
        frames(3400, 3520, true, true);          // 2.5 s into the spare time
        assertEquals(List.of("a"), runNow());
    }

    @Test
    public void withoutAGateTheSpareTimeAloneDecides() {
        // Rider identification off: only photo-finish pictures, no line gate.
        w.spare(0);
        frames(0, 2000, true, false);
        w.add(photo("pf"));
        w.spare(15000);
        frames(2000, 4400, false, false);
        assertEquals(List.of(), runNow());
        frames(4400, 4520, false, false);        // 2.5 s into the spare time
        assertEquals(List.of("pf"), runNow());
    }

    @Test
    public void aPictureRunsAfter30sWhateverTiming() {
        w.spare(0);
        frames(0, 100, false, true);
        w.add(photo("pf"));
        w.add(rider("a"));
        frames(100, 30000, false, true);
        assertEquals(List.of(), runNow());
        frames(30000, 30120, false, true);
        assertEquals(List.of("pf"), runNow());   // rider work waits on
    }

    @Test
    public void theSetupPhotoGoesAtOnce() {
        w.spare(0);
        frames(0, 100, true, true);
        w.add(photo("pf"));
        w.add(job("snap", true, false, 0));      // maxWait 0: Start + record's setup photo
        assertEquals(List.of("snap"), runNow());
    }

    @Test
    public void notTimingOrFlushedRunsEverything() {
        w.spare(0);
        frames(0, 100, true, true);
        w.add(rider("a"));
        assertEquals(List.of(), runNow());
        w.spare(-1);                             // Stop
        assertEquals(List.of("a"), runNow());
        w.spare(0);                              // timing again
        w.add(rider("b"));
        assertEquals(List.of(), runNow());
        w.flush();                               // camera off / riders stopped
        assertEquals(List.of("b"), runNow());
        w.add(rider("c"));
        assertEquals(List.of("c"), runNow());
        w.spare(0);                              // a new session: the rules apply again
        w.add(rider("d"));
        assertEquals(List.of(), runNow());
        w.flush();
        w.unflush();                             // timing starts (setBand / ridersStart)
        assertEquals(List.of(), runNow());
    }

    @Test
    public void anOlderPageLeavesItToTheLineGate() {
        // A page from before app interface 9 never calls spare().
        frames(0, 1000, true, true);
        w.add(rider("a"));
        frames(1000, 1900, false, true);
        assertEquals(List.of(), runNow());
        frames(1900, 2020, false, true);         // clear for 1 s
        assertEquals(List.of("a"), runNow());
        w.noGate();                              // rider identification off: 2.5 s after it came
        w.add(photo("pf"));
        frames(2020, 4500, true, false);
        assertEquals(List.of(), runNow());
        frames(4500, 4560, true, false);
        assertEquals(List.of("pf"), runNow());
    }

    @Test
    public void riderWorkRunsStrictlyInOrder() {
        w.spare(0);
        frames(0, 100, true, true);
        w.add(job("bg", false, false, Double.POSITIVE_INFINITY));
        w.add(rider("a"));
        w.add(rider("b"));
        w.spare(-1);
        assertEquals(List.of("bg", "a", "b"), runNow());
    }

    @Test
    public void aNewerBackgroundReplacesAnUnrunOne() {
        w.spare(0);
        frames(0, 100, false, true);
        w.add(rider("a"));
        w.add(job("bg1", false, true, Double.POSITIVE_INFINITY));
        w.add(job("bg2", false, true, Double.POSITIVE_INFINITY));
        assertEquals(List.of("bg1"), dropped);   // its frame goes back
        w.add(rider("b"));
        w.add(job("bg3", false, true, Double.POSITIVE_INFINITY)); // not right behind a background: kept
        w.spare(-1);
        assertEquals(List.of("a", "bg2", "b", "bg3"), runNow());
    }

    @Test
    public void aNewSessionDropsRiderWorkNotPictures() {
        w.spare(0);
        frames(0, 100, true, true);
        w.add(rider("a"));
        w.add(photo("pf"));
        w.add(rider("b"));
        w.dropRiders();
        assertEquals(List.of("a", "b"), dropped);
        w.spare(-1);
        assertEquals(List.of("pf"), runNow());
    }

    @Test
    public void aCameraRestartForgetsWhatThePageSaid() {
        w.spare(0);
        frames(0, 100, true, true);
        w.add(rider("a"));
        w.reset();                               // camera starts again: no frame yet
        assertNull(w.next());
        w.add(rider("b"));                       // came before the first frame
        // No gate and the page silent: 2.5 s after a job came. "a" has waited
        // since before the restart; "b" counts from the first frame.
        frames(200000, 202400, false, false);
        assertEquals(List.of("a"), runNow());
        frames(202400, 202520, false, false);
        assertEquals(List.of("b"), runNow());
    }

    @Test
    public void modeForSettingsAndLogs() {
        assertEquals("wait", w.mode());
        frames(0, 100, false, true);
        assertEquals("line", w.mode());
        w.spare(0);
        assertEquals("detection", w.mode());
        w.spare(9000);
        assertEquals("spare", w.mode());
        w.spare(-1);
        assertEquals("free", w.mode());
        w.spare(0);
        w.flush();
        assertEquals("free", w.mode());
    }
}
