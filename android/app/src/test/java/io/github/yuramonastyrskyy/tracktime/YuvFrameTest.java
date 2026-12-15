package io.github.yuramonastyrskyy.tracktime;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertSame;

import java.nio.ByteBuffer;
import java.util.Random;
import org.junit.Test;

/**
 * The worker's RGB picture from a copied frame must be exactly the one the
 * camera thread used to make from the frame itself (TrackCameraPlugin.toRgbHalf
 * before app interface 9), so rider identification sees the same pixels.
 */
public class YuvFrameTest {

    /** A YUV_420_888 frame as the camera gives it: padded rows, U and V planar or interleaved. */
    static final class Planes {
        ByteBuffer y, u, v;
        int ys, yps, us, ups, vs, vps, iw, ih;
    }

    static Planes planes(int iw, int ih, boolean interleaved, int pad, long seed) {
        Random r = new Random(seed);
        Planes p = new Planes();
        p.iw = iw; p.ih = ih;
        p.ys = iw + pad; p.yps = 1;
        byte[] y = new byte[p.ys * (ih - 1) + iw]; // the last row has no padding, as on phones
        r.nextBytes(y);
        p.y = ByteBuffer.wrap(y);
        int cw = iw / 2, ch = ih / 2;
        if (interleaved) {
            // One buffer, V and U taking turns (NV21); each plane is a view that ends a byte early.
            p.us = p.vs = iw + pad; p.ups = p.vps = 2;
            byte[] uv = new byte[p.us * (ch - 1) + cw * 2];
            r.nextBytes(uv);
            ByteBuffer all = ByteBuffer.wrap(uv);
            ByteBuffer vd = all.duplicate(); vd.position(0); vd.limit(uv.length - 1);
            ByteBuffer ud = all.duplicate(); ud.position(1); ud.limit(uv.length);
            p.v = vd.slice();
            p.u = ud.slice();
        } else {
            p.us = p.vs = cw + pad / 2; p.ups = p.vps = 1;
            byte[] u = new byte[p.us * (ch - 1) + cw], v = new byte[p.vs * (ch - 1) + cw];
            r.nextBytes(u);
            r.nextBytes(v);
            p.u = ByteBuffer.wrap(u);
            p.v = ByteBuffer.wrap(v);
        }
        return p;
    }

    static void copy(YuvFrame f, Planes p, int rot, double t) {
        f.copy(p.y, p.ys, p.yps, p.u, p.us, p.ups, p.v, p.vs, p.vps, p.iw, p.ih, rot, t);
    }

    private static byte[] copyPlane(ByteBuffer b, byte[] into) {
        ByteBuffer d = b.duplicate();
        d.position(0);
        int n = d.remaining();
        if (into.length < n) into = new byte[n];
        d.get(into, 0, n);
        return into;
    }

    /** The camera thread's conversion before app interface 9, word for word. */
    static byte[] oldRgbHalf(Planes pl, int rot, int[] size) {
        int iw = pl.iw, ih = pl.ih;
        byte[] yCopy = copyPlane(pl.y, new byte[0]);
        byte[] uCopy = copyPlane(pl.u, new byte[0]);
        byte[] vCopy = copyPlane(pl.v, new byte[0]);
        int ys = pl.ys, yps = pl.yps;
        int us = pl.us, ups = pl.ups, vs = pl.vs, vps = pl.vps;
        boolean turned = rot == 90 || rot == 270;
        int W = turned ? ih : iw, H = turned ? iw : ih; // display size, full
        int dw = W / 2, dh = H / 2;
        byte[] out = new byte[dw * dh * 3];
        int ylen = yCopy.length, ulen = uCopy.length, vlen = vCopy.length;
        for (int dy = 0; dy < dh; dy++) {
            for (int dx = 0; dx < dw; dx++) {
                int X = dx * 2, Y = dy * 2; // display pixel (top-left of the 2x2)
                int sx, sy;
                switch (rot) {
                    case 90: sx = Y; sy = ih - 2 - X; break;
                    case 180: sx = iw - 2 - X; sy = ih - 2 - Y; break;
                    case 270: sx = iw - 2 - Y; sy = X; break;
                    default: sx = X; sy = Y;
                }
                sx = Math.max(0, Math.min(iw - 2, sx)); sy = Math.max(0, Math.min(ih - 2, sy));
                int p = sy * ys + sx * yps;
                int yv = 0;
                if (p + ys + yps < ylen) yv = ((yCopy[p] & 255) + (yCopy[p + yps] & 255) + (yCopy[p + ys] & 255) + (yCopy[p + ys + yps] & 255)) >> 2;
                int up = (sy >> 1) * us + (sx >> 1) * ups, vp = (sy >> 1) * vs + (sx >> 1) * vps;
                int U = (up < ulen ? uCopy[up] & 255 : 128) - 128, V = (vp < vlen ? vCopy[vp] & 255 : 128) - 128;
                int r = yv + Math.round(1.402f * V), g = yv - Math.round(0.344136f * U + 0.714136f * V), b = yv + Math.round(1.772f * U);
                int o = (dy * dw + dx) * 3;
                out[o] = (byte) (r < 0 ? 0 : (r > 255 ? 255 : r));
                out[o + 1] = (byte) (g < 0 ? 0 : (g > 255 ? 255 : g));
                out[o + 2] = (byte) (b < 0 ? 0 : (b > 255 ? 255 : b));
            }
        }
        size[0] = dw; size[1] = dh;
        return out;
    }

