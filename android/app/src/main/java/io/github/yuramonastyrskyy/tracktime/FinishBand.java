package io.github.yuramonastyrskyy.tracktime;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Arrays;

/**
 * Stitched photo-finish (plain Java, no Android: android/tools/FinishBandReplay
 * runs it on a desktop).
 *
 * For every frame the camera keeps a band of the picture across the finish
 * line: rows along the line, cols across it, centred on it (the page lays the
 * points out: js/photofinish.js buildBandLine). A one-column line scan makes a
 * rider only as many columns wide as there were frames while they crossed (~13
 * at 120 fps). Here each picture column is a moment in time (exact, evenly
 * spaced), and its pixels come from the frame nearest that moment, taken from
 * the band at the place that reached the line at that moment: offset =
 * -speed * (moment - frame time). So a rider is drawn at the camera's full
 * detail, and the time scale stays exact.
 *
 * Speed (band samples per ms, signed) is measured from the frames themselves:
 * the shift that best lines up moving pixels of one frame with the next.
 * Background that does not move is drawn as the usual line-scan streaks (the
 * line's own empty colour), so it does not repeat band by band.
 *
 * Threads: slot() + commit() from the camera thread, pin() when a picture is
 * asked for, stitch() later from a worker (TrackCameraPlugin waits until the
 * riders have passed: QuietWork). A pin holds the picture's frames: the ring
 * moves on into other arrays (given back by earlier pins where it can), so the
 * stitch can wait as long as it needs and reads exactly the frames pinned.
 */
final class FinishBand {
    final int rows, cols, frameBytes;
    private final byte[][] slots;
    private final double[] times;  // ms
    private final long[] seqs;
    private final int[] pinned;    // pins holding slots[i]'s array
    private long seq = 0;          // frames put so far
    private final int cap;
    private final ArrayList<Pin> pins = new ArrayList<>();
    private final ArrayDeque<byte[]> spare = new ArrayDeque<>(); // arrays pins gave back, for the ring

    FinishBand(int rows, int cols, int capacity) {
        this.rows = rows;
        this.cols = cols;
        this.frameBytes = rows * cols * 3;
        this.cap = Math.max(8, capacity);
        slots = new byte[cap][];
        times = new double[cap];
        seqs = new long[cap];
        pinned = new int[cap];
    }

    /** The array to fill with the next frame's band (RGB, row-major); call commit() after. */
    synchronized byte[] slot() {
        int i = (int) (seq % cap);
        if (slots[i] == null || pinned[i] > 0) {
            // A pin holds this array: the ring takes another one.
            pinned[i] = 0;
            byte[] b = spare.pollFirst();
            slots[i] = b != null ? b : new byte[frameBytes];
        }
        return slots[i];
    }

    void commit(double tMs) {
        synchronized (this) {
            int i = (int) (seq % cap);
            if (seq > 0 && tMs <= times[(int) ((seq - 1) % cap)]) return; // same or older frame
            times[i] = tMs;
            seqs[i] = seq;
            seq++;
        }
    }

    synchronized double newest() { return seq == 0 ? Double.NEGATIVE_INFINITY : times[(int) ((seq - 1) % cap)]; }

    static final class Picture {
        int width, height;
        byte[] rgb;
        double t0, stepMs, speed;   // speed: band samples per ms (signed)
        double[] frames;            // frame times, ms after t0
        float gain = 1;
    }

    /** Settings (fields so the desktop tool can try others). */
    double gapMs = 150;
    int maxWidth = 8000;
    int maxPairs = 48;

    /** The frames of one picture, held until unpin(). */
    static final class Pin {
        final double from, to;
        final double[] t;   // frame times, oldest first
        final byte[][] f;   // their bands
        final long[] seq;
        final int[] slot;
        Pin(double from, double to, int n) {
            this.from = from; this.to = to;
            t = new double[n]; f = new byte[n][]; seq = new long[n]; slot = new int[n];
        }
    }

    /**
     * Holds the frames of [from, to] (ms, frame clock), and gapMs either side,
     * until unpin(): the camera can go on for as long as the stitch waits.
     */
    synchronized Pin pin(double from, double to) {
        // Frames in the window (plus one either side), oldest first.
        ArrayList<Integer> idx = new ArrayList<>();
        long first = Math.max(0, seq - cap + 2); // leave a slot for the writer
        for (long s = first; s < seq; s++) {
            int i = (int) (s % cap);
            double t = times[i];
            if (t >= from - gapMs && t <= to + gapMs) idx.add(i);
        }
        int n = idx.size();
        Pin p = new Pin(from, to, n);
        for (int k = 0; k < n; k++) {
            int i = idx.get(k);
            p.t[k] = times[i]; p.f[k] = slots[i]; p.seq[k] = seqs[i]; p.slot[k] = i;
            pinned[i]++;
        }
        pins.add(p);
        return p;
    }

