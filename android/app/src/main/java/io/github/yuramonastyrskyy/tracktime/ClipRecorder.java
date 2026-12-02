package io.github.yuramonastyrskyy.tracktime;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.MediaStore;
import android.util.Range;

import androidx.annotation.OptIn;
import androidx.camera.camera2.interop.Camera2Interop;
import androidx.camera.camera2.interop.ExperimentalCamera2Interop;
import androidx.camera.video.FallbackStrategy;
import androidx.camera.video.MediaStoreOutputOptions;
import androidx.camera.video.Quality;
import androidx.camera.video.QualitySelector;
import androidx.camera.video.Recorder;
import androidx.camera.video.Recording;
import androidx.camera.video.VideoCapture;
import androidx.camera.video.VideoRecordEvent;
import androidx.core.content.ContextCompat;

import android.hardware.camera2.CaptureRequest;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;

/**
 * "Record + time" in the app: films the finish line in 10-minute MP4 parts
 * (no sound) into the phone's Movies/TrackTime folder, alongside the 60 fps
 * detection stream. The page keeps the log; this only makes the video files
 * and tells the page when each part started (elapsedRealtime ms), so the log
 * can say where in which part every lap is.
 *
 * All methods except info() run on the main thread.
 */
@OptIn(markerClass = ExperimentalCamera2Interop.class)
class ClipRecorder {

    static final class Part {
        int n;
        String name;
        Uri uri;
        double startRt = -1;   // best estimate of the first frame, elapsedRealtime ms
        long durNs = 0, bytes = 0;
        boolean done = false;
        String error = null;
    }

    private final Context ctx;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Object lock = new Object();
    private final List<Part> parts = new ArrayList<>();
    private Recorder recorder;
    private VideoCapture<Recorder> videoCapture;
    private Recording active;
    private Part current;
    private String state = "off"; // off | starting | recording | stopping | error
    private String error = null;
    private String baseName = "tracktime";
    private long partMs = 10 * 60_000L;
    private boolean wantNext = false;
    private final Runnable rotate = this::rotate;

    ClipRecorder(Context ctx) { this.ctx = ctx; }

    static boolean supported() { return Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q; }

    /** A new VideoCapture use case for the next bind (same frame-rate range as the rest). */
    VideoCapture<Recorder> makeUseCase(Range<Integer> fpsRange, int bitrate, int rotation) {
        recorder = new Recorder.Builder()
            .setQualitySelector(QualitySelector.from(Quality.HD,
                FallbackStrategy.lowerQualityOrHigherThan(Quality.SD)))
            .setTargetVideoEncodingBitRate(bitrate)
            .build();
        VideoCapture.Builder<Recorder> vb = new VideoCapture.Builder<>(recorder);
        Camera2Interop.Extender<VideoCapture<Recorder>> ve = new Camera2Interop.Extender<>(vb);
        if (fpsRange != null) ve.setCaptureRequestOption(CaptureRequest.CONTROL_AE_TARGET_FPS_RANGE, fpsRange);
        videoCapture = vb.build();
        videoCapture.setTargetRotation(rotation);
        return videoCapture;
    }

    VideoCapture<Recorder> useCase() { return videoCapture; }

    void setRotation(int rotation) { if (videoCapture != null) videoCapture.setTargetRotation(rotation); }

    /** Starts part 1 (the use case must be bound already). */
    void start(String name, double minutes) {
        synchronized (lock) {
            parts.clear();
            error = null;
            baseName = name == null || name.isEmpty() ? "tracktime" : name;
            partMs = Math.max(10_000L, Math.round(minutes * 60_000));
            state = "starting";
        }
        wantNext = true;
        startPart(1);
    }

    void fail(String why) {
        synchronized (lock) { state = "error"; error = why; }
    }

