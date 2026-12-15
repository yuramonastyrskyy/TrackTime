package io.github.yuramonastyrskyy.tracktime;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.hardware.camera2.CameraCaptureSession;
import android.hardware.camera2.CameraManager;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraMetadata;
import android.hardware.camera2.CaptureRequest;
import android.hardware.camera2.CaptureResult;
import android.hardware.camera2.TotalCaptureResult;
import android.hardware.camera2.params.StreamConfigurationMap;
import android.net.Uri;
import android.os.SystemClock;
import android.util.Base64;
import android.util.Range;
import android.util.Rational;
import android.util.Size;
import android.view.Surface;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import androidx.annotation.NonNull;
import androidx.annotation.OptIn;
import androidx.camera.camera2.interop.Camera2CameraControl;
import androidx.camera.camera2.interop.Camera2CameraInfo;
import androidx.camera.camera2.interop.Camera2Interop;
import androidx.camera.camera2.interop.CaptureRequestOptions;
import androidx.camera.camera2.interop.ExperimentalCamera2Interop;
import androidx.camera.core.Camera;
import androidx.camera.core.CameraInfo;
import androidx.camera.core.CameraSelector;
import androidx.camera.core.ImageAnalysis;
import androidx.camera.core.ImageProxy;
import androidx.camera.core.Preview;
import androidx.camera.core.resolutionselector.AspectRatioStrategy;
import androidx.camera.core.resolutionselector.ResolutionSelector;
import androidx.camera.core.resolutionselector.ResolutionStrategy;
import androidx.camera.lifecycle.ProcessCameraProvider;
import androidx.camera.view.PreviewView;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

import com.getcapacitor.Plugin;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.common.util.concurrent.ListenableFuture;

import org.json.JSONArray;
import org.json.JSONObject;

import android.graphics.Bitmap;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.nio.ByteBuffer;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * The native camera for TrackTime.
 *
 * The web page (loaded from GitHub Pages) finds this as window.TrackTimeNative.
 * The camera runs here with CameraX at a fixed frame rate; its preview is drawn
 * natively behind the (transparent) web view. For every frame only the
 * finish-line sample pixels the page asks for (setPoints) are read from the Y
 * plane, together with the sensor timestamp, and queued for the page to pull
 * (frames). The page runs the same detector.js on them as in the browser.
 *
 * Exposure and focus run automatically in Set up; lock() freezes what they
 * metered (manual sensor values, so the frame rate cannot drop in a dim hall),
 * and nudge() makes the locked picture brighter or darker in 1/3 stops.
 *
 * Plain @JavascriptInterface methods (not Capacitor plugin calls), so it works
 * on every page the web view loads, including copies served by the service
 * worker. Bump VERSION when this interface changes; the page checks it.
 */
@CapacitorPlugin(name = "TrackCamera", requestCodes = { TrackCameraPlugin.PERM_CODE })
@OptIn(markerClass = ExperimentalCamera2Interop.class)
public class TrackCameraPlugin extends Plugin {

    static final int VERSION = 9; // 9: heavy work waits for the spare time after a lap (spare(), info().work*); 8: rider models downloaded in the app (models*), not bundled; 7: stitched photo-finish (band*), shutter(); 6: Record + time (rec*, saveFile, snap*); 2: rider identification (riders*); 3: info().highSpeed; 4: rider colour features v2 (fv); 5: start({slowmo}), info().mode
    static final int PERM_CODE = 7101;
    private static final int MAX_QUEUE = 360; // 3 s at 120 fps if the page stops pulling

