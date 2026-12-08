// Desktop check of the stitched photo-finish (FinishBand.java) on a video.
//   node test/photo-finish-band.mjs makes the points file and runs this; by hand:
//   javac -d /tmp/fb android/app/src/main/java/io/github/yuramonastyrskyy/tracktime/FinishBand.java android/tools/FinishBandReplay.java
//   ffmpeg -i clip.mp4 -f rawvideo -pix_fmt rgb24 - | java -cp /tmp/fb io.github.yuramonastyrskyy.tracktime.FinishBandReplay points.txt W H fps out-dir t1,t2,...
// points.txt: "rows,cols,u,v,u,v..." (js/photofinish.js bandText). Crossing times in ms of video time.
// Writes one PPM per crossing (1 s before to 2 s after), as the app would picture it.
package io.github.yuramonastyrskyy.tracktime;

import java.io.*;
import java.nio.file.*;

public class FinishBandReplay {
    public static void main(String[] a) throws Exception {
        String[] pts = new String(Files.readAllBytes(Paths.get(a[0]))).trim().split(",");
        int W = Integer.parseInt(a[1]), H = Integer.parseInt(a[2]);
        double fps = Double.parseDouble(a[3]);
        String out = a[4];
        String[] ts = a[5].split(",");
        double[] cross = new double[ts.length];
        for (int i = 0; i < ts.length; i++) cross[i] = Double.parseDouble(ts[i]);
        int rows = Integer.parseInt(pts[0]), cols = Integer.parseInt(pts[1]);
        int n = rows * cols;
        int[] at = new int[n];
        for (int i = 0; i < n; i++) {
            float u = Float.parseFloat(pts[2 + i * 2]), v = Float.parseFloat(pts[3 + i * 2]);
            int x = Math.max(0, Math.min(W - 1, (int) (u * W))), y = Math.max(0, Math.min(H - 1, (int) (v * H)));
            at[i] = (y * W + x) * 3;
        }
        FinishBand band = new FinishBand(rows, cols, (int) Math.ceil(fps * 4.5));
        byte[] frame = new byte[W * H * 3];
        DataInputStream in = new DataInputStream(new BufferedInputStream(System.in, 1 << 22));
        int next = 0;
        for (long k = 0; next < cross.length; k++) {
            try { in.readFully(frame); } catch (EOFException e) { break; }
            double t = k * 1000.0 / fps;
            byte[] s = band.slot();
            for (int i = 0; i < n; i++) { s[i * 3] = frame[at[i]]; s[i * 3 + 1] = frame[at[i] + 1]; s[i * 3 + 2] = frame[at[i] + 2]; }
            band.commit(t);
            while (next < cross.length && t >= cross[next] + 2000) {
                String[] why = new String[1];
                long t0 = System.nanoTime();
                FinishBand.Picture p = band.stitch(cross[next] - 1000, cross[next] + 2000, why);
                long ms = (System.nanoTime() - t0) / 1_000_000;
                if (p == null) System.out.println("crossing " + cross[next] + ": " + why[0]);
                else {
                    System.out.printf("crossing %.0f: %dx%d, speed %.3f samples/ms, %.3f ms per column, gain %.2f, %d ms%n", cross[next], p.width, p.height, p.speed, p.stepMs, p.gain, ms);
                    try (OutputStream o = new BufferedOutputStream(new FileOutputStream(out + "/band-" + (next + 1) + ".ppm"))) {
                        o.write(("P6\n" + p.width + " " + p.height + "\n255\n").getBytes());
                        o.write(p.rgb);
                    }
                }
                next++;
            }
        }
    }
}
