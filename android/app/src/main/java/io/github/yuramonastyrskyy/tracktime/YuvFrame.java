package io.github.yuramonastyrskyy.tracktime;

import java.nio.ByteBuffer;

/**
 * One camera frame's Y, U and V planes, copied as they are. The copy is a
 * plain memory copy (well under a millisecond), so the camera thread can keep
 * the frames while riders cross and leave the slow part, the half-size RGB
 * picture rider identification needs (rgbHalf: about 40 times the copy), to a
 * worker once the riders have passed (QuietWork).
 *
 * Plain Java (no Android): tested on a desktop (YuvFrameTest).
 */
final class YuvFrame {
    byte[] y = new byte[0], u = new byte[0], v = new byte[0];
    int ylen, ulen, vlen;          // bytes copied into each
    int iw, ih, rot;               // sensor picture size; rotation to the display (degrees)
    int ys, yps, us, ups, vs, vps; // row and pixel strides of the planes
    double t;                      // sensor time (ms)

    /** Copies the planes: each buffer from 0 to its limit, as the camera gives it. */
    void copy(ByteBuffer yb, int ys, int yps, ByteBuffer ub, int us, int ups, ByteBuffer vb, int vs, int vps,
              int iw, int ih, int rot, double t) {
        y = grab(yb, y); ylen = yb.limit();
        u = grab(ub, u); ulen = ub.limit();
        v = grab(vb, v); vlen = vb.limit();
        this.ys = ys; this.yps = yps; this.us = us; this.ups = ups; this.vs = vs; this.vps = vps;
        this.iw = iw; this.ih = ih; this.rot = rot; this.t = t;
    }

    private static byte[] grab(ByteBuffer b, byte[] into) {
        ByteBuffer d = b.duplicate();
        d.position(0);
        int n = d.remaining();
        if (into.length < n) into = new byte[n];
        d.get(into, 0, n);
        return into;
    }

    /** Memory the copies take. */
    long bytes() { return (long) y.length + u.length + v.length; }

    /**
     * Half-size RGB in display orientation (2x2 luma average, full-range BT.601),
     * the picture rider identification works on; size gets [w, h]. Fills `into`
     * when it is exactly that size, else a new array. The numbers are the ones
     * the camera thread used to make from the frame itself.
     */
    byte[] rgbHalf(int[] size, byte[] into) {
        boolean turned = rot == 90 || rot == 270;
        int W = turned ? ih : iw, H = turned ? iw : ih; // display size, full
        int dw = W / 2, dh = H / 2;
        byte[] out = into != null && into.length == dw * dh * 3 ? into : new byte[dw * dh * 3];
        byte[] yc = y, uc = u, vc = v;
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
                if (p + ys + yps < ylen) yv = ((yc[p] & 255) + (yc[p + yps] & 255) + (yc[p + ys] & 255) + (yc[p + ys + yps] & 255)) >> 2;
                int up = (sy >> 1) * us + (sx >> 1) * ups, vp = (sy >> 1) * vs + (sx >> 1) * vps;
                int U = (up < ulen ? uc[up] & 255 : 128) - 128, V = (vp < vlen ? vc[vp] & 255 : 128) - 128;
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
}