    private final Object lock = new Object();
    // The frame thread does only light work (line samples, the photo-finish band,
    // plain copies for rider identification), so it may go first on the CPU.
    private final ExecutorService analysisExecutor = Executors.newSingleThreadExecutor(r -> new Thread(() -> {
        try { android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_URGENT_DISPLAY); } catch (Throwable ignored) { }
        r.run();
    }, "tt-frames"));
    // The heavy work (rider identification, stitched photo-finish) runs one job at
    // a time, at a lower priority, in the spare time after each lap: QuietWork.
    // Not THREAD_PRIORITY_BACKGROUND (10): Android would also keep that thread to
    // the small cores, and the rider models would no longer fit in the spare time.
    private static final int HEAVY_PRIORITY = 5;
    private final QuietWork work = new QuietWork(r -> new Thread(() -> {
        try { android.os.Process.setThreadPriority(HEAVY_PRIORITY); } catch (Throwable ignored) { }
        r.run();
    }, "tt-heavy"));
    /** A photo-finish picture runs at the latest this long after it was asked for, quiet or not. */
    private static final double PHOTO_MAX_WAIT_MS = 30000;

    private PreviewView previewView;
    private ProcessCameraProvider provider;
    private Camera camera;
    private ImageAnalysis analysis;
    private Preview preview;
    private CameraSelector backSel;
    private ClipRecorder clips;          // Record + time (video parts), while bound
    private int recBitrate = 6_000_000;  // 720p60: about 45 MB a minute
    private volatile boolean snapWanted = false;
    private volatile byte[] snapJpeg = null;
    private boolean running = false;
    private String error = null;
    private String permission = "prompt";
    private int fpsWanted = 60;
    // Slow-motion test mode (HighSpeedCamera): asked for by the page, used when the phone has it.
    private boolean slowmoWanted = false;
    private HighSpeedCamera hs = null;
    private SurfaceView hsView = null;
    private String slowmoNote = "";
    private Range<Integer> fpsRange = null;
    private String fpsRanges = "";
    /** Slow-motion (constrained high-speed) modes, e.g. "120 240 at 1280x720"; empty if none. */
    private String highSpeed = "";
    private boolean manualSensor = false;
    private int timestampSource = CameraMetadata.SENSOR_INFO_TIMESTAMP_SOURCE_UNKNOWN;

    // Latest values the camera metered (from capture results).
    private volatile Long lastExposureNs = null;
    private volatile Integer lastIso = null;
    private volatile Float lastFocus = null;
    private volatile Integer lastAeState = null;
    private Range<Integer> isoRange = null;
    private Range<Long> exposureRange = null;
    private Range<Integer> evRange = null;
    private Rational evStep = null;

    // Lock state.
    private boolean locked = false;
    private long lockedExposureNs = 0;
    private int lockedIso = 0;
    private Float lockedFocus = null;
    private int nudgeThirds = 0;   // brighter (+) / darker (-) in 1/3 stops, kept across Start/Stop
    private int nudgeAtLock = 0;   // already in the metered values when lock() was called

    // Sample points from the page: normalised (0..1) picture coordinates in
    // display orientation, as pairs u,v.
    private float[] points = new float[0];
    private int pointsVersion = 0;
    // Stitched photo-finish (FinishBand): band points from the page (u,v pairs,
    // row-major rows x cols), the band of every frame, and pictures being made.
    private float[] bandPts = new float[0];
    private volatile FinishBand band = null;
    private int[] bandY = new int[0], bandU = new int[0], bandV = new int[0];
    private int bandFor = -1, bandIW = 0, bandIH = 0, bandRot = -1, bandYS = 0, bandUS = 0, bandVS = 0;
    private int bandVersion = 0;
    private final java.util.Map<Integer, String> bandDone = new java.util.HashMap<>();
    private int bandNextId = 1;
    // Shutter for photo-finish (ns, 0 = as metered): used while locked, 60 fps mode only.
    private long shutterNs = 0;
    private long appliedExposureNs = 0;
    private int appliedIso = 0;
    // Index cache for the current image layout.
    private int[] index = new int[0];
    private int indexFor = -1, indexW = 0, indexH = 0, indexRot = -1, indexStride = 0;

    // Frame queue for the page.
    private final ArrayDeque<double[]> queueTimes = new ArrayDeque<>();
    private final ArrayDeque<byte[]> queueData = new ArrayDeque<>();
    private int queueN = 0;
    private long frameCount = 0, dropped = 0, queueOverflow = 0;
    private long lastTsNs = 0;
    private int width = 0, height = 0, rotation = 0; // display-oriented size
    private int fpsNow = 0;
    private long fpsWindowStart = 0, fpsWindowFrames = 0;

    private String pendingHash = null;

    @Override
    public void load() {
        WebView wv = getBridge().getWebView();
        wv.addJavascriptInterface(new Api(), "TrackTimeNative");
        wv.getSettings().setMediaPlaybackRequiresUserGesture(false);
        permission = hasCamera() ? "granted" : "prompt";
        takeIntent(getActivity().getIntent());
    }

    // ---------- Pacemaker "Open in app" links: tracktime://open?pm=... ----------

    @Override
    protected void handleOnNewIntent(Intent intent) {
        if (takeIntent(intent)) {
            getBridge().getWebView().post(() -> getBridge().getWebView().evaluateJavascript(
                "window.__ttNativeIntent && window.__ttNativeIntent()", null));
        }
    }

    private boolean takeIntent(Intent intent) {
        if (intent == null) return false;
        Uri data = intent.getData();
        if (data == null || !"tracktime".equals(data.getScheme())) return false;
        String pm = data.getQueryParameter("pm");
        if (pm == null || pm.isEmpty()) return false;
        synchronized (lock) { pendingHash = "#pm=" + pm; }
        return true;
    }

    // ---------- permission ----------

    private boolean hasCamera() {
        return ContextCompat.checkSelfPermission(getContext(), Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED;
    }

    @Override
    protected void handleRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        if (requestCode != PERM_CODE) return;
        if (hasCamera()) {
            permission = "granted";
        } else {
            boolean canAsk = ActivityCompat.shouldShowRequestPermissionRationale(getActivity(), Manifest.permission.CAMERA);
            permission = canAsk ? "prompt-again" : "denied";
        }
    }

    // ---------- camera ----------

    private void startCamera() {
        getActivity().runOnUiThread(() -> {
            if (running) return;
            error = null;
            if (!hasCamera()) { error = "no-permission"; return; }
            slowmoNote = "";
            if (slowmoWanted && startSlowmo()) return;
            ListenableFuture<ProcessCameraProvider> f = ProcessCameraProvider.getInstance(getContext());
            f.addListener(() -> {
                try {
                    provider = f.get();
                    bind();
                } catch (Exception e) {
                    error = "start: " + e;
                }
            }, ContextCompat.getMainExecutor(getContext()));
        });
    }

    private void bind() {
        CameraInfo back = null;
        for (CameraInfo ci : provider.getAvailableCameraInfos()) {
            Integer facing = Camera2CameraInfo.from(ci).getCameraCharacteristic(CameraCharacteristics.LENS_FACING);
            if (facing != null && facing == CameraCharacteristics.LENS_FACING_BACK) { back = ci; break; }
        }
        if (back == null) { error = "no back camera"; return; }
        Camera2CameraInfo c2 = Camera2CameraInfo.from(back);
        readCharacteristics(c2);

        ResolutionSelector sel = new ResolutionSelector.Builder()
            .setAspectRatioStrategy(AspectRatioStrategy.RATIO_16_9_FALLBACK_AUTO_STRATEGY)
            .setResolutionStrategy(new ResolutionStrategy(new Size(1280, 720),
                ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER))
            .build();

        Preview.Builder pb = new Preview.Builder().setResolutionSelector(sel);
        Camera2Interop.Extender<Preview> pe = new Camera2Interop.Extender<>(pb);
        if (fpsRange != null) pe.setCaptureRequestOption(CaptureRequest.CONTROL_AE_TARGET_FPS_RANGE, fpsRange);
        pe.setSessionCaptureCallback(new CameraCaptureSession.CaptureCallback() {
            @Override
            public void onCaptureCompleted(@NonNull CameraCaptureSession s, @NonNull CaptureRequest r, @NonNull TotalCaptureResult res) {
                Long e = res.get(CaptureResult.SENSOR_EXPOSURE_TIME);
                Integer iso = res.get(CaptureResult.SENSOR_SENSITIVITY);
                Float fd = res.get(CaptureResult.LENS_FOCUS_DISTANCE);
                if (e != null) lastExposureNs = e;
                if (iso != null) lastIso = iso;
                if (fd != null) lastFocus = fd;
                lastAeState = res.get(CaptureResult.CONTROL_AE_STATE);
            }
        });
        preview = pb.build();

        ImageAnalysis.Builder ab = new ImageAnalysis.Builder()
            .setResolutionSelector(sel)
            .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
            .setOutputImageFormat(ImageAnalysis.OUTPUT_IMAGE_FORMAT_YUV_420_888);
        Camera2Interop.Extender<ImageAnalysis> ae = new Camera2Interop.Extender<>(ab);
        if (fpsRange != null) ae.setCaptureRequestOption(CaptureRequest.CONTROL_AE_TARGET_FPS_RANGE, fpsRange);
        analysis = ab.build();
        analysis.setAnalyzer(analysisExecutor, this::analyze);

        showPreview();
        preview.setSurfaceProvider(previewView.getSurfaceProvider());
        provider.unbindAll();
        backSel = back.getCameraSelector();
        camera = provider.bindToLifecycle(getActivity(), backSel, preview, analysis);
        running = true;
        locked = false;
        work.reset(); // the page says again what timing needs
        applyLock(); // the nudge, if any, as compensation
        synchronized (lock) {
            frameCount = 0; dropped = 0; queueOverflow = 0; lastTsNs = 0;
            queueTimes.clear(); queueData.clear();
            fpsWindowStart = 0; fpsWindowFrames = 0; fpsNow = 0;
        }
        getActivity().getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    }

    private void readCharacteristics(Camera2CameraInfo c2) {
        Range<Integer>[] ranges = c2.getCameraCharacteristic(CameraCharacteristics.CONTROL_AE_AVAILABLE_TARGET_FPS_RANGES);
        StringBuilder sb = new StringBuilder();
        // Prefer exactly [wanted, wanted]; else the range reaching it with the
        // highest floor; else the fastest range there is.
        Range<Integer> wanted = null, best = null;
        if (ranges != null) {
            for (Range<Integer> r : ranges) {
                if (sb.length() > 0) sb.append(' ');
                sb.append(r.getLower()).append('-').append(r.getUpper());
                if (r.getUpper() == fpsWanted && (wanted == null || r.getLower() > wanted.getLower())) wanted = r;
                if (best == null || r.getUpper() > best.getUpper()
                    || (r.getUpper().equals(best.getUpper()) && r.getLower() > best.getLower())) best = r;
            }
        }
        fpsRanges = sb.toString();
        fpsRange = wanted != null ? wanted : best;
        highSpeed = highSpeedText(c2);
        int[] caps = c2.getCameraCharacteristic(CameraCharacteristics.REQUEST_AVAILABLE_CAPABILITIES);
        manualSensor = false;
        if (caps != null) for (int c : caps) if (c == CameraMetadata.REQUEST_AVAILABLE_CAPABILITIES_MANUAL_SENSOR) manualSensor = true;
        isoRange = c2.getCameraCharacteristic(CameraCharacteristics.SENSOR_INFO_SENSITIVITY_RANGE);
        exposureRange = c2.getCameraCharacteristic(CameraCharacteristics.SENSOR_INFO_EXPOSURE_TIME_RANGE);
        evRange = c2.getCameraCharacteristic(CameraCharacteristics.CONTROL_AE_COMPENSATION_RANGE);
        evStep = c2.getCameraCharacteristic(CameraCharacteristics.CONTROL_AE_COMPENSATION_STEP);
        Integer ts = c2.getCameraCharacteristic(CameraCharacteristics.SENSOR_INFO_TIMESTAMP_SOURCE);
        timestampSource = ts == null ? CameraMetadata.SENSOR_INFO_TIMESTAMP_SOURCE_UNKNOWN : ts;
    }

    /**
     * The camera's slow-motion modes (120/240 fps). They need a special capture
     * session that this plugin does not use yet; listed so we know what the
     * phone could do.
     */
    private static String highSpeedText(Camera2CameraInfo c2) {
        try {
            StreamConfigurationMap m = c2.getCameraCharacteristic(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP);
            if (m == null) return "";
            java.util.TreeSet<Integer> rates = new java.util.TreeSet<>();
            for (Range<Integer> r : m.getHighSpeedVideoFpsRanges()) rates.add(r.getUpper());
            if (rates.isEmpty()) return "";
            StringBuilder sb = new StringBuilder();
            for (Integer r : rates) sb.append(sb.length() > 0 ? " " : "").append(r);
            sb.append(" fps at");
            for (Size z : m.getHighSpeedVideoSizes()) sb.append(' ').append(z.getWidth()).append('x').append(z.getHeight());
            return sb.toString();
        } catch (Exception e) {
            return "";
        }
    }

    private void showPreview() {
        WebView wv = getBridge().getWebView();
        if (previewView == null) {
            previewView = new PreviewView(getContext());
            previewView.setScaleType(PreviewView.ScaleType.FIT_CENTER);
            previewView.setImplementationMode(PreviewView.ImplementationMode.PERFORMANCE);
            previewView.setBackgroundColor(Color.BLACK);
            ViewGroup parent = (ViewGroup) wv.getParent();
            parent.addView(previewView, 0, new ViewGroup.LayoutParams(wv.getWidth(), wv.getHeight()));
            // Same place and size as the web view, so the page's markers line up.
            wv.addOnLayoutChangeListener((v, l, t, r, b, ol, ot, or, ob) -> placePreview());
        }
        placePreview();
        previewView.setVisibility(View.VISIBLE);
        wv.setBackgroundColor(Color.TRANSPARENT);
    }

    private void placePreview() {
        if (previewView == null) return;
        WebView wv = getBridge().getWebView();
        ViewGroup.LayoutParams lp = previewView.getLayoutParams();
        if (lp.width != wv.getWidth() || lp.height != wv.getHeight()) {
            lp.width = wv.getWidth();
            lp.height = wv.getHeight();
            previewView.setLayoutParams(lp);
        }
        previewView.setX(wv.getX());
        previewView.setY(wv.getY());
        // Turning the phone: frames keep coming upright, in the new orientation.
        if (hs != null) hs.setDisplayRotation(displayDegrees());
        if (analysis != null && previewView.getDisplay() != null) {
            analysis.setTargetRotation(previewView.getDisplay().getRotation());
        }
        if (clips != null) clips.setRotation(displayRotation());
    }

    private int displayRotation() {
        return previewView != null && previewView.getDisplay() != null ? previewView.getDisplay().getRotation() : Surface.ROTATION_0;
    }

    // ---------- Record + time ----------
    // The video use case is bound only while recording, so timing without it
    // runs exactly as before. Binding it restarts the camera for a moment;
    // the page starts timing (and learns the empty line) after that.

    /** Main thread. Binds preview + analysis (+ video). False if the video could not be bound. */
    private boolean rebind(boolean withVideo) {
        if (provider == null || backSel == null || preview == null || analysis == null || hs != null) return false;
        provider.unbindAll();
        boolean ok = true;
        try {
            if (withVideo) {
                camera = provider.bindToLifecycle(getActivity(), backSel, preview, analysis,
                    clips.makeUseCase(fpsRange, recBitrate, displayRotation()));
            } else {
                camera = provider.bindToLifecycle(getActivity(), backSel, preview, analysis);
            }
        } catch (Exception e) {
            ok = false;
            if (clips != null) clips.fail("camera could not film and time at once: " + e.getMessage());
            provider.unbindAll();
            camera = provider.bindToLifecycle(getActivity(), backSel, preview, analysis);
        }
        applyLock();
        return ok;
    }

    private void recStart(String name, double minutes, int bitrate) {
        if (clips == null) clips = new ClipRecorder(getContext());
        if (!ClipRecorder.supported()) { clips.fail("recording needs Android 10 or newer"); return; }
        if (hs != null) { clips.fail("no recording in slow-motion mode"); return; }
        if (!running || camera == null) { clips.fail("camera is off"); return; }
        if (clips.busy()) return;
        if (bitrate > 0) recBitrate = bitrate;
        if (rebind(true)) clips.start(name, minutes);
    }

    private void recStop() {
        if (clips == null) return;
        clips.stop();
        // Drop the video stream once the last part is written.
        final long until = SystemClock.elapsedRealtime() + 10_000;
        Runnable check = new Runnable() {
            @Override public void run() {
                if (clips.busy() && SystemClock.elapsedRealtime() < until) { getBridge().getWebView().postDelayed(this, 200); return; }
                if (running && hs == null && clips.useCase() != null) rebind(false);
            }
        };
        getBridge().getWebView().postDelayed(check, 200);
    }

    private void stopCamera() {
        getActivity().runOnUiThread(() -> {
            if (clips != null) clips.stop();
            if (provider != null) provider.unbindAll();
            camera = null;
            stopSlowmo();
            running = false;
            work.flush(); // no camera to slow down: finish what is left
            locked = false;
            if (previewView != null) previewView.setVisibility(View.GONE);
            getBridge().getWebView().setBackgroundColor(Color.parseColor("#0a1622"));
            getActivity().getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        });
    }

    // ---------- slow-motion (test) ----------

    /** UI thread. Starts the 120 fps slow-motion camera; false (with a note) if this phone cannot. */
    private boolean startSlowmo() {
        HighSpeedCamera.Choice c;
        CameraManager cm = (CameraManager) getContext().getSystemService(android.content.Context.CAMERA_SERVICE);
        try {
            c = HighSpeedCamera.choose(cm, 120);
        } catch (Exception e) {
            slowmoNote = "slow-motion: " + e;
            return false;
        }
        if (c == null) { slowmoNote = "no 120 fps slow-motion mode on the back camera"; return false; }
        try {
            CameraCharacteristics cc = cm.getCameraCharacteristics(c.id);
            evRange = cc.get(CameraCharacteristics.CONTROL_AE_COMPENSATION_RANGE);
            evStep = cc.get(CameraCharacteristics.CONTROL_AE_COMPENSATION_STEP);
        } catch (Exception ignored) { }
        fpsRange = c.range;
        timestampSource = c.timestampSource;
        manualSensor = false;
        slowmoNote = "slow-motion " + c;

        WebView wv = getBridge().getWebView();
        if (previewView != null) previewView.setVisibility(View.GONE);
        if (hsView == null) {
            hsView = new SurfaceView(getContext());
            ViewGroup parent = (ViewGroup) wv.getParent();
            parent.addView(hsView, 0, new ViewGroup.LayoutParams(wv.getWidth(), wv.getHeight()));
            wv.addOnLayoutChangeListener((v, l, t, r, b, ol, ot, or, ob) -> placeSlowmoView());
            hsView.getHolder().addCallback(new SurfaceHolder.Callback() {
                @Override public void surfaceCreated(@NonNull SurfaceHolder h) { }
                @Override public void surfaceChanged(@NonNull SurfaceHolder h, int f, int w, int ht) { if (hs != null) hs.setPreview(h.getSurface(), w, ht); }
                @Override public void surfaceDestroyed(@NonNull SurfaceHolder h) { if (hs != null) hs.setPreview(null, 0, 0); }
            });
        }
        placeSlowmoView();
        hsView.setVisibility(View.VISIBLE);
        wv.setBackgroundColor(Color.TRANSPARENT);

        synchronized (lock) {
            frameCount = 0; dropped = 0; queueOverflow = 0; lastTsNs = 0;
            queueTimes.clear(); queueData.clear();
            fpsWindowStart = 0; fpsWindowFrames = 0; fpsNow = 0;
        }
        work.reset();
        hs = new HighSpeedCamera(getContext(), c, slowmoSink);
        hs.setDisplayRotation(displayDegrees());
        SurfaceHolder holder = hsView.getHolder();
        if (holder.getSurface() != null && holder.getSurface().isValid()) {
            hs.setPreview(holder.getSurface(), hsView.getWidth(), hsView.getHeight());
        }
        locked = false;
        hs.start();
        applyLock();
        running = true;
        getActivity().getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        return true;
    }

    /** UI thread. */
    private void stopSlowmo() {
        if (hs != null) { hs.stop(); hs = null; }
        if (hsView != null) hsView.setVisibility(View.GONE);
    }

    private void placeSlowmoView() {
        if (hsView == null) return;
        WebView wv = getBridge().getWebView();
        ViewGroup.LayoutParams lp = hsView.getLayoutParams();
        if (lp.width != wv.getWidth() || lp.height != wv.getHeight()) {
            lp.width = wv.getWidth();
            lp.height = wv.getHeight();
            hsView.setLayoutParams(lp);
        }
        hsView.setX(wv.getX());
        hsView.setY(wv.getY());
        if (hs != null) hs.setDisplayRotation(displayDegrees());
    }

    @SuppressWarnings("deprecation")
    private int displayDegrees() {
        int r = getActivity().getWindowManager().getDefaultDisplay().getRotation();
        switch (r) {
            case Surface.ROTATION_90: return 90;
            case Surface.ROTATION_180: return 180;
            case Surface.ROTATION_270: return 270;
            default: return 0;
        }
    }

    private final HighSpeedCamera.Sink slowmoSink = new HighSpeedCamera.Sink() {
        @Override public float[] points() { synchronized (lock) { return points; } }
        @Override public int pointsVersion() { synchronized (lock) { return pointsVersion; } }
        @Override public void rider(long tsNs, int dispW, int dispH, int rot, HighSpeedCamera.Source src) {
            synchronized (lock) { width = dispW; height = dispH; rotation = rot; }
            if (ridersOn) riderFrame(src, tsNs);
        }
        @Override public void frame(long tsNs, byte[] luma) { deliver(tsNs, luma); }
        @Override public float[] bandPoints() { synchronized (lock) { return band == null ? new float[0] : bandPts; } }
        @Override public void band(long tsNs, ByteBuffer rgba, int offset, int count) { bandRgba(tsNs, rgba, offset, count); }
        @Override public void result(Long e, Integer iso, Float fd, Integer ae) {
            if (e != null) lastExposureNs = e;
            if (iso != null) lastIso = iso;
            if (fd != null) lastFocus = fd;
            lastAeState = ae;
        }
        @Override public void failed(String e) { error = e; }
        @Override public void started() { error = null; }
    };

    @Override
    protected void handleOnPause() {
        super.handleOnPause();
        if (hs != null) hs.pause();
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        if (hs != null) hs.resume();
    }

    // ---------- exposure + focus ----------

    private void applyLock() {
        if (hs != null) { hs.setControls(locked, compensationSteps(nudgeThirds)); return; }
        if (camera == null) return;
        Camera2CameraControl cc = Camera2CameraControl.from(camera.getCameraControl());
        CaptureRequestOptions.Builder b = new CaptureRequestOptions.Builder();
        if (!locked) {
            // Automatic, with the nudge as exposure compensation.
            int steps = compensationSteps(nudgeThirds);
            if (steps != 0) b.setCaptureRequestOption(CaptureRequest.CONTROL_AE_EXPOSURE_COMPENSATION, steps);
            cc.setCaptureRequestOptions(b.build());
            return;
        }
        b.setCaptureRequestOption(CaptureRequest.CONTROL_AWB_LOCK, true);
        if (manualSensor) {
            double factor = Math.pow(2, (nudgeThirds - nudgeAtLock) / 3.0);
            long frameNs = 1_000_000_000L / Math.max(1, fpsRange != null ? fpsRange.getUpper() : fpsWanted);
            long exp = lockedExposureNs;
            double iso = lockedIso * factor;
            if (shutterNs > 0 && lockedExposureNs > 0) {
                // Shorter shutter for sharp photo-finish pictures: ISO makes up the light.
                iso = iso * lockedExposureNs / (double) shutterNs;
                exp = shutterNs;
            }
            if (isoRange != null) {
                double clamped = Math.max(isoRange.getLower(), Math.min(isoRange.getUpper(), iso));
                // What ISO cannot do, exposure time does (never longer than a frame).
                exp = Math.round(exp * iso / clamped);
                iso = clamped;
            }
            long maxExp = frameNs;
            if (exposureRange != null) maxExp = Math.min(maxExp, exposureRange.getUpper());
            long minExp = exposureRange != null ? exposureRange.getLower() : 1000;
            exp = Math.max(minExp, Math.min(maxExp, exp));
            appliedExposureNs = exp;
            appliedIso = (int) Math.round(iso);
            b.setCaptureRequestOption(CaptureRequest.CONTROL_AE_MODE, CameraMetadata.CONTROL_AE_MODE_OFF);
            b.setCaptureRequestOption(CaptureRequest.SENSOR_EXPOSURE_TIME, exp);
            b.setCaptureRequestOption(CaptureRequest.SENSOR_SENSITIVITY, (int) Math.round(iso));
            b.setCaptureRequestOption(CaptureRequest.SENSOR_FRAME_DURATION, frameNs);
            if (lockedFocus != null) {
                b.setCaptureRequestOption(CaptureRequest.CONTROL_AF_MODE, CameraMetadata.CONTROL_AF_MODE_OFF);
                b.setCaptureRequestOption(CaptureRequest.LENS_FOCUS_DISTANCE, lockedFocus);
            }
        } else {
            b.setCaptureRequestOption(CaptureRequest.CONTROL_AE_LOCK, true);
            int steps = compensationSteps(nudgeThirds);
            if (steps != 0) b.setCaptureRequestOption(CaptureRequest.CONTROL_AE_EXPOSURE_COMPENSATION, steps);
        }
        cc.setCaptureRequestOptions(b.build());
    }

    private int compensationSteps(int thirds) {
        if (evRange == null || evStep == null || evStep.floatValue() <= 0) return 0;
        int steps = Math.round((thirds / 3f) / evStep.floatValue());
        return Math.max(evRange.getLower(), Math.min(evRange.getUpper(), steps));
    }

    // ---------- frames ----------

    private void analyze(ImageProxy image) {
        try {
            long ts = image.getImageInfo().getTimestamp();
            int rot = image.getImageInfo().getRotationDegrees();
            int iw = image.getWidth(), ih = image.getHeight();
            ImageProxy.PlaneProxy y = image.getPlanes()[0];
            ByteBuffer buf = y.getBuffer();
            int stride = y.getRowStride(), px = y.getPixelStride();
            byte[] out;
            synchronized (lock) {
                rotation = rot;
                if (rot == 90 || rot == 270) { width = ih; height = iw; } else { width = iw; height = ih; }
                if (indexFor != pointsVersion || indexW != iw || indexH != ih || indexRot != rot || indexStride != stride) {
                    buildIndex(iw, ih, rot, stride, px);
                }
                out = new byte[index.length];
            }
            int lim = buf.limit();
            for (int i = 0; i < out.length; i++) {
                int p = index[i];
                out[i] = p < lim ? buf.get(p) : 0;
            }
            FinishBand fb = band;
            if (fb != null) bandFrame(image, rot, ts, fb);
            if (ridersOn) riderFrame(new CpuSource(image, rot), ts);
            if (snapWanted) {
                // Setup photo for a recording: this frame (a plain copy), upright and
                // half size, made into a JPEG by the worker.
                snapWanted = false;
                YuvFrame f = new YuvFrame();
                new CpuSource(image, rot).copyTo(f, ts / 1e6);
                work.add(new QuietWork.Job(() -> {
                    int[] size = new int[2];
                    byte[] rgb = f.rgbHalf(size, null);
                    snapJpeg = jpeg(rgb, size[0], size[1]);
                }, null, true, false, 0));
            }
            deliver(ts, out);
        } catch (Exception e) {
            error = "frame: " + e;
        } finally {
            image.close();
        }
    }

    /** This frame's photo-finish band (YUV -> RGB, full-range BT.601) into the ring. */
    private void bandFrame(ImageProxy image, int rot, long ts, FinishBand fb) {
        ImageProxy.PlaneProxy[] pl = image.getPlanes();
        int iw = image.getWidth(), ih = image.getHeight();
        int ys = pl[0].getRowStride(), us = pl[1].getRowStride(), vs = pl[2].getRowStride();
        int n = fb.rows * fb.cols;
        synchronized (lock) {
            if (bandPts.length / 2 != n) return;
            if (bandFor != bandVersion || bandIW != iw || bandIH != ih || bandRot != rot || bandYS != ys || bandUS != us || bandVS != vs) {
                int yp = pl[0].getPixelStride(), up = pl[1].getPixelStride(), vp = pl[2].getPixelStride();
                bandY = new int[n]; bandU = new int[n]; bandV = new int[n];
                for (int i = 0; i < n; i++) {
                    int[] q = sensorPixel(bandPts[i * 2], bandPts[i * 2 + 1], iw, ih, rot);
                    bandY[i] = q[1] * ys + q[0] * yp;
                    bandU[i] = (q[1] / 2) * us + (q[0] / 2) * up;
                    bandV[i] = (q[1] / 2) * vs + (q[0] / 2) * vp;
                }
                bandFor = bandVersion; bandIW = iw; bandIH = ih; bandRot = rot; bandYS = ys; bandUS = us; bandVS = vs;
            }
        }
        ByteBuffer yb = pl[0].getBuffer(), ub = pl[1].getBuffer(), vb = pl[2].getBuffer();
        int yl = yb.limit(), ul = ub.limit(), vl = vb.limit();
        byte[] out = fb.slot();
        int[] iy = bandY, iu = bandU, iv = bandV;
        for (int i = 0; i < n; i++) {
            int y = iy[i] < yl ? yb.get(iy[i]) & 255 : 0;
            int u = (iu[i] < ul ? ub.get(iu[i]) & 255 : 128) - 128;
            int v = (iv[i] < vl ? vb.get(iv[i]) & 255 : 128) - 128;
            int r = y + ((359 * v) >> 8), g = y - ((88 * u + 183 * v) >> 8), b = y + ((454 * u) >> 8);
            out[i * 3] = (byte) (r < 0 ? 0 : r > 255 ? 255 : r);
            out[i * 3 + 1] = (byte) (g < 0 ? 0 : g > 255 ? 255 : g);
            out[i * 3 + 2] = (byte) (b < 0 ? 0 : b > 255 ? 255 : b);
        }
        fb.commit(ts / 1e6);
    }

    /**
     * Asks for a stitched picture; bandTake(id) gets it. Its frames are held now
     * (FinishBand.pin), the stitching waits for the spare time after the lap
     * (QuietWork), so it never runs while the team behind crosses.
     */
    private int bandBuild(double from, double to) {
        FinishBand fb = band;
        int id;
        synchronized (bandDone) { id = bandNextId++; }
        if (fb == null) { synchronized (bandDone) { bandDone.put(id, "{\"ok\":false,\"why\":\"no band\"}"); } return id; }
        FinishBand.Pin pin = fb.pin(from, to);
        work.add(new QuietWork.Job(() -> stitchPicture(fb, pin, id), () -> fb.unpin(pin), true, false, PHOTO_MAX_WAIT_MS));
        return id;
    }

    /** Worker: the stitched picture as JSON for bandTake. */
    private void stitchPicture(FinishBand fb, FinishBand.Pin pin, int id) {
        String res;
        try {
            String[] why = new String[1];
            FinishBand.Picture p = fb.stitch(pin, why);
            fb.unpin(pin); // before the JPEG: the frames are no longer needed
            if (p == null) {
                res = new JSONObject().put("ok", false).put("why", why[0]).toString();
            } else {
                JSONArray fr = new JSONArray();
                for (double t : p.frames) fr.put(Math.round(t * 100) / 100.0);
                res = new JSONObject().put("ok", true).put("width", p.width).put("height", p.height)
                    .put("t0", p.t0).put("stepMs", p.stepMs).put("speed", p.speed).put("gain", p.gain)
                    .put("frames", fr).put("jpeg", Base64.encodeToString(jpeg(p.rgb, p.width, p.height), Base64.NO_WRAP)).toString();
            }
        } catch (Throwable e) {
            res = "{\"ok\":false,\"why\":\"" + e.getClass().getSimpleName() + "\"}";
        } finally {
            fb.unpin(pin);
        }
        synchronized (bandDone) {
            bandDone.put(id, res);
            while (bandDone.size() > 8) bandDone.remove(bandDone.keySet().iterator().next());
        }
    }

    /** Slow-motion frames (GPU, RGBA) into the band ring. */
    private void bandRgba(long ts, ByteBuffer rgba, int offset, int count) {
        FinishBand fb = band;
        if (fb == null || count != fb.rows * fb.cols) return;
        byte[] out = fb.slot();
        for (int i = 0; i < count; i++) {
            int p = (offset + i) * 4;
            out[i * 3] = rgba.get(p); out[i * 3 + 1] = rgba.get(p + 1); out[i * 3 + 2] = rgba.get(p + 2);
        }
        fb.commit(ts / 1e6);
    }

    /**
     * Rider identification's view of a CPU (YUV) frame. copyTo() is the cheap
     * part the frame thread does while riders cross; rgbHalf() is the slow one
     * (kept for the setup photo and for completeness).
     */
    private static final class CpuSource implements HighSpeedCamera.Source {
        private final ImageProxy image;
        private final int rot;
        CpuSource(ImageProxy image, int rot) { this.image = image; this.rot = rot; }

        @Override public float[] luma(float[] uv) {
            ImageProxy.PlaneProxy yp = image.getPlanes()[0];
            ByteBuffer yb = yp.getBuffer();
            int iw = image.getWidth(), ih = image.getHeight();
            float[] out = new float[uv.length / 2];
            for (int i = 0; i < out.length; i++) {
                int[] s = sensorPixel(uv[i * 2], uv[i * 2 + 1], iw, ih, rot);
                int p = s[1] * yp.getRowStride() + s[0] * yp.getPixelStride();
                out[i] = p < yb.limit() ? (yb.get(p) & 255) : 0;
            }
            return out;
        }

        @Override public byte[] rgbHalf(int[] size) {
            YuvFrame f = new YuvFrame();
            copyTo(f, 0);
            return f.rgbHalf(size, null);
        }

        /** Memory a copy of this frame takes. */
        long bytes() {
            ImageProxy.PlaneProxy[] pl = image.getPlanes();
            return (long) pl[0].getBuffer().limit() + pl[1].getBuffer().limit() + pl[2].getBuffer().limit();
        }

        /** The planes as they are into f (a memory copy, well under a millisecond). */
        void copyTo(YuvFrame f, double t) {
            ImageProxy.PlaneProxy[] pl = image.getPlanes();
            f.copy(pl[0].getBuffer(), pl[0].getRowStride(), pl[0].getPixelStride(),
                pl[1].getBuffer(), pl[1].getRowStride(), pl[1].getPixelStride(),
                pl[2].getBuffer(), pl[2].getRowStride(), pl[2].getPixelStride(),
                image.getWidth(), image.getHeight(), rot, t);
        }
    }

    /** A frame's samples into the page's queue, with the rate and gap counts. */
    private void deliver(long ts, byte[] out) {
        work.frame(ts / 1e6);
        synchronized (lock) {
            if (lastTsNs != 0 && fpsRange != null) {
                double frameNs = 1e9 / fpsRange.getUpper();
                // A gap over 1 s is a pause (app in the background), not lost frames.
                if (ts - lastTsNs < 1_000_000_000L) {
                    long missing = Math.round((ts - lastTsNs) / frameNs) - 1;
                    if (missing > 0) dropped += missing;
                }
            }
            lastTsNs = ts;
            frameCount++;
            long now = SystemClock.elapsedRealtime();
            if (fpsWindowStart == 0) fpsWindowStart = now;
            fpsWindowFrames++;
            if (now - fpsWindowStart >= 1000) {
                fpsNow = (int) Math.round(fpsWindowFrames * 1000.0 / (now - fpsWindowStart));
                fpsWindowStart = now; fpsWindowFrames = 0;
            }
            if (out.length != queueN) { queueTimes.clear(); queueData.clear(); queueN = out.length; }
            queueTimes.add(new double[] { ts / 1e6 });
            queueData.add(out);
            while (queueData.size() > MAX_QUEUE) { queueTimes.poll(); queueData.poll(); queueOverflow++; }
        }
    }

    /** Buffer offsets of the sample points for this image size and rotation. */
    private void buildIndex(int iw, int ih, int rot, int stride, int px) {
        int n = points.length / 2;
        int[] idx = new int[n];
        for (int i = 0; i < n; i++) {
            float u = points[i * 2], v = points[i * 2 + 1];
            float sx, sy; // normalised sensor-image coordinates
            switch (rot) {
                case 90: sx = v; sy = 1 - u; break;
                case 180: sx = 1 - u; sy = 1 - v; break;
                case 270: sx = 1 - v; sy = u; break;
                default: sx = u; sy = v;
            }
            int x = Math.max(0, Math.min(iw - 1, (int) (sx * iw)));
            int yy = Math.max(0, Math.min(ih - 1, (int) (sy * ih)));
            idx[i] = yy * stride + x * px;
        }
        index = idx;
        indexFor = pointsVersion; indexW = iw; indexH = ih; indexRot = rot; indexStride = stride;
    }

    private double epochOffsetMs() {
        if (timestampSource == CameraMetadata.SENSOR_INFO_TIMESTAMP_SOURCE_REALTIME) {
            return System.currentTimeMillis() - SystemClock.elapsedRealtimeNanos() / 1e6;
        }
        return System.currentTimeMillis() - System.nanoTime() / 1e6;
    }

    @Override
    protected void handleOnDestroy() {
        analysisExecutor.shutdown();
        riderExecutor.shutdown();
        work.close();
    }

    // ---------- rider identification ----------
    // While timing, a gate of 48 points along the finish line looks at every
    // riderEvery-th frame. Frames with something on the line are kept as plain
    // copies of the camera's planes (YuvFrame: a memory copy, so the frame thread
    // keeps up while a team crosses). The last second of them is kept; when the
    // page reports a lap (ridersLap), those from just before it and everything
    // for the next 8 s become jobs for RiderEngine, which turns each into a small
    // RGB picture (half size, display orientation) and describes the riders near
    // the line. The jobs wait for the spare time after the lap (QuietWork: the
    // team, and the team behind, have passed), and stop before detection starts
    // again. The page pulls the descriptions (ridersPull) and decides who is who
    // (js/riders.js).

    private static final int RIDER_GATE_POINTS = 48;
    private static final int RIDER_GATE_DIFF = 30;      // luma change that counts
    private static final float RIDER_GATE_SHARE = 0.04f;
    private static final double RIDER_BEFORE_MS = 500, RIDER_AFTER_MS = 8000, RIDER_RECENT_MS = 1000;
    /** Memory for kept frames (about 50 at 720p); when it is used up, the newest are skipped. */
    private static final long RIDER_RAW_BUDGET = 96L << 20;

    private static final class RiderFrame {
        final YuvFrame raw;   // the camera's planes (CPU frames), made RGB by the worker
        final byte[] rgb;     // or RGB already (slow-motion frames come so from the GPU)
        final int w, h;
        final double t;
        RiderFrame(YuvFrame raw, double t) { this.raw = raw; this.rgb = null; this.w = 0; this.h = 0; this.t = t; }
        RiderFrame(byte[] rgb, int w, int h, double t) { this.raw = null; this.rgb = rgb; this.w = w; this.h = h; this.t = t; }
    }

    private final ExecutorService riderExecutor = Executors.newSingleThreadExecutor(); // loads the models
    private final Object riderLock = new Object();
    private volatile boolean ridersOn = false;
    private volatile RiderEngine riderEngine = null;
    private volatile String riderError = null;
    private float[] riderLine = { 0.5f, 0.15f, 0.5f, 0.8f };
    private int riderEvery = 2;
    private long riderFrameNo = 0;
    private float[] gateBg = null;
    private boolean riderBgWanted = false;
    private double busySince = -1;
    private long quietFrames = 0;
    private final ArrayDeque<RiderFrame> riderRecent = new ArrayDeque<>();
    private double riderKeepUntil = -1;
    private final ArrayList<String> riderResults = new ArrayList<>();
    private long riderBusyFrames = 0, riderDone = 0, riderDropped = 0, riderMs = 0, riderRgbMs = 0;
    private int riderQueued = 0;                  // frames waiting to be described (or being described)
    // Kept frame copies: free ones are reused; their memory is let go after Stop.
    private final ArrayDeque<YuvFrame> rawFree = new ArrayDeque<>();
    private long rawBytes = 0;
    private int rawMade = 0;
    private byte[] workRgb = null;                // worker: the picture being described

    /** Frame thread (analysis or slow-motion): every riderEvery-th frame while rider identification is on. */
    private void riderFrame(HighSpeedCamera.Source src, long tsNs) {
        if (++riderFrameNo % riderEvery != 0) return;
        try {
            double t = tsNs / 1e6;
            float[] l;
            synchronized (riderLock) { l = riderLine; }
            float[] uv = new float[RIDER_GATE_POINTS * 2];
            for (int i = 0; i < RIDER_GATE_POINTS; i++) {
                float f = (i + 0.5f) / RIDER_GATE_POINTS;
                uv[i * 2] = l[0] + (l[2] - l[0]) * f;
                uv[i * 2 + 1] = l[1] + (l[3] - l[1]) * f;
            }
            float[] luma = src.luma(uv);
            boolean wantBg;
            synchronized (riderLock) { wantBg = riderBgWanted || gateBg == null; }
            if (wantBg) {
                // The empty track (Start timing): background for the gate and the colour mask.
                RiderFrame f = keep(src, t, false);
                synchronized (riderLock) {
                    gateBg = luma; riderBgWanted = false; busySince = -1;
                    if (f != null) work.add(backgroundJob(f, true));
                }
                return;
            }
            int hit = 0;
            for (int i = 0; i < RIDER_GATE_POINTS; i++) if (Math.abs(luma[i] - gateBg[i]) > RIDER_GATE_DIFF) hit++;
            boolean busy = hit >= RIDER_GATE_SHARE * RIDER_GATE_POINTS;
            work.line(busy, t);
            if (!busy) {
                for (int i = 0; i < RIDER_GATE_POINTS; i++) gateBg[i] += 0.05f * (luma[i] - gateBg[i]);
                busySince = -1;
                // Now and then the empty track refreshes the colour background (light drifts).
                if (++quietFrames % 120 == 0) {
                    RiderFrame f = keep(src, t, false);
                    if (f != null) synchronized (riderLock) { work.add(backgroundJob(f, false)); }
                }
                return;
            }
            if (busySince < 0) busySince = t;
            else if (t - busySince > 4000) { // "covered" for 4 s: the picture changed; relearn
                synchronized (riderLock) { riderBgWanted = true; }
                return;
            }
            riderBusyFrames++;
            RiderFrame f = keep(src, t, true);
            if (f == null) return;
            synchronized (riderLock) {
                if (t <= riderKeepUntil) queueRiderWork(f);
                else {
                    riderRecent.add(f);
                    while (!riderRecent.isEmpty() && riderRecent.peekFirst().t < t - RIDER_RECENT_MS) rawGive(riderRecent.pollFirst());
                }
            }
        } catch (Exception e) {
            riderError = "frame: " + e;
        }
    }

    /**
     * Frame thread: this frame kept for later, a plain copy of its planes (CPU
     * frames) or its RGB (slow-motion frames), or null when the memory for kept
     * frames is used up. busy: a frame with riders, which may take the place of
     * the oldest one not tied to a lap.
     */
    private RiderFrame keep(HighSpeedCamera.Source src, double t, boolean busy) {
        if (!(src instanceof CpuSource)) {
            int[] size = new int[2];
            byte[] rgb = src.rgbHalf(size);
            return new RiderFrame(rgb, size[0], size[1], t);
        }
        CpuSource c = (CpuSource) src;
        YuvFrame y;
        synchronized (riderLock) {
            y = rawTake(c.bytes());
            if (y == null && busy && t > riderKeepUntil && !riderRecent.isEmpty() && riderRecent.peekFirst().raw != null) {
                y = riderRecent.pollFirst().raw;
            }
            if (y == null) { riderDropped++; return null; }
        }
        c.copyTo(y, t);
        return new RiderFrame(y, t);
    }

    /** Under riderLock. A frame copy to fill: a free one, a new one while memory allows, else null. */
    private YuvFrame rawTake(long bytes) {
        YuvFrame f = rawFree.pollFirst();
        if (f != null) return f;
        if (rawBytes + bytes > RIDER_RAW_BUDGET) return null;
        rawBytes += bytes;
        rawMade++;
        return new YuvFrame();
    }

    /** Under riderLock. A kept frame is done with: its copy is reused while timing, let go after. */
    private void rawGive(RiderFrame f) {
        if (f == null || f.raw == null) return;
        if (ridersOn) { rawFree.add(f.raw); return; }
        rawBytes = Math.max(0, rawBytes - f.raw.bytes());
        rawMade = Math.max(0, rawMade - 1);
    }

    /** Display-normalised point to a sensor pixel (as in buildIndex). */
    private static int[] sensorPixel(float u, float v, int iw, int ih, int rot) {
        float sx, sy;
        switch (rot) {
            case 90: sx = v; sy = 1 - u; break;
            case 180: sx = 1 - u; sy = 1 - v; break;
            case 270: sx = 1 - v; sy = u; break;
            default: sx = u; sy = v;
        }
        return new int[] { Math.max(0, Math.min(iw - 1, (int) (sx * iw))), Math.max(0, Math.min(ih - 1, (int) (sy * ih))) };
    }

    /** Under riderLock: frame f will be described (in the spare time after the lap). */
    private void queueRiderWork(RiderFrame f) {
        riderQueued++;
        work.add(new QuietWork.Job(() -> describe(f), () -> { synchronized (riderLock) { riderQueued--; rawGive(f); } },
            false, false, Double.POSITIVE_INFINITY));
    }

    /** Under riderLock: an empty-track frame for the colour background (set: at Start; else learnt in a little). */
    private QuietWork.Job backgroundJob(RiderFrame f, boolean set) {
        // A newer learning frame right behind replaces an unrun one: the latest empty track is what counts.
        return new QuietWork.Job(() -> background(f, set), () -> { synchronized (riderLock) { rawGive(f); } },
            false, !set, Double.POSITIVE_INFINITY);
    }

    /** Worker: f as the half-size RGB picture (size gets [w, h]); valid until the next call. */
    private byte[] rgbOf(RiderFrame f, int[] size) {
        if (f.raw == null) { size[0] = f.w; size[1] = f.h; return f.rgb; }
        long t0 = SystemClock.elapsedRealtime();
        workRgb = f.raw.rgbHalf(size, workRgb);
        synchronized (riderLock) { riderRgbMs += SystemClock.elapsedRealtime() - t0; }
        return workRgb;
    }

    /** Worker: describes one kept frame. */
    private void describe(RiderFrame f) {
        try {
            RiderEngine e = riderEngine;
            if (e == null) return;
            int[] size = new int[2];
            byte[] rgb = rgbOf(f, size);
            long t0 = SystemClock.elapsedRealtime();
            String r = e.process(rgb, size[0], size[1], f.t);
            synchronized (riderLock) {
                if (r != null) riderResults.add(r);
                riderDone++;
                riderMs += SystemClock.elapsedRealtime() - t0;
                while (riderResults.size() > 400) riderResults.remove(0);
            }
        } catch (Throwable err) {
            riderError = "process: " + err;
        } finally {
            synchronized (riderLock) { riderQueued--; rawGive(f); }
        }
    }

    /** Worker: an empty-track frame into the colour background. */
    private void background(RiderFrame f, boolean set) {
        try {
            RiderEngine e = riderEngine;
            if (e == null) return;
            int[] size = new int[2];
            byte[] rgb = rgbOf(f, size);
            if (set) e.setBackground(rgb, size[0], size[1]);
            else e.learnBackground(rgb, size[0], size[1], 0.2f);
        } catch (Throwable err) {
            riderError = "background: " + err;
        } finally {
            synchronized (riderLock) { rawGive(f); }
        }
    }

    // Rider models (YOLOX-Tiny + OSNet, ~21 MB) are not in the APK: the page asks for them once
    // (modelsDownload) and they live in filesDir/riders, so app updates keep them. The manifest
    // is a release asset; its sha256 per file decides what to fetch.
    // The site first (the app already loads it, so it is reachable where github.com may not be:
    // Yuriy's wifi timed out on github.com), then the release itself.
    static final String[] MODELS_BASES = {
        "https://yuramonastyrskyy.github.io/TrackTime/rider-models/",
        "https://github.com/yuramonastyrskyy/TrackTime/releases/download/rider-models/",
    };
    static final String[] MODEL_FILES = { "yolox_tiny.onnx", "osnet_x0_25.onnx" };
    private volatile String modelsState = "idle"; // idle | downloading | error
    private volatile String modelsError = null;
    private volatile long modelsDone = 0, modelsTotal = 0;

    private File modelDir() { return new File(getContext().getFilesDir(), "riders"); }

    private boolean modelsPresent() {
        for (String n : MODEL_FILES) if (!new File(modelDir(), n).isFile()) return false;
        return true;
    }

    private void loadRiderEngine() {
        if (riderEngine != null) return;
        try {
            if (!modelsPresent()) { riderError = "models: not downloaded"; return; }
            byte[] det = readFile(new File(modelDir(), MODEL_FILES[0])), reid = readFile(new File(modelDir(), MODEL_FILES[1]));
            riderEngine = new RiderEngine(det, reid, 2, TrackCameraPlugin::jpeg);
            riderError = null;
            synchronized (riderLock) { riderBgWanted = true; } // the next frame becomes its background
        } catch (Throwable e) {
            riderError = "load: " + e;
        }
    }

    private static byte[] readFile(File f) throws Exception {
        try (InputStream in = new FileInputStream(f)) {
            ByteArrayOutputStream o = new ByteArrayOutputStream((int) Math.max(1024, f.length()));
            byte[] buf = new byte[1 << 16];
            int n;
            while ((n = in.read(buf)) > 0) o.write(buf, 0, n);
            return o.toByteArray();
        }
    }

    private static String sha256(File f) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        try (InputStream in = new FileInputStream(f)) {
            byte[] buf = new byte[1 << 16];
            int n;
            while ((n = in.read(buf)) > 0) md.update(buf, 0, n);
        }
        StringBuilder sb = new StringBuilder();
        for (byte b : md.digest()) sb.append(String.format(Locale.ROOT, "%02x", b));
        return sb.toString();
    }

    private static HttpURLConnection open(String url) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(15000);
        c.setReadTimeout(30000);
        c.setInstanceFollowRedirects(true);
        return c;
    }

    /** Fetches manifest.json and every model whose sha256 differs from the file on the phone. */
    private void downloadModels() {
        try {
            JSONObject man = null;
            String base = null;
            Exception first = null;
            for (String b : MODELS_BASES) {
                try {
                    HttpURLConnection c = open(b + "manifest.json");
                    try (InputStream in = c.getInputStream()) {
                        ByteArrayOutputStream o = new ByteArrayOutputStream();
                        byte[] buf = new byte[8192];
                        int n;
                        while ((n = in.read(buf)) > 0) o.write(buf, 0, n);
                        man = new JSONObject(o.toString("UTF-8"));
                        base = b;
                        break;
                    } finally { c.disconnect(); }
                } catch (Exception e) {
                    if (first == null) first = e;
                }
            }
            if (man == null) throw first != null ? first : new Exception("no manifest");
            JSONArray files = man.getJSONArray("files");
            File dir = modelDir();
            if (!dir.isDirectory() && !dir.mkdirs()) throw new Exception("no storage");
            long total = 0;
            for (int i = 0; i < files.length(); i++) total += files.getJSONObject(i).getLong("size");
            modelsTotal = total; modelsDone = 0;
            for (int i = 0; i < files.length(); i++) {
                JSONObject fo = files.getJSONObject(i);
                String name = fo.getString("name"), sha = fo.getString("sha256");
                if (name.contains("/") || name.contains("..")) throw new Exception("bad name");
                File dst = new File(dir, name);
                if (dst.isFile() && sha.equalsIgnoreCase(sha256(dst))) { modelsDone += fo.getLong("size"); continue; }
                File tmp = new File(dir, name + ".part");
                HttpURLConnection d = open(base + name);
                try (InputStream in = d.getInputStream(); OutputStream out = new FileOutputStream(tmp)) {
                    byte[] buf = new byte[1 << 16];
                    int n;
                    while ((n = in.read(buf)) > 0) { out.write(buf, 0, n); modelsDone += n; }
                } finally { d.disconnect(); }
                if (!sha.equalsIgnoreCase(sha256(tmp))) { tmp.delete(); throw new Exception("checksum mismatch: " + name); }
                if (!tmp.renameTo(dst)) { dst.delete(); if (!tmp.renameTo(dst)) throw new Exception("cannot save " + name); }
            }
            riderEngine = null; // the next start loads the new files
            riderError = null;
            modelsError = null;
            modelsState = "idle";
        } catch (Throwable e) {
            modelsError = e.getClass().getSimpleName() + (e.getMessage() == null ? "" : ": " + e.getMessage());
            modelsState = "error";
        }
    }

    private static byte[] jpeg(byte[] rgb, int w, int h) {
        int[] px = new int[w * h];
        for (int i = 0; i < px.length; i++) px[i] = 0xff000000 | (rgb[i * 3] & 255) << 16 | (rgb[i * 3 + 1] & 255) << 8 | (rgb[i * 3 + 2] & 255);
        Bitmap bm = Bitmap.createBitmap(px, w, h, Bitmap.Config.ARGB_8888);
        ByteArrayOutputStream o = new ByteArrayOutputStream(8192);
        bm.compress(Bitmap.CompressFormat.JPEG, 80, o);
        bm.recycle();
        return o.toByteArray();
    }

    /** What the page calls, as window.TrackTimeNative. Runs on a binder thread. */
    public class Api {
        @JavascriptInterface
        public int version() { return VERSION; }

        @JavascriptInterface
        public String info() {
            try {
                JSONObject o = new JSONObject();
                synchronized (lock) {
                    o.put("version", VERSION);
                    o.put("permission", hasCamera() ? "granted" : permission);
                    o.put("running", running);
                    o.put("error", error == null ? JSONObject.NULL : error);
                    o.put("width", width);
                    o.put("height", height);
                    o.put("rotation", rotation);
                    o.put("fps", fpsNow);
                    o.put("fpsTarget", fpsRange == null ? JSONObject.NULL : fpsRange.getUpper());
                    o.put("fpsMin", fpsRange == null ? JSONObject.NULL : fpsRange.getLower());
                    o.put("fpsRanges", fpsRanges);
                    o.put("highSpeed", highSpeed);
                    o.put("mode", hs != null ? "slowmo" : "normal");
                    o.put("slowmoNote", slowmoNote);
                    if (hs != null) {
                        o.put("camFps", hs.camFps);
                        o.put("doneFps", hs.doneFps);
                        o.put("workMs", Math.round(hs.workMs * 10) / 10.0);
                        o.put("maxMs", Math.round(hs.maxMs * 10) / 10.0);
                        o.put("frameQueue", hs.usesQueue());
                        o.put("inputNote", hs.inputNote);
                    }
                    o.put("frames", frameCount);
                    o.put("dropped", dropped);
                    o.put("overflow", queueOverflow);
                    o.put("manualSensor", manualSensor);
                    o.put("locked", locked);
                    o.put("nudge", nudgeThirds);
                    boolean applied = locked && manualSensor && appliedExposureNs > 0;
                    o.put("exposureNs", applied ? appliedExposureNs : locked ? lockedExposureNs : (lastExposureNs == null ? 0 : lastExposureNs));
                    o.put("iso", applied ? appliedIso : locked ? lockedIso : (lastIso == null ? 0 : lastIso));
                    o.put("shutterNs", shutterNs);
                    o.put("isoMax", isoRange == null ? JSONObject.NULL : isoRange.getUpper());
                    o.put("band", band == null ? 0 : band.rows * band.cols);
                    o.put("aeState", lastAeState == null ? JSONObject.NULL : lastAeState);
                    o.put("epochOffsetMs", epochOffsetMs());
                    o.put("points", points.length / 2);
                }
                // The heavy work (outside the frame lock): when it may run, what waits.
                o.put("work", work.mode());
                o.put("workQueued", work.queuedPhotos() + work.queuedRiders());
                o.put("workRunning", work.runningPhoto() || work.runningRider());
                return o.toString();
            } catch (Exception e) {
                return "{\"version\":" + VERSION + ",\"error\":\"" + e.getClass().getSimpleName() + "\"}";
            }
        }

        @JavascriptInterface
        public void requestPermission() {
            if (hasCamera()) { permission = "granted"; return; }
            permission = "asking";
            getActivity().runOnUiThread(() -> ActivityCompat.requestPermissions(getActivity(),
                new String[] { Manifest.permission.CAMERA }, PERM_CODE));
        }

        @JavascriptInterface
        public void openSettings() {
            Intent i = new Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.fromParts("package", getContext().getPackageName(), null));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
        }

        /** options: {"fps":60,"slowmo":false}; a rate the camera has no range for (e.g. 999) takes its fastest range; slowmo asks for 120 fps slow-motion. */
        @JavascriptInterface
        public void start(String options) {
            try {
                JSONObject o = new JSONObject(options == null || options.isEmpty() ? "{}" : options);
                fpsWanted = o.optInt("fps", 60);
                slowmoWanted = o.optBoolean("slowmo", false);
            } catch (Exception ignored) { fpsWanted = 60; slowmoWanted = false; }
            startCamera();
        }

        @JavascriptInterface
        public void stop() { stopCamera(); }

        /** Comma-separated u,v pairs (0..1, display orientation). Returns the point count. */
        @JavascriptInterface
        public int setPoints(String csv) {
            String[] parts = csv == null || csv.isEmpty() ? new String[0] : csv.split(",");
            float[] p = new float[parts.length - (parts.length % 2)];
            for (int i = 0; i < p.length; i++) p[i] = Float.parseFloat(parts[i]);
            synchronized (lock) {
                points = p;
                pointsVersion++;
                queueTimes.clear(); queueData.clear();
            }
            return p.length / 2;
        }

        /**
         * Photo-finish band: "rows,cols,u,v,u,v..." (js/photofinish.js bandText), or
         * "" to stop. Every frame then keeps that band for a few seconds. Returns the point count.
         */
        @JavascriptInterface
        public int setBand(String text) {
            if (text == null || text.isEmpty()) {
                synchronized (lock) { band = null; bandPts = new float[0]; bandVersion++; pointsVersion++; }
                return 0;
            }
            String[] parts = text.split(",");
            int rows = Integer.parseInt(parts[0]), cols = Integer.parseInt(parts[1]);
            int n = rows * cols;
            if (rows < 2 || cols < 2 || parts.length < 2 + n * 2) return -1;
            float[] p = new float[n * 2];
            for (int i = 0; i < p.length; i++) p[i] = Float.parseFloat(parts[2 + i]);
            int fps;
            synchronized (lock) { fps = fpsRange != null ? fpsRange.getUpper() : fpsWanted; }
            // About 4.5 s of frames: a picture is 3 s, asked for just after it ends;
            // its frames are then held (pinned) until it is stitched.
            FinishBand fb = new FinishBand(rows, cols, (int) Math.ceil(Math.max(30, fps) * 4.5));
            synchronized (lock) { bandPts = p; band = fb; bandVersion++; pointsVersion++; }
            work.unflush(); // timing starts: the heavy work waits for the spare time again
            return n;
        }

        /** Starts a stitched picture of [from, to] (ms, frame clock); returns an id for bandTake. */
        @JavascriptInterface
        public int bandBuild(double from, double to) { return TrackCameraPlugin.this.bandBuild(from, to); }

        /** The picture as JSON ({ok, width, height, t0, stepMs, frames, jpeg} or {ok:false, why}); "" while it is made. */
        @JavascriptInterface
        public String bandTake(int id) {
            synchronized (bandDone) { String r = bandDone.remove(id); return r == null ? "" : r; }
        }

        /**
         * When the heavy work (rider identification, stitched photo-finish) may run,
         * from the page: until (ms, frame clock) above 0 = the spare time after a lap,
         * detection starts again then; 0 = detection needs the phone; below 0 = not
         * timing. See QuietWork.
         */
        @JavascriptInterface
        public void spare(double until) { work.spare(until); }

        /** Shutter for the locked camera in ns (0 = as metered). 60 fps mode only. */
        @JavascriptInterface
        public void shutter(double ns) {
            getActivity().runOnUiThread(() -> { shutterNs = Math.max(0, (long) ns); applyLock(); });
        }

        /**
         * Frames since the last call: "n;t1,t2,...|base64" where n is samples
         * per frame, t are sensor times in ms, and the base64 holds the samples
         * of every frame back to back. "" when there is nothing new.
         */
        @JavascriptInterface
        public String frames() {
            double[][] ts;
            byte[][] data;
            int n;
            synchronized (lock) {
                if (queueData.isEmpty()) return "";
                ts = queueTimes.toArray(new double[0][]);
                data = queueData.toArray(new byte[0][]);
                n = queueN;
                queueTimes.clear(); queueData.clear();
            }
            StringBuilder sb = new StringBuilder(ts.length * 16 + 8);
            sb.append(n).append(';');
            for (int i = 0; i < ts.length; i++) {
                if (i > 0) sb.append(',');
                sb.append(String.format(Locale.ROOT, "%.4f", ts[i][0]));
            }
            byte[] all = new byte[n * data.length];
            for (int i = 0; i < data.length; i++) System.arraycopy(data[i], 0, all, i * n, n);
            sb.append('|').append(Base64.encodeToString(all, Base64.NO_WRAP));
            return sb.toString();
        }

        /** Freezes exposure, focus and white balance at what was metered last. */
        @JavascriptInterface
        public boolean lock() {
            if (camera == null && hs == null) return false;
            Long e = lastExposureNs;
            Integer iso = lastIso;
            if (manualSensor && (e == null || iso == null)) return false;
            lockedExposureNs = e == null ? 0 : e;
            lockedIso = iso == null ? 0 : iso;
            lockedFocus = lastFocus;
            nudgeAtLock = nudgeThirds;
            locked = true;
            getActivity().runOnUiThread(TrackCameraPlugin.this::applyLock);
            return true;
        }

        @JavascriptInterface
        public void unlock() {
            locked = false;
            getActivity().runOnUiThread(TrackCameraPlugin.this::applyLock);
        }

        /** Brighter (+) or darker (-) in 1/3 stops, on top of the locked exposure. Returns the total. */
        @JavascriptInterface
        public int nudge(int thirds) {
            nudgeThirds = Math.max(-9, Math.min(9, nudgeThirds + thirds));
            getActivity().runOnUiThread(TrackCameraPlugin.this::applyLock);
            return nudgeThirds;
        }

        /** "#pm=..." from a Pacemaker "Open in app" link, once; "" if none. */
        @JavascriptInterface
        public String takeLaunchHash() {
            synchronized (lock) {
                String h = pendingHash;
                pendingHash = null;
                return h == null ? "" : h;
            }
        }

        @JavascriptInterface
        public String fpsRangesText() { return fpsRanges; }

        // ---------- Record + time ----------

        /** Whether this phone and camera mode can record (Android 10+, not slow-motion). */
        @JavascriptInterface
        public boolean recSupported() { return ClipRecorder.supported() && hs == null; }

        /** options: {"name":"tracktime-2026-12-03_1810","partMinutes":10,"bitrate":6000000}. Poll recInfo(). */
        @JavascriptInterface
        public void recStart(String options) {
            String name; double minutes; int bitrate;
            try {
                JSONObject o = new JSONObject(options == null || options.isEmpty() ? "{}" : options);
                name = o.optString("name", "tracktime");
                minutes = o.optDouble("partMinutes", 10);
                bitrate = o.optInt("bitrate", 0);
            } catch (Exception e) { name = "tracktime"; minutes = 10; bitrate = 0; }
            final String n = name; final double m = minutes; final int b = bitrate;
            getActivity().runOnUiThread(() -> TrackCameraPlugin.this.recStart(n, m, b));
        }

        @JavascriptInterface
        public void recStop() { getActivity().runOnUiThread(TrackCameraPlugin.this::recStop); }

        /** {"state":"off|starting|recording|stopping|error","error","folder","rtEpochOffsetMs","parts":[{n,name,uri,startRt,durMs,bytes,done,error}]} */
        @JavascriptInterface
        public String recInfo() {
            ClipRecorder c = clips;
            return c == null ? "{\"state\":\"off\",\"parts\":[]}" : c.info();
        }

        /** Saves a file (base64) into Download/TrackTime; returns where, or "" on failure. */
        @JavascriptInterface
        public String saveFile(String name, String mime, String base64) {
            try {
                return ClipRecorder.saveDownload(getContext(), name, mime, Base64.decode(base64, Base64.DEFAULT));
            } catch (Exception e) {
                return "";
            }
        }

        /** Asks for a JPEG of the next frame; collect it with snapTake(). */
        @JavascriptInterface
        public void snapRequest() { snapJpeg = null; snapWanted = true; }

        /** The requested frame as base64 JPEG, or "" while not ready. */
        @JavascriptInterface
        public String snapTake() {
            byte[] j = snapJpeg;
            if (j == null) return "";
            snapJpeg = null;
            return Base64.encodeToString(j, Base64.NO_WRAP);
        }

        /** {"state":"ready|missing|downloading|error","done":bytes,"total":bytes,"error":...}: the rider models on this phone. */
        @JavascriptInterface
        public String modelsInfo() {
            try {
                JSONObject o = new JSONObject();
                String st = modelsState;
                o.put("state", "idle".equals(st) ? (modelsPresent() ? "ready" : "missing") : st);
                o.put("done", modelsDone);
                o.put("total", modelsTotal);
                o.put("error", modelsError == null ? JSONObject.NULL : modelsError);
                return o.toString();
            } catch (Exception e) {
                return "{}";
            }
        }

        /** Starts the download (or the check for newer models) in the background; poll modelsInfo. */
        @JavascriptInterface
        public boolean modelsDownload() {
            synchronized (riderLock) {
                if ("downloading".equals(modelsState)) return true;
                modelsState = "downloading"; modelsError = null; modelsDone = 0; modelsTotal = 0;
            }
            new Thread(TrackCameraPlugin.this::downloadModels, "rider-models").start();
            return true;
        }

        /** options: {"line":[topU,topV,innerU,innerV],"every":2}. Starts rider identification (models load in the background). */
        @JavascriptInterface
        public boolean ridersStart(String options) {
            try {
                if (!modelsPresent()) { riderError = "models: not downloaded"; return false; }
                JSONObject o = new JSONObject(options == null || options.isEmpty() ? "{}" : options);
                JSONArray a = o.optJSONArray("line");
                float[] line = riderLine;
                if (a != null && a.length() >= 4) line = new float[] { (float) a.getDouble(0), (float) a.getDouble(1), (float) a.getDouble(2), (float) a.getDouble(3) };
                int every = Math.max(1, o.optInt("every", 2));
                work.dropRiders(); // frames of an earlier session not described yet
                synchronized (riderLock) {
                    riderLine = line; riderEvery = every; riderFrameNo = 0;
                    gateBg = null; riderBgWanted = true; busySince = -1; quietFrames = 0;
                    for (RiderFrame f : riderRecent) rawGive(f);
                    riderRecent.clear(); riderResults.clear(); riderKeepUntil = -1;
                    riderBusyFrames = 0; riderDone = 0; riderDropped = 0; riderMs = 0; riderRgbMs = 0;
                }
                work.unflush();
                final float[] l = line;
                riderExecutor.execute(() -> { loadRiderEngine(); RiderEngine e = riderEngine; if (e != null) e.setLine(l); });
                ridersOn = true;
                return true;
            } catch (Exception e) {
                riderError = "start: " + e;
                return false;
            }
        }

        /**
         * A lap crossing at sensor time t (ms): describe the riders from just before
         * it to 8 s after (in the spare time after the lap).
         */
        @JavascriptInterface
        public void ridersLap(double t) {
            synchronized (riderLock) {
                for (RiderFrame f : riderRecent) {
                    if (f.t >= t - RIDER_BEFORE_MS) queueRiderWork(f);
                    else rawGive(f);
                }
                riderRecent.clear();
                riderKeepUntil = Math.max(riderKeepUntil, t + RIDER_AFTER_MS);
            }
        }

        /** Stops taking new frames; queued ones are described now, whatever the line. */
        @JavascriptInterface
        public void ridersStop() {
            ridersOn = false;
            work.noGate();
            work.flush();
            synchronized (riderLock) {
                for (RiderFrame f : riderRecent) rawGive(f);
                riderRecent.clear();
                // Free copies are let go; the ones still queued go when described.
                for (YuvFrame y : rawFree) { rawBytes = Math.max(0, rawBytes - y.bytes()); rawMade = Math.max(0, rawMade - 1); }
                rawFree.clear();
            }
        }

        /** Descriptions since the last call, as a JSON array (see RiderEngine.process). */
        @JavascriptInterface
        public String ridersPull() {
            synchronized (riderLock) {
                if (riderResults.isEmpty()) return "[]";
                StringBuilder sb = new StringBuilder("[");
                for (int i = 0; i < riderResults.size(); i++) { if (i > 0) sb.append(','); sb.append(riderResults.get(i)); }
                riderResults.clear();
                return sb.append(']').toString();
            }
        }

        @JavascriptInterface
        public String ridersInfo() {
            try {
                JSONObject o = new JSONObject();
                synchronized (riderLock) {
                    o.put("on", ridersOn);
                    o.put("ready", riderEngine != null);
                    o.put("error", riderError == null ? JSONObject.NULL : riderError);
                    o.put("busyFrames", riderBusyFrames);
                    o.put("queued", Math.max(0, riderQueued));
                    o.put("working", work.runningRider());
                    o.put("done", riderDone);
                    o.put("dropped", riderDropped);          // not kept: the memory for kept frames was used up
                    o.put("msPerFrame", riderDone > 0 ? riderMs / riderDone : 0);
                    o.put("rgbMsPerFrame", riderDone > 0 ? riderRgbMs / riderDone : 0);
                    o.put("kept", rawMade);                  // frame copies made (in use or free)
                    o.put("keptMB", Math.round(rawBytes / 1048576.0));
                    o.put("work", work.mode());              // when the heavy work may run (QuietWork)
                    o.put("keepUntil", riderKeepUntil);
                }
                return o.toString();
            } catch (Exception e) {
                return "{}";
            }
        }
    }
}