    /** Lets the frames go: arrays the ring has moved on from are kept for it to reuse. */
    synchronized void unpin(Pin p) {
        if (!pins.remove(p)) return;
        for (int k = 0; k < p.f.length; k++) {
            int i = p.slot[k];
            if (slots[i] == p.f[k] && seqs[i] == p.seq[k]) {
                if (pinned[i] > 0) pinned[i]--;
                continue; // still in the ring
            }
            if (spare.size() < cap && !heldByPin(p.f[k])) spare.add(p.f[k]);
        }
    }

    private boolean heldByPin(byte[] a) {
        for (Pin q : pins) for (byte[] b : q.f) if (b == a) return true;
        return false;
    }

    /** Pictures asked for and not yet let go (for checks). */
    synchronized int pinCount() { return pins.size(); }

    /**
     * The picture for [from, to] (ms, frame clock), at once, or null with why[0]
     * set (too few frames, riders' speed not found).
     */
    Picture stitch(double from, double to, String[] why) {
        Pin p = pin(from, to);
        try {
            return stitch(p, why);
        } finally {
            unpin(p);
        }
    }

    /** The picture of pinned frames, or null with why[0] set. Call unpin(p) after. */
    Picture stitch(Pin p, String[] why) {
        if (p.t.length < 4) { why[0] = "too few frames"; return null; }
        double v = speed(p.t, p.f, why);
        if (Double.isNaN(v)) return null;
        byte[] bg = background(p.f);
        return draw(p.from, p.to, p.t, p.f, bg, v);
    }

    private static int luma(byte[] b, int p) {
        return (77 * (b[p] & 255) + 150 * (b[p + 1] & 255) + 29 * (b[p + 2] & 255)) >> 8;
    }

    /** Riders' speed across the line in band samples per ms (signed), or NaN. */
    double speed(double[] t, byte[][] f, String[] why) {
        int n = t.length, R = rows, K = cols;
        int rowStep = Math.max(1, R / 100);
        int dMax = (K * 3) / 4;
        // Luma per frame, sub-sampled rows.
        int rr = (R + rowStep - 1) / rowStep;
        // Busy pairs: enough rows changed between the two frames.
        ArrayList<int[]> pairs = new ArrayList<>();
        ArrayList<boolean[]> masks = new ArrayList<>();
        for (int a = 0; a + 1 < n; a++) {
            double dt = t[a + 1] - t[a];
            if (dt <= 0 || dt > gapMs) continue;
            boolean[] m = new boolean[rr];
            int cnt = 0;
            for (int q = 0; q < rr; q++) {
                int r = q * rowStep, sum = 0;
                for (int k = 0; k < K; k += 2) {
                    int p = (r * K + k) * 3;
                    sum += Math.abs(luma(f[a + 1], p) - luma(f[a], p));
                }
                if (sum / ((K + 1) / 2) > 14) { m[q] = true; cnt++; }
            }
            if (cnt >= Math.max(6, rr / 12)) { pairs.add(new int[] { a, cnt }); masks.add(m); }
        }
        if (pairs.size() < 3) { why[0] = "no riders moving in the band"; return Double.NaN; }
        // At most maxPairs, spread over the busy ones.
        int take = Math.min(maxPairs, pairs.size());
        ArrayList<Double> vs = new ArrayList<>();
        int[] la = new int[K], lb = new int[K];
        for (int s = 0; s < take; s++) {
            int pi = (int) ((long) s * pairs.size() / take);
            int a = pairs.get(pi)[0];
            boolean[] m = masks.get(pi);
            double dt = t[a + 1] - t[a];
            double[] sad = new double[2 * dMax + 1];
            int[] cnt = new int[2 * dMax + 1];
            for (int q = 0; q < rr; q++) {
                if (!m[q]) continue;
                int r = q * rowStep;
                for (int k = 0; k < K; k++) { int p = (r * K + k) * 3; la[k] = luma(f[a], p); lb[k] = luma(f[a + 1], p); }
                for (int d = -dMax; d <= dMax; d++) {
                    // b[k] ~ a[k - d]
                    int k0 = Math.max(0, d), k1 = Math.min(K, K + d);
                    int sum = 0;
                    for (int k = k0; k < k1; k++) sum += Math.abs(lb[k] - la[k - d]);
                    sad[d + dMax] += sum;
                    cnt[d + dMax] += k1 - k0;
                }
            }
            int best = 0;
            double bestV = Double.MAX_VALUE;
            for (int d = -dMax; d <= dMax; d++) {
                if (cnt[d + dMax] < 8) continue;
                double val = sad[d + dMax] / cnt[d + dMax];
                if (val < bestV) { bestV = val; best = d; }
            }
            double zero = sad[dMax] / Math.max(1, cnt[dMax]);
            if (best == 0 || bestV > 0.8 * zero) continue; // nothing moved clearly
            if (Math.abs(best) >= dMax) continue;           // at the edge: faster than the band
            // Sub-sample: parabola through the neighbours.
            double l = sad[best - 1 + dMax] / Math.max(1, cnt[best - 1 + dMax]);
            double h = sad[best + 1 + dMax] / Math.max(1, cnt[best + 1 + dMax]);
            double den = l - 2 * bestV + h;
            double off = den > 0 ? 0.5 * (l - h) / den : 0;
            vs.add((best + Math.max(-0.5, Math.min(0.5, off))) / dt);
        }
        if (vs.size() < 3) { why[0] = "riders' speed not found"; return Double.NaN; }
        // Median, then the median of those agreeing with it (riders in a team ride at one speed).
        double med = median(vs);
        ArrayList<Double> ok = new ArrayList<>();
        for (double x : vs) if (Math.signum(x) == Math.signum(med) && Math.abs(x - med) <= 0.25 * Math.abs(med)) ok.add(x);
        if (ok.size() * 2 < vs.size()) { why[0] = "riders' speed unclear"; return Double.NaN; }
        return median(ok);
    }

