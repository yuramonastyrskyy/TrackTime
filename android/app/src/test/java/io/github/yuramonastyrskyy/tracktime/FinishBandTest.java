package io.github.yuramonastyrskyy.tracktime;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.util.Arrays;
import java.util.Random;
import org.junit.Test;

/**
 * A stitched picture that waits (QuietWork) is made from exactly the frames it
 * was asked for, however far the camera has gone on: the same picture as one
 * stitched at once.
 */
public class FinishBandTest {
    static final int ROWS = 40, COLS = 32, STEP = 3; // riders move STEP band samples per frame
    static final double FRAME_MS = 1000.0 / 60;

    /** A texture riding across the band: frame k shows it moved by k * STEP. */
    static final byte[][] TEXTURE = new byte[ROWS][4096];
    static {
        Random r = new Random(5);
        for (byte[] row : TEXTURE) r.nextBytes(row);
    }

    static void put(FinishBand fb, int k) {
        byte[] b = fb.slot();
        for (int r = 0; r < ROWS; r++) {
            for (int c = 0; c < COLS; c++) {
                byte v = TEXTURE[r][(c + k * STEP) % TEXTURE[r].length];
                int p = (r * COLS + c) * 3;
                b[p] = v; b[p + 1] = (byte) (v ^ 0x55); b[p + 2] = (byte) (255 - v);
            }
        }
        fb.commit(1000 + k * FRAME_MS);
    }

    /** Ring of 4.5 s at 60 fps, as the app makes it. */
    static FinishBand band() { return new FinishBand(ROWS, COLS, (int) Math.ceil(60 * 4.5)); }

    @Test
    public void aWaitingPictureIsTheSameAsOneMadeAtOnce() {
        double from = 1000 + 60 * FRAME_MS, to = 1000 + 240 * FRAME_MS; // 1 s before to 2 s after, crossing at frame 120
        FinishBand now = band(), later = band();
        for (int k = 0; k <= 250; k++) { put(now, k); put(later, k); }
        String[] why = new String[1];
        FinishBand.Picture a = now.stitch(from, to, why);
        assertNotNull(why[0], a);

        FinishBand.Pin pin = later.pin(from, to);
        // The camera goes on for 10 s (the riders pass, then the spare time comes): the ring wraps twice.
        for (int k = 251; k <= 850; k++) put(later, k);
        FinishBand.Picture b = later.stitch(pin, why);
        later.unpin(pin);
        assertNotNull(why[0], b);
        assertEquals(a.width, b.width);
        assertEquals(a.height, b.height);
        assertEquals(a.speed, b.speed, 0);
        assertEquals(a.t0, b.t0, 0);
        assertArrayEquals(a.frames, b.frames, 0);
        assertArrayEquals(a.rgb, b.rgb);
        assertEquals(0, later.pinCount());
        // Without the pin those frames would be gone by now.
        assertNull(later.stitch(from, to, why));
        assertEquals("too few frames", why[0]);
    }

    @Test
    public void pinnedFramesStayAsTheyWere() {
        FinishBand fb = band();
        for (int k = 0; k < 100; k++) put(fb, k);
        FinishBand.Pin p = fb.pin(1000 + 20 * FRAME_MS, 1000 + 60 * FRAME_MS);
        byte[][] copy = new byte[p.f.length][];
        for (int i = 0; i < copy.length; i++) copy[i] = p.f[i].clone();
        for (int k = 100; k < 1000; k++) put(fb, k);
        for (int i = 0; i < copy.length; i++) assertArrayEquals("frame " + i, copy[i], p.f[i]);
        // gapMs (150) either side of the window: 9 frames each side at 60 fps.
        double from = 1000 + 20 * FRAME_MS;
        assertTrue("first " + p.t[0], p.t[0] <= from - 150 + FRAME_MS && p.t[0] >= from - 150 - 1e-6);
        fb.unpin(p);
        fb.unpin(p); // twice does no harm
        assertEquals(0, fb.pinCount());
    }

    @Test
    public void arraysOfAPictureAreReusedAfterwards() {
        FinishBand fb = band();
        for (int k = 0; k < 300; k++) put(fb, k);
        FinishBand.Pin p1 = fb.pin(1000 + 200 * FRAME_MS, 1000 + 280 * FRAME_MS);
        for (int k = 300; k < 600; k++) put(fb, k); // the ring took new arrays for the pinned slots
        fb.unpin(p1);                               // p1's arrays wait to be reused
        FinishBand.Pin p2 = fb.pin(1000 + 500 * FRAME_MS, 1000 + 580 * FRAME_MS);
        int reused = 0;
        for (int k = 600; k < 900; k++) {
            byte[] s = fb.slot();
            for (byte[] old : p1.f) if (old == s) { reused++; break; }
            put(fb, k);
        }
        assertTrue("reused " + reused, reused >= p1.f.length - 1);
        for (int i = 0; i < p2.f.length; i++) {
            for (byte[] old : p1.f) assertTrue("p2 keeps its own frames", old != p2.f[i]);
        }
        fb.unpin(p2);
    }

    @Test
    public void twoPicturesHoldingTheSameFrames() {
        FinishBand fb = band();
        for (int k = 0; k < 200; k++) put(fb, k);
        FinishBand.Pin a = fb.pin(1000 + 100 * FRAME_MS, 1000 + 150 * FRAME_MS);
        FinishBand.Pin b = fb.pin(1000 + 120 * FRAME_MS, 1000 + 180 * FRAME_MS);
        byte[][] keepB = new byte[b.f.length][];
        for (int i = 0; i < keepB.length; i++) keepB[i] = b.f[i].clone();
        for (int k = 200; k < 500; k++) put(fb, k);
        fb.unpin(a);                                 // b still holds the shared frames
        for (int k = 500; k < 900; k++) put(fb, k);  // the ring reuses only what a alone held
        for (int i = 0; i < keepB.length; i++) assertTrue("frame " + i, Arrays.equals(keepB[i], b.f[i]));
        fb.unpin(b);
        assertEquals(0, fb.pinCount());
    }
}
