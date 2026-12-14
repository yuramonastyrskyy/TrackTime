package io.github.yuramonastyrskyy.tracktime;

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
 * Threads: put() from the camera thread, stitch() from a worker. The ring is a
 * few seconds longer than a picture, so the frames a stitch reads are not
 * overwritten while it runs (checked by sequence numbers anyway).
 */
final class FinishBand {
    final int rows, cols, frameBytes;
    private final byte[][] slots;
    private final double[] times;  // ms
    private final long[] seqs;
    private long seq = 0;          // frames put so far
    private final int cap;

    FinishBand(int rows, int cols, int capacity) {
        this.rows = rows;
        this.cols = cols;
        this.frameBytes = rows * cols * 3;
        this.cap = Math.max(8, capacity);
        slots = new byte[cap][];
        times = new double[cap];
        seqs = new long[cap];
    }

    /** The array to fill with the next frame's band (RGB, row-major); call commit() after. */
    byte[] slot() {
        int i = (int) (seq % cap);
        if (slots[i] == null) slots[i] = new byte[frameBytes];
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

    /**
     * The picture for [from, to] (ms, frame clock), or null with why[0] set
     * (no frames, riders' speed not found, frames overwritten).
     */
    Picture stitch(double from, double to, String[] why) {
        // Frames in the window (plus one either side), oldest first.
        ArrayList<Integer> idx = new ArrayList<>();
        synchronized (this) {
            long first = Math.max(0, seq - cap + 2); // leave a slot for the writer
            for (long s = first; s < seq; s++) {
                int i = (int) (s % cap);
                double t = times[i];
                if (t >= from - gapMs && t <= to + gapMs) idx.add(i);
            }
        }
        if (idx.size() < 4) { why[0] = "too few frames"; return null; }
        int n = idx.size();
        double[] t = new double[n];
        byte[][] f = new byte[n][];
        long[] took = new long[n];
        synchronized (this) {
            for (int k = 0; k < n; k++) { t[k] = times[idx.get(k)]; f[k] = slots[idx.get(k)]; took[k] = seqs[idx.get(k)]; }
        }

        double v = speed(t, f, why);
        if (Double.isNaN(v)) return null;
        byte[] bg = background(f);
        Picture p = draw(from, to, t, f, bg, v);
        // Frames overwritten while drawing? (Only if the stitch took seconds.)
        synchronized (this) {
            // The writer fills slot seq % cap before commit, so a slot is safe while seq <= its seq + cap - 1.
            if (seq >= took[0] + cap - 1) { why[0] = "frames overwritten"; return null; }
        }
        return p;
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
                if (wb > 0) {
                    sample(fb, (row + b0) * 3, (row + b1) * 3, bw0, bw1, sb);
                    sample(bg, (row + b0) * 3, (row + b1) * 3, bw0, bw1, gb);
                } else { sb[0] = sb[1] = sb[2] = 0; gb[0] = gb[1] = gb[2] = 0; }
                double cr = sa[0] * wa + sb[0] * wb, cg = sa[1] * wa + sb[1] * wb, cb = sa[2] * wa + sb[2] * wb;
                // The empty band at the same places (interpolated like the samples, so its sharp edges cancel out).
                double br = ga[0] * wa + gb[0] * wb, bgg = ga[1] * wa + gb[1] * wb, bb = ga[2] * wa + gb[2] * wb;
                double lr = bg[pc] & 255, lg = bg[pc + 1] & 255, lb = bg[pc + 2] & 255; // the line's empty colour
                double diff = Math.abs(cr - br) + Math.abs(cg - bgg) + Math.abs(cb - bb);
                double al = Math.max(0, Math.min(1, (diff - 36) / 36.0));
                cr = cr * al + lr * (1 - al);
                cg = cg * al + lg * (1 - al);
                cb = cb * al + lb * (1 - al);
                int o = (r * width + x) * 3;
                out[o] = (byte) Math.round(Math.min(255, cr)); out[o + 1] = (byte) Math.round(Math.min(255, cg)); out[o + 2] = (byte) Math.round(Math.min(255, cb));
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