    private static double median(ArrayList<Double> a) {
        double[] s = new double[a.size()];
        for (int i = 0; i < s.length; i++) s[i] = a.get(i);
        Arrays.sort(s);
        int m = s.length / 2;
        return s.length % 2 == 1 ? s[m] : (s[m - 1] + s[m]) / 2;
    }

    /**
     * Empty band: per pixel median of the stillest frames (least change from the
     * frame before), so a long team passing does not end up in it.
     */
    byte[] background(byte[][] f) {
        int n = f.length;
        double[] act = new double[n];
        Integer[] order = new Integer[n];
        int stepP = Math.max(1, frameBytes / 3 / 4000) * 3;
        for (int k = 0; k < n; k++) {
            order[k] = k;
            int prev = k > 0 ? k - 1 : 1;
            if (prev >= n) { act[k] = 0; continue; }
            long sum = 0; int cnt = 0;
            for (int p = 0; p < frameBytes; p += stepP) { sum += Math.abs(luma(f[k], p) - luma(f[prev], p)); cnt++; }
            act[k] = (double) sum / cnt;
        }
        Arrays.sort(order, (x, y) -> Double.compare(act[x], act[y]));
        int use = Math.min(15, n);
        byte[] bg = new byte[frameBytes];
        int[] v = new int[use];
        for (int p = 0; p < frameBytes; p++) {
            for (int i = 0; i < use; i++) v[i] = f[order[i]][p] & 255;
            Arrays.sort(v);
            bg[p] = (byte) v[use / 2];
        }
        return bg;
    }

    /** Gap (columns) a rider's mask may have and still be closed: the painted line's width, about. */
    int closeCols = 6;
    /** Wider than camera-noise specks over the empty line, narrower than a spoke's smear. */
    int speckCols = 1;

    /**
     * Fills thin gaps in the rider mask along time (max then min over 2 * closeCols + 1
     * columns, per row): where the rider matched the paint in both frames, a thin
     * stripe of the empty line was cut through them at every frame (a comb).
     */
    private void closeGaps(float[] m, int w, int h) {
        if (closeCols <= 0) return;
        float[] row = new float[w], tmp = new float[w];
        for (int r = 0; r < h; r++) {
            System.arraycopy(m, r * w, row, 0, w);
            // First drop specks (camera noise over the empty line) narrower than speckCols,
            // or the closing below would join them into dashes; then close the gaps.
            filter(row, tmp, speckCols, false);
            filter(tmp, row, speckCols, true);
            filter(row, tmp, closeCols, true);
            filter(tmp, row, closeCols, false);
            for (int x = 0; x < w; x++) if (m[r * w + x] >= 0) m[r * w + x] = row[x];
        }
    }