    @Test
    public void sameRgbAsTheCameraThreadMade() {
        int seed = 1;
        for (boolean interleaved : new boolean[] { true, false }) {
            for (int rot : new int[] { 0, 90, 180, 270 }) {
                Planes p = planes(96, 64, interleaved, 32, seed++);
                int[] want = new int[2], got = new int[2];
                byte[] old = oldRgbHalf(p, rot, want);
                YuvFrame f = new YuvFrame();
                copy(f, p, rot, 0);
                assertArrayEquals("rot " + rot + (interleaved ? " NV21" : " planar"), old, f.rgbHalf(got, null));
                assertArrayEquals(want, got);
            }
        }
    }

    @Test
    public void sameRgbAtTheCameraSize() {
        // 1280 x 720, portrait (rot 90), interleaved U/V with padded rows: the phone's analysis frames.
        Planes p = planes(1280, 720, true, 64, 7);
        int[] want = new int[2], got = new int[2];
        byte[] old = oldRgbHalf(p, 90, want);
        YuvFrame f = new YuvFrame();
        copy(f, p, 90, 0);
        assertArrayEquals(old, f.rgbHalf(got, null));
        assertEquals(360, got[0]);
        assertEquals(640, got[1]);
    }

    @Test
    public void aCopyKeepsTheFrameAfterTheCameraReusesItsBuffers() {
        Planes p = planes(96, 64, true, 16, 3);
        int[] size = new int[2];
        byte[] old = oldRgbHalf(p, 90, size);
        YuvFrame f = new YuvFrame();
        copy(f, p, 90, 12.5);
        // The camera writes the next frame into the same buffers.
        Random r = new Random(99);
        for (ByteBuffer b : new ByteBuffer[] { p.y, p.u, p.v }) {
            for (int i = 0; i < b.limit(); i++) b.put(i, (byte) r.nextInt(256));
        }
        assertArrayEquals(old, f.rgbHalf(size, null));
        assertEquals(12.5, f.t, 0);
    }

    @Test
    public void reusedCopiesAndPicturesGiveTheSameNumbers() {
        // A kept copy is reused for later frames (smaller ones too); the worker's picture array as well.
        Planes big = planes(128, 96, true, 32, 11), small = planes(96, 64, false, 8, 12), again = planes(96, 64, true, 32, 13);
        YuvFrame f = new YuvFrame();
        int[] size = new int[2], want = new int[2];
        copy(f, big, 90, 0);
        byte[] pic = f.rgbHalf(size, null);
        assertArrayEquals(oldRgbHalf(big, 90, want), pic);
        long bytes = f.bytes();
        copy(f, small, 90, 0);
        assertEquals("arrays reused, not grown", bytes, f.bytes());
        assertArrayEquals(oldRgbHalf(small, 90, want), f.rgbHalf(size, pic));
        copy(f, again, 90, 0);
        byte[] first = f.rgbHalf(size, null);
        byte[] into = new byte[first.length];
        assertSame("the worker's array is filled when it fits", into, f.rgbHalf(size, into));
        assertArrayEquals(oldRgbHalf(again, 90, want), into);
    }
}