    private void startPart(int n) {
        if (recorder == null) { fail("no recorder"); return; }
        Part p = new Part();
        p.n = n;
        p.name = baseName + "-part" + n + ".mp4";
        ContentValues cv = new ContentValues();
        cv.put(MediaStore.MediaColumns.DISPLAY_NAME, p.name);
        cv.put(MediaStore.MediaColumns.MIME_TYPE, "video/mp4");
        cv.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_MOVIES + "/TrackTime");
        MediaStoreOutputOptions out = new MediaStoreOutputOptions.Builder(ctx.getContentResolver(),
            MediaStore.Video.Media.EXTERNAL_CONTENT_URI).setContentValues(cv).build();
        synchronized (lock) { parts.add(p); current = p; }
        try {
            active = recorder.prepareRecording(ctx, out).start(ContextCompat.getMainExecutor(ctx), ev -> onEvent(p, ev));
        } catch (Exception e) {
            synchronized (lock) { p.error = String.valueOf(e); p.done = true; }
            fail("part " + n + ": " + e);
        }
    }

    private void onEvent(Part p, VideoRecordEvent ev) {
        synchronized (lock) {
            long dur = ev.getRecordingStats().getRecordedDurationNanos();
            p.durNs = dur;
            p.bytes = ev.getRecordingStats().getNumBytesRecorded();
            if (dur > 0) {
                // Event time minus what is recorded: the earliest (least delayed) is best.
                double est = SystemClock.elapsedRealtimeNanos() / 1e6 - dur / 1e6;
                if (p.startRt < 0 || est < p.startRt) p.startRt = est;
            }
            if (ev instanceof VideoRecordEvent.Start) {
                if (p.startRt < 0) p.startRt = SystemClock.elapsedRealtimeNanos() / 1e6;
                if (!"stopping".equals(state)) state = "recording";
            }
        }
        if (ev instanceof VideoRecordEvent.Start) {
            main.removeCallbacks(rotate);
            main.postDelayed(rotate, partMs);
        } else if (ev instanceof VideoRecordEvent.Finalize) {
            VideoRecordEvent.Finalize f = (VideoRecordEvent.Finalize) ev;
            boolean next;
            synchronized (lock) {
                p.done = true;
                p.uri = f.getOutputResults().getOutputUri();
                if (f.hasError()) p.error = "error " + f.getError() + (f.getCause() != null ? ": " + f.getCause().getMessage() : "");
                if (active != null && current == p) active = null;
                next = wantNext && !"stopping".equals(state) && !"error".equals(state);
                if (!next && ("stopping".equals(state) || "recording".equals(state) || "starting".equals(state))) state = "off";
            }
            // A part that failed outright (nothing recorded) stops the chain.
            if (next && p.error != null && p.bytes == 0) { fail("part " + p.n + " " + p.error); return; }
            if (next) startPart(p.n + 1);
        }
    }

    /** Ends this part; the next one starts when it is written (a short gap). */
    private void rotate() {
        Recording r = active;
        if (r == null || !wantNext) return;
        r.stop();
    }

    /** Finishes the current part; info().state becomes "off" once it is written. */
    void stop() {
        wantNext = false;
        main.removeCallbacks(rotate);
        Recording r = active;
        synchronized (lock) {
            if (r == null) { if (!"error".equals(state)) state = "off"; return; }
            state = "stopping";
        }
        r.stop();
    }

    boolean busy() {
        synchronized (lock) { return !"off".equals(state) && !"error".equals(state); }
    }

    String info() {
        try {
            JSONObject o = new JSONObject();
            synchronized (lock) {
                o.put("state", state);
                o.put("error", error == null ? JSONObject.NULL : error);
                o.put("folder", "Movies/TrackTime");
                o.put("rtEpochOffsetMs", System.currentTimeMillis() - SystemClock.elapsedRealtimeNanos() / 1e6);
                JSONArray a = new JSONArray();
                for (Part p : parts) {
                    JSONObject j = new JSONObject();
                    j.put("n", p.n);
                    j.put("name", p.name);
                    j.put("uri", p.uri == null ? JSONObject.NULL : p.uri.toString());
                    j.put("startRt", p.startRt);
                    j.put("durMs", p.durNs / 1e6);
                    j.put("bytes", p.bytes);
                    j.put("done", p.done);
                    j.put("error", p.error == null ? JSONObject.NULL : p.error);
                    a.put(j);
                }
                o.put("parts", a);
            }
            return o.toString();
        } catch (Exception e) {
            return "{\"state\":\"error\",\"error\":\"" + e.getClass().getSimpleName() + "\",\"parts\":[]}";
        }
    }

    /** Writes a file into Download/TrackTime. Returns "Download/TrackTime/<name>" or "" on failure. */
    static String saveDownload(Context ctx, String name, String mime, byte[] data) {
        if (!supported()) return "";
        try {
            ContentResolver cr = ctx.getContentResolver();
            ContentValues cv = new ContentValues();
            cv.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
            cv.put(MediaStore.MediaColumns.MIME_TYPE, mime == null || mime.isEmpty() ? "application/octet-stream" : mime);
            cv.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/TrackTime");
            Uri uri = cr.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
            if (uri == null) return "";
            try (OutputStream os = cr.openOutputStream(uri)) {
                if (os == null) return "";
                os.write(data);
            }
            return Environment.DIRECTORY_DOWNLOADS + "/TrackTime/" + name;
        } catch (Exception e) {
            return "";
        }
    }
}