    /** Running max (or min) over 2k+1 columns, skipping no-frame (-1) columns. */
    private static void filter(float[] in, float[] out, int k, boolean max) {
        int w = in.length;
        for (int x = 0; x < w; x++) {
            if (in[x] < 0) { out[x] = in[x]; continue; }
            float v = in[x];
            for (int d = Math.max(0, x - k); d <= Math.min(w - 1, x + k); d++) {
                float q = in[d];
                if (q < 0) continue;
                if (max ? q > v : q < v) v = q;
            }
            out[x] = v;
        }
    }

    private static void sample(byte[] b, int p0, int p1, double w0, double w1, double[] o) {
        o[0] = (b[p0] & 255) * w0 + (b[p1] & 255) * w1;
        o[1] = (b[p0 + 1] & 255) * w0 + (b[p1 + 1] & 255) * w1;
        o[2] = (b[p0 + 2] & 255) * w0 + (b[p1 + 2] & 255) * w1;
    }

    private Picture draw(double from, double to, double[] t, byte[][] f, byte[] bg, double v) {
        int R = rows, K = cols, n = t.length;
        double c = (K - 1) / 2.0;
        double stepMs = 1 / Math.abs(v);
        int width = (int) Math.round((to - from) / stepMs) + 1;
        if (width > maxWidth) { width = maxWidth; stepMs = (to - from) / (width - 1); }
        Picture p = new Picture();
        p.width = width; p.height = R; p.t0 = from; p.stepMs = stepMs; p.speed = v;
        byte[] out = new byte[width * R * 3];
        // How sure each pixel is the rider (0 = the empty line), filled first and
        // tidied before the colours are put together; -1 = no frames there.
        float[] fg = new float[width * R];
        int kc = (int) Math.round(c);
        double[] sa = new double[3], sb = new double[3], ga = new double[3], gb = new double[3];
        int a = 0;
        for (int x = 0; x < width; x++) {
            double tau = from + x * stepMs;
            // The frames either side of tau: a at or before it, b = a + 1 after it.
            while (a + 1 < n && t[a + 1] <= tau) a++;
            int b = Math.min(n - 1, a + 1);
            // Where the place that reached the line at tau sits in each frame's band.
            double ka = c - v * (tau - t[a]), kb = c - v * (tau - t[b]);
            boolean okA = ka >= 0 && ka <= K - 1 && Math.abs(tau - t[a]) <= gapMs / 2;
            boolean okB = b != a && kb >= 0 && kb <= K - 1 && Math.abs(t[b] - tau) <= gapMs / 2;
            // Cross-fade from a to b by time: the rider (moving at v) is in the same
            // place in both, so it stays sharp, while seams between frames (a speed a
            // little off, parts moving at other speeds: wheels, legs) blend instead of
            // stepping, and so does the frame's own blur.
            double wb;
            if (okA && okB) {
                wb = (tau - t[a]) / (t[b] - t[a]);
                wb = wb * wb * (3 - 2 * wb);
            } else if (okA) wb = 0;
            else if (okB) wb = 1;
            else {
                // Neither band holds it (faster than the band): nearest frame, clamped.
                double da = Math.abs(tau - t[a]), db = Math.abs(t[b] - tau);
                if (Math.min(da, db) > gapMs / 2) {
                    for (int r = 0; r < R; r++) {
                        int o = (r * width + x) * 3, g = (r >> 3) & 1;
                        out[o] = (byte) (g == 1 ? 34 : 28); out[o + 1] = (byte) (g == 1 ? 40 : 34); out[o + 2] = (byte) (g == 1 ? 48 : 42);
                        fg[r * width + x] = -1;
                    }
                    continue;
                }
                if (da <= db) { wb = 0; ka = Math.max(0, Math.min(K - 1, ka)); }
                else { wb = 1; kb = Math.max(0, Math.min(K - 1, kb)); }
            }
            double wa = 1 - wb;
            int a0 = (int) Math.floor(Math.max(0, Math.min(K - 1, ka))), a1 = Math.min(K - 1, a0 + 1);
            double aw1 = Math.max(0, Math.min(1, ka - a0)), aw0 = 1 - aw1;
            int b0 = (int) Math.floor(Math.max(0, Math.min(K - 1, kb))), b1 = Math.min(K - 1, b0 + 1);
            double bw1 = Math.max(0, Math.min(1, kb - b0)), bw0 = 1 - bw1;
            byte[] fa = f[a], fb = f[b];
            for (int r = 0; r < R; r++) {
                int row = r * K, pc = (row + kc) * 3;
                sample(fa, (row + a0) * 3, (row + a1) * 3, aw0, aw1, sa);
                sample(bg, (row + a0) * 3, (row + a1) * 3, aw0, aw1, ga);
                if (okB || wb > 0) {
                    sample(fb, (row + b0) * 3, (row + b1) * 3, bw0, bw1, sb);
                    sample(bg, (row + b0) * 3, (row + b1) * 3, bw0, bw1, gb);
                } else { sb[0] = sb[1] = sb[2] = 0; gb[0] = gb[1] = gb[2] = 0; }
                double cr = sa[0] * wa + sb[0] * wb, cg = sa[1] * wa + sb[1] * wb, cb = sa[2] * wa + sb[2] * wb;
                // Rider or empty line? Each frame's sample against the empty band at the
                // same place (interpolated like the sample, so its sharp edges cancel
                // out), and the larger difference counts: a rider whose colour happens
                // to match the paint under one sample (black shorts over the black
                // line, a white jersey over the white stripe) still differs in the other
                // frame, where the same spot of the rider sits a frame's move away.
                double da = okA ? Math.abs(sa[0] - ga[0]) + Math.abs(sa[1] - ga[1]) + Math.abs(sa[2] - ga[2]) : 0;
                double db = okB ? Math.abs(sb[0] - gb[0]) + Math.abs(sb[1] - gb[1]) + Math.abs(sb[2] - gb[2]) : 0;
                if (!okA && !okB) da = wa > 0 ? Math.abs(sa[0] - ga[0]) + Math.abs(sa[1] - ga[1]) + Math.abs(sa[2] - ga[2]) : Math.abs(sb[0] - gb[0]) + Math.abs(sb[1] - gb[1]) + Math.abs(sb[2] - gb[2]);
                double diff = Math.max(da, db);
                fg[r * width + x] = (float) Math.max(0, Math.min(1, (diff - 36) / 36.0));
                int o = (r * width + x) * 3;
                out[o] = (byte) Math.round(Math.min(255, cr)); out[o + 1] = (byte) Math.round(Math.min(255, cg)); out[o + 2] = (byte) Math.round(Math.min(255, cb));
            }
        }
        closeGaps(fg, width, R);
        // Put together: rider where sure, the line's empty colour (the line-scan streaks) elsewhere.
        for (int r = 0; r < R; r++) {
            int pc = (r * K + kc) * 3;
            double lr = bg[pc] & 255, lg = bg[pc + 1] & 255, lb = bg[pc + 2] & 255;
            for (int x = 0; x < width; x++) {
                float al = fg[r * width + x];
                if (al < 0) continue;
                int o = (r * width + x) * 3;
                out[o] = (byte) Math.round((out[o] & 255) * al + lr * (1 - al));
                out[o + 1] = (byte) Math.round((out[o + 1] & 255) * al + lg * (1 - al));
                out[o + 2] = (byte) Math.round((out[o + 2] & 255) * al + lb * (1 - al));
            }
        }
        // Short exposures make a dark picture: stretch so the bright end sits near white.
        int[] hist = new int[256];
        int total = 0;
        for (int i = 0; i < out.length; i += 3 * 7) { hist[(77 * (out[i] & 255) + 150 * (out[i + 1] & 255) + 29 * (out[i + 2] & 255)) >> 8]++; total++; }
        int acc = 0, p99 = 255;
        for (int i = 255; i >= 0; i--) { acc += hist[i]; if (acc >= total / 100) { p99 = i; break; } }
        float gain = Math.max(1f, Math.min(4f, 230f / Math.max(1, p99)));
        if (gain > 1.1f) {
            for (int i = 0; i < out.length; i++) out[i] = (byte) Math.min(255, Math.round((out[i] & 255) * gain));
            p.gain = gain;
        }
        p.rgb = out;
        ArrayList<Double> fl = new ArrayList<>();
        for (double tt : t) if (tt >= from && tt <= to) fl.add(tt - from);
        p.frames = new double[fl.size()];
        for (int i = 0; i < p.frames.length; i++) p.frames[i] = fl.get(i);
        return p;
    }
}
