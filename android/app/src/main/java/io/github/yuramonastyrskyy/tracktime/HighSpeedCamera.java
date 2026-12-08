package io.github.yuramonastyrskyy.tracktime;

import android.annotation.SuppressLint;
import android.content.Context;
import android.graphics.ImageFormat;
import android.graphics.SurfaceTexture;
import android.hardware.HardwareBuffer;
import android.media.Image;
import android.media.ImageReader;
import android.hardware.camera2.CameraAccessException;
import android.hardware.camera2.CameraCaptureSession;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraConstrainedHighSpeedCaptureSession;
import android.hardware.camera2.CameraDevice;
import android.hardware.camera2.CameraManager;
import android.hardware.camera2.CameraMetadata;
import android.hardware.camera2.CaptureRequest;
import android.hardware.camera2.CaptureResult;
import android.hardware.camera2.TotalCaptureResult;
import android.hardware.camera2.params.OutputConfiguration;
import android.hardware.camera2.params.SessionConfiguration;
import android.hardware.camera2.params.StreamConfigurationMap;
import android.opengl.EGL14;
import android.opengl.EGLConfig;
import android.opengl.EGLContext;
import android.opengl.EGLDisplay;
import android.opengl.EGLSurface;
import android.opengl.GLES11Ext;
import android.opengl.GLES20;
import android.opengl.GLES30;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.Process;
import android.os.SystemClock;
import android.util.Range;
import android.util.Size;
import android.view.Surface;

import androidx.annotation.NonNull;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.FloatBuffer;
import java.util.Collections;
import java.util.List;

/**
 * Slow-motion (constrained high-speed) camera at a fixed 120 fps, for
 * TrackCameraPlugin.
 *
 * Android only allows preview-type or encoder surfaces in this mode, so the
 * frames go to one SurfaceTexture (an OpenGL texture) instead of a CPU image
 * reader. Per frame, on this class's own thread: the finish-line sample points
 * are drawn into a tiny off-screen buffer and read back (one pixel each), and
 * the preview is drawn onto the given Surface (at most ~60 times a second).
 * Rider identification reads its gate points and half-size RGB pictures the
 * same way (Source), only while the frame is current.
 *
 * Geometry: SurfaceTexture.getTransformMatrix already turns the picture upright
 * for the phone's natural (portrait) orientation; what is left is the screen
 * rotation. Display coordinates (u,v in 0..1, v down) map to the natural
 * picture with the same formulas as TrackCameraPlugin.buildIndex.
 *
 * Exposure: manual sensor values are not allowed here, so lock() means AE, AWB
 * and AF locks, and the nudge is exposure compensation.
 */
final class HighSpeedCamera {

    /** What the plugin gets per frame. Called on this class's thread. */
    interface Sink {
        float[] points();
        int pointsVersion();
        /** The current frame, for rider identification (src valid only during the call). */
        void rider(long tsNs, int dispW, int dispH, int rotation, Source src);
        /** Line samples of a frame (with ES3 one frame late: the read-back is asynchronous). */
        void frame(long tsNs, byte[] luma);
        /** Photo-finish band points (u,v pairs), drawn after the line samples; empty if none. */
        float[] bandPoints();
        /** A frame's band: count RGBA pixels from pixel offset (same frame as the matching frame()). */
        void band(long tsNs, ByteBuffer rgba, int offset, int count);
        void result(Long exposureNs, Integer iso, Float focus, Integer aeState);
        void failed(String error);
        void started();
    }

    /** Pixels of the current frame; valid only inside Sink.frame. */
    interface Source {
        /** Luma (0..255) at display points u,v pairs. */
        float[] luma(float[] uv);
        /** Half-size RGB in display orientation; size gets [w, h]. */
        byte[] rgbHalf(int[] size);
    }

    static final class Choice {
        String id;
        Size size;
        Range<Integer> range;
        int sensorOrientation;
        int timestampSource;
        @Override public String toString() { return range.getUpper() + " fps at " + size.getWidth() + "x" + size.getHeight(); }
    }

    /** The first back camera with a fixed [fps, fps] slow-motion mode, preferring 1280x720. */
    static Choice choose(CameraManager cm, int fps) throws CameraAccessException {
        for (String id : cm.getCameraIdList()) {
            CameraCharacteristics cc = cm.getCameraCharacteristics(id);
            Integer facing = cc.get(CameraCharacteristics.LENS_FACING);
            if (facing == null || facing != CameraCharacteristics.LENS_FACING_BACK) continue;
            int[] caps = cc.get(CameraCharacteristics.REQUEST_AVAILABLE_CAPABILITIES);
            boolean hs = false;
            if (caps != null) for (int c : caps) if (c == CameraMetadata.REQUEST_AVAILABLE_CAPABILITIES_CONSTRAINED_HIGH_SPEED_VIDEO) hs = true;
            StreamConfigurationMap m = cc.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP);
            if (!hs || m == null) continue;
            Size best = null;
            Range<Integer> bestRange = null;
            for (Size s : m.getHighSpeedVideoSizes()) {
                for (Range<Integer> r : m.getHighSpeedVideoFpsRangesFor(s)) {
                    if (r.getLower() != fps || r.getUpper() != fps) continue;
                    if (best == null || score(s) < score(best)) { best = s; bestRange = r; }
                }
            }
            if (best == null) continue;
            Choice c = new Choice();
            c.id = id;
            c.size = best;
            c.range = bestRange;
            Integer so = cc.get(CameraCharacteristics.SENSOR_ORIENTATION);
            c.sensorOrientation = so == null ? 90 : so;
            Integer ts = cc.get(CameraCharacteristics.SENSOR_INFO_TIMESTAMP_SOURCE);
            c.timestampSource = ts == null ? CameraMetadata.SENSOR_INFO_TIMESTAMP_SOURCE_UNKNOWN : ts;
            return c;
        }
        return null;
    }

    /** Lower is better: 1280x720 first, then the nearest size. */
    private static long score(Size s) {
        return Math.abs((long) s.getWidth() * s.getHeight() - 1280L * 720L);
    }

    private final Context context;
    private final Choice choice;
    private final Sink sink;
    // Camera control and capture results on one thread; frames on their own
    // high-priority thread, so a frame is picked up before the next replaces it.
    private HandlerThread thread, glThread;
    private Handler handler, glHandler;

    // Camera (thread).
    private CameraDevice device;
    private CameraConstrainedHighSpeedCaptureSession session;
    private boolean paused = false;
    private volatile boolean closed = false;

    // Controls (any thread; applied on the thread).
    private volatile boolean locked = false;
    private volatile int compensation = 0;

    // Screen.
    private volatile Surface previewSurface;
    private volatile int viewW = 0, viewH = 0;
    private volatile int displayDeg = 0;
    private EGLSurface windowSurface = EGL14.EGL_NO_SURFACE;
    private Surface windowFor = null;
    private long lastDrawMs = 0;

    // GL (thread).
    private EGLDisplay eglDisplay = EGL14.EGL_NO_DISPLAY;
    private EGLContext eglContext = EGL14.EGL_NO_CONTEXT;
    private EGLConfig eglConfig;
    private EGLSurface pbuffer = EGL14.EGL_NO_SURFACE;
    private int program, aPos, aSt, uM, uTex;
    private int oesTex;
    private SurfaceTexture texture;
    // Android 10+: frames queue in an ImageReader (GPU buffers, put on the
    // texture by HwTexture), so a burst loses none. Otherwise, or if that
    // fails, the SurfaceTexture, which keeps only the newest frame.
    private ImageReader reader;
    private volatile boolean readerMode = false;
    volatile String inputNote = "";
    boolean usesQueue() { return readerMode; }
    private Surface cameraSurface;
    private final float[] matrix = new float[16];
    /** An off-screen buffer of one size; each use has its own, so none is re-made per frame. */
    private static final class Fbo { final int[] id = new int[1], tex = new int[1]; int w, h; }
    private final Fbo pointsFbo = new Fbo(), gateFbo = new Fbo(), rgbFbo = new Fbo();
    // ES3: line samples read back through two pixel buffers, so the GPU never stalls this thread.
    private boolean es3 = false;
    private final int[] pbo = new int[2];
    private final int[] pboN = new int[2], pboL = new int[2], pboW = new int[2], pboH = new int[2];
    private final long[] pboTs = new long[2];
    private int pboNext = 0;
    // Rates for the page (info): camera results and frames handled per second, work per frame.
    private long statStart = 0, statFrames = 0, statWorkNs = 0;
    private final java.util.concurrent.atomic.AtomicLong statResults = new java.util.concurrent.atomic.AtomicLong();
    volatile int camFps = 0, doneFps = 0;
    volatile float workMs = 0, maxMs = 0;
    private long statMaxNs = 0;
    private ByteBuffer readBuf = ByteBuffer.allocateDirect(4).order(ByteOrder.nativeOrder());

    // Sample point geometry, rebuilt when the points or the rotation change.
    private int geomVersion = -1, geomRot = -1, geomN = 0, geomL = 0, geomW = 1, geomH = 1;
    private FloatBuffer geomPos, geomSt;

    HighSpeedCamera(Context context, Choice choice, Sink sink) {
        this.context = context;
        this.choice = choice;
        this.sink = sink;
    }

    // ---------- public (any thread) ----------

    void start() {
        thread = new HandlerThread("tt-slowmo-cam");
        thread.start();
        handler = new Handler(thread.getLooper());
        glThread = new HandlerThread("tt-slowmo", Process.THREAD_PRIORITY_URGENT_DISPLAY);
        glThread.start();
        glHandler = new Handler(glThread.getLooper());
        Handler cam = handler;
        glHandler.post(() -> {
            try {
                initGl();
            } catch (Throwable e) {
                sink.failed("slow-motion GL: " + e);
                return;
            }
            cam.post(() -> {
                try { open(); } catch (Throwable e) { sink.failed("slow-motion: " + e); }
            });
        });
    }

    void stop() {
        Handler h = handler;
        if (h == null) return;
        Handler g = glHandler;
        HandlerThread t = thread, gt = glThread;
        closed = true;
        h.post(() -> {
            closeCamera();
            g.post(() -> { releaseGl(); gt.quitSafely(); });
            t.quitSafely();
        });
        handler = null;
        glHandler = null;
    }

    /** App to the background: the camera has to be given back. */
    void pause() {
        Handler h = handler;
        if (h != null) h.post(() -> { paused = true; closeCamera(); });
    }

    void resume() {
        Handler h = handler;
        if (h != null) h.post(() -> {
            if (!paused || closed) return;
            paused = false;
            try { open(); } catch (Throwable e) { sink.failed("slow-motion: " + e); }
        });
    }

    void setPreview(Surface s, int w, int h) { previewSurface = s; viewW = w; viewH = h; }

    void setDisplayRotation(int degrees) { displayDeg = degrees; }

    void setControls(boolean lock, int compensationSteps) {
        boolean changedLock = lock != locked;
        locked = lock;
        compensation = compensationSteps;
        Handler h = handler;
        if (h != null) h.post(() -> applyControls(changedLock));
    }

    // ---------- camera ----------

    @SuppressLint("MissingPermission") // the plugin checks the permission first
    private void open() throws CameraAccessException {
        CameraManager cm = (CameraManager) context.getSystemService(Context.CAMERA_SERVICE);
        cm.openCamera(choice.id, new CameraDevice.StateCallback() {
            @Override public void onOpened(@NonNull CameraDevice d) {
                if (closed || paused) { d.close(); return; }
                device = d;
                try { createSession(); } catch (Throwable e) { sink.failed("slow-motion session: " + e); }
            }
            @Override public void onDisconnected(@NonNull CameraDevice d) {
                d.close();
                if (device == d) { device = null; session = null; }
            }
            @Override public void onError(@NonNull CameraDevice d, int err) {
                d.close();
                if (device == d) { device = null; session = null; }
                sink.failed("slow-motion camera error " + err);
            }
        }, handler);
    }

    @SuppressWarnings("deprecation")
    private void createSession() throws CameraAccessException {
        CameraCaptureSession.StateCallback cb = new CameraCaptureSession.StateCallback() {
            @Override public void onConfigured(@NonNull CameraCaptureSession s) {
                if (device == null) { s.close(); return; }
                session = (CameraConstrainedHighSpeedCaptureSession) s;
                applyControls(false);
                sink.started();
            }
            @Override public void onConfigureFailed(@NonNull CameraCaptureSession s) {
                if (readerMode) fallBackToTexture("the camera refused the frame queue");
                else sink.failed("slow-motion: the camera refused " + choice);
            }
        };
        List<Surface> outs = Collections.singletonList(cameraSurface);
        if (Build.VERSION.SDK_INT >= 28) {
            SessionConfiguration sc = new SessionConfiguration(SessionConfiguration.SESSION_HIGH_SPEED,
                Collections.singletonList(new OutputConfiguration(cameraSurface)),
                handler::post, cb);
            device.createCaptureSession(sc);
        } else {
            device.createConstrainedHighSpeedCaptureSession(outs, cb, handler);
        }
    }

    private void applyControls(boolean lockChanged) {
        if (session == null || device == null) return;
        try {
            if (lockChanged) {
                // Focus: lock where it is now, or let it run again.
                CaptureRequest.Builder t = request();
                t.set(CaptureRequest.CONTROL_AF_TRIGGER, locked ? CameraMetadata.CONTROL_AF_TRIGGER_START : CameraMetadata.CONTROL_AF_TRIGGER_CANCEL);
                session.captureBurst(session.createHighSpeedRequestList(t.build()), null, handler);
            }
            session.setRepeatingBurst(session.createHighSpeedRequestList(request().build()), results, handler);
        } catch (Throwable e) {
            sink.failed("slow-motion controls: " + e);
        }
    }

    private CaptureRequest.Builder request() throws CameraAccessException {
        CaptureRequest.Builder b = device.createCaptureRequest(CameraDevice.TEMPLATE_RECORD);
        b.addTarget(cameraSurface);
        b.set(CaptureRequest.CONTROL_AE_TARGET_FPS_RANGE, choice.range);
        b.set(CaptureRequest.CONTROL_MODE, CameraMetadata.CONTROL_MODE_AUTO);
        b.set(CaptureRequest.CONTROL_AE_MODE, CameraMetadata.CONTROL_AE_MODE_ON);
        b.set(CaptureRequest.CONTROL_AF_MODE, CameraMetadata.CONTROL_AF_MODE_CONTINUOUS_VIDEO);
        b.set(CaptureRequest.CONTROL_AE_LOCK, locked);
        b.set(CaptureRequest.CONTROL_AWB_LOCK, locked);
        if (compensation != 0) b.set(CaptureRequest.CONTROL_AE_EXPOSURE_COMPENSATION, compensation);
        return b;
    }

    private final CameraCaptureSession.CaptureCallback results = new CameraCaptureSession.CaptureCallback() {
        @Override
        public void onCaptureCompleted(@NonNull CameraCaptureSession s, @NonNull CaptureRequest r, @NonNull TotalCaptureResult res) {
            statResults.incrementAndGet();
            sink.result(res.get(CaptureResult.SENSOR_EXPOSURE_TIME), res.get(CaptureResult.SENSOR_SENSITIVITY),
                res.get(CaptureResult.LENS_FOCUS_DISTANCE), res.get(CaptureResult.CONTROL_AE_STATE));
        }
    };

    private void closeCamera() {
        try { if (session != null) session.close(); } catch (Throwable ignored) { }
        try { if (device != null) device.close(); } catch (Throwable ignored) { }
        session = null;
        device = null;
    }

    // ---------- GL ----------

    private static final String VS =
        "attribute vec2 aPos; attribute vec2 aSt; uniform mat4 uM; varying vec2 vT;\n"
        + "void main() { gl_Position = vec4(aPos, 0.0, 1.0); gl_PointSize = 1.0; vT = (uM * vec4(aSt, 0.0, 1.0)).xy; }\n";
    private static final String FS =
        "#extension GL_OES_EGL_image_external : require\n"
        + "precision mediump float; uniform samplerExternalOES uTex; varying vec2 vT;\n"
        + "void main() { gl_FragColor = texture2D(uTex, vT); }\n";

    private void initGl() {
        eglDisplay = EGL14.eglGetDisplay(EGL14.EGL_DEFAULT_DISPLAY);
        int[] v = new int[2];
        if (!EGL14.eglInitialize(eglDisplay, v, 0, v, 1)) throw new RuntimeException("eglInitialize");
        int[] attrs = {
            EGL14.EGL_RED_SIZE, 8, EGL14.EGL_GREEN_SIZE, 8, EGL14.EGL_BLUE_SIZE, 8, EGL14.EGL_ALPHA_SIZE, 8,
            EGL14.EGL_RENDERABLE_TYPE, 0x40 /* EGL_OPENGL_ES3_BIT_KHR */,
            EGL14.EGL_SURFACE_TYPE, EGL14.EGL_WINDOW_BIT | EGL14.EGL_PBUFFER_BIT,
            EGL14.EGL_NONE };
        EGLConfig[] configs = new EGLConfig[1];
        int[] n = new int[1];
        es3 = EGL14.eglChooseConfig(eglDisplay, attrs, 0, configs, 0, 1, n, 0) && n[0] > 0;
        if (es3) {
            eglConfig = configs[0];
            eglContext = EGL14.eglCreateContext(eglDisplay, eglConfig, EGL14.EGL_NO_CONTEXT,
                new int[] { EGL14.EGL_CONTEXT_CLIENT_VERSION, 3, EGL14.EGL_NONE }, 0);
            es3 = eglContext != EGL14.EGL_NO_CONTEXT;
        }
        if (!es3) {
            attrs[9] = EGL14.EGL_OPENGL_ES2_BIT;
            if (!EGL14.eglChooseConfig(eglDisplay, attrs, 0, configs, 0, 1, n, 0) || n[0] == 0) throw new RuntimeException("eglChooseConfig");
            eglConfig = configs[0];
            eglContext = EGL14.eglCreateContext(eglDisplay, eglConfig, EGL14.EGL_NO_CONTEXT,
                new int[] { EGL14.EGL_CONTEXT_CLIENT_VERSION, 2, EGL14.EGL_NONE }, 0);
            if (eglContext == EGL14.EGL_NO_CONTEXT) throw new RuntimeException("eglCreateContext");
        }
        pbuffer = EGL14.eglCreatePbufferSurface(eglDisplay, eglConfig, new int[] { EGL14.EGL_WIDTH, 1, EGL14.EGL_HEIGHT, 1, EGL14.EGL_NONE }, 0);
        EGL14.eglMakeCurrent(eglDisplay, pbuffer, pbuffer, eglContext);

        program = link(VS, FS);
        aPos = GLES20.glGetAttribLocation(program, "aPos");
        aSt = GLES20.glGetAttribLocation(program, "aSt");
        uM = GLES20.glGetUniformLocation(program, "uM");
        uTex = GLES20.glGetUniformLocation(program, "uTex");

        int[] t = new int[1];
        GLES20.glGenTextures(1, t, 0);
        oesTex = t[0];
        GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, oesTex);
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR);
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR);
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_CLAMP_TO_EDGE);
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_CLAMP_TO_EDGE);

        boolean queue = Build.VERSION.SDK_INT >= 29 && HwTexture.available;
        if (!queue) inputNote = Build.VERSION.SDK_INT < 29 ? "no frame queue before Android 10" : "no frame queue (native helper missing)";
        setupInput(queue);
    }

    /** GL thread. The surface the camera writes to: a frame queue or the SurfaceTexture. */
    private void setupInput(boolean queue) {
        if (reader != null) { reader.close(); reader = null; }
        if (cameraSurface != null) { cameraSurface.release(); cameraSurface = null; }
        if (texture != null) { texture.release(); texture = null; }
        geomVersion = -1; // the sample mapping differs
        if (queue && Build.VERSION.SDK_INT >= 29) {
            reader = ImageReader.newInstance(choice.size.getWidth(), choice.size.getHeight(), ImageFormat.PRIVATE, 8,
                HardwareBuffer.USAGE_GPU_SAMPLED_IMAGE);
            reader.setOnImageAvailableListener(r -> drainImages(), glHandler);
            cameraSurface = reader.getSurface();
            readerMode = true;
        } else {
            texture = new SurfaceTexture(oesTex);
            texture.setDefaultBufferSize(choice.size.getWidth(), choice.size.getHeight());
            texture.setOnFrameAvailableListener(st -> onFrame(), glHandler);
            cameraSurface = new Surface(texture);
            readerMode = false;
        }
    }

    /** Any thread: the frame queue did not work; carry on with the SurfaceTexture. */
    private void fallBackToTexture(String why) {
        if (!readerMode) return;
        readerMode = false;
        inputNote = why;
        Handler g = glHandler, cam = handler;
        if (g == null || cam == null) return;
        cam.post(() -> {
            try { if (session != null) session.close(); } catch (Throwable ignored) { }
            session = null;
            g.post(() -> {
                setupInput(false);
                cam.post(() -> {
                    if (device == null) return;
                    try { createSession(); } catch (Throwable e) { sink.failed("slow-motion session: " + e); }
                });
            });
        });
    }

    private void releaseGl() {
        try {
            if (windowSurface != EGL14.EGL_NO_SURFACE) EGL14.eglDestroySurface(eglDisplay, windowSurface);
            windowSurface = EGL14.EGL_NO_SURFACE;
            if (reader != null) reader.close();
            if (cameraSurface != null) cameraSurface.release();
            if (texture != null) texture.release();
            if (eglDisplay != EGL14.EGL_NO_DISPLAY) {
                EGL14.eglMakeCurrent(eglDisplay, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_CONTEXT);
                if (pbuffer != EGL14.EGL_NO_SURFACE) EGL14.eglDestroySurface(eglDisplay, pbuffer);
                if (eglContext != EGL14.EGL_NO_CONTEXT) EGL14.eglDestroyContext(eglDisplay, eglContext);
                EGL14.eglTerminate(eglDisplay);
            }
        } catch (Throwable ignored) { }
        eglDisplay = EGL14.EGL_NO_DISPLAY;
    }

    private static int compile(int type, String src) {
        int s = GLES20.glCreateShader(type);
        GLES20.glShaderSource(s, src);
        GLES20.glCompileShader(s);
        int[] ok = new int[1];
        GLES20.glGetShaderiv(s, GLES20.GL_COMPILE_STATUS, ok, 0);
        if (ok[0] == 0) throw new RuntimeException("shader: " + GLES20.glGetShaderInfoLog(s));
        return s;
    }

    private static int link(String vs, String fs) {
        int p = GLES20.glCreateProgram();
        GLES20.glAttachShader(p, compile(GLES20.GL_VERTEX_SHADER, vs));
        GLES20.glAttachShader(p, compile(GLES20.GL_FRAGMENT_SHADER, fs));
        GLES20.glLinkProgram(p);
        int[] ok = new int[1];
        GLES20.glGetProgramiv(p, GLES20.GL_LINK_STATUS, ok, 0);
        if (ok[0] == 0) throw new RuntimeException("link: " + GLES20.glGetProgramInfoLog(p));
        return p;
    }

    /** The window surface for the preview, made current when there is one; else the pbuffer. */
    private boolean makeCurrent() {
        Surface s = previewSurface;
        if (s != windowFor) {
            if (windowSurface != EGL14.EGL_NO_SURFACE) {
                EGL14.eglMakeCurrent(eglDisplay, pbuffer, pbuffer, eglContext);
                EGL14.eglDestroySurface(eglDisplay, windowSurface);
                windowSurface = EGL14.EGL_NO_SURFACE;
            }
            windowFor = s;
            if (s != null && s.isValid()) {
                try {
                    windowSurface = EGL14.eglCreateWindowSurface(eglDisplay, eglConfig, s, new int[] { EGL14.EGL_NONE }, 0);
                } catch (Throwable e) {
                    windowSurface = EGL14.EGL_NO_SURFACE;
                }
                if (windowSurface != EGL14.EGL_NO_SURFACE) {
                    EGL14.eglMakeCurrent(eglDisplay, windowSurface, windowSurface, eglContext);
                    EGL14.eglSwapInterval(eglDisplay, 0); // never wait for the screen
                    return true;
                }
            }
            EGL14.eglMakeCurrent(eglDisplay, pbuffer, pbuffer, eglContext);
            return false;
        }
        return windowSurface != EGL14.EGL_NO_SURFACE;
    }

    // ---------- frames ----------

    /**
     * Turn from the picture on the texture to the screen. Queue: raw sensor
     * orientation (as CameraX analysis). SurfaceTexture: its matrix already
     * makes it upright for portrait, so only the screen rotation is left.
     */
    private int rotation() {
        return readerMode ? (choice.sensorOrientation - displayDeg + 360) % 360 : (360 - displayDeg) % 360;
    }

    /** Size of the picture on the texture, before rotation(). */
    private int baseW() { return readerMode ? choice.size.getWidth() : naturalW(); }
    private int baseH() { return readerMode ? choice.size.getHeight() : naturalH(); }

    private int naturalW() { boolean t = choice.sensorOrientation % 180 != 0; return t ? choice.size.getHeight() : choice.size.getWidth(); }
    private int naturalH() { boolean t = choice.sensorOrientation % 180 != 0; return t ? choice.size.getWidth() : choice.size.getHeight(); }

    /**
     * Display point (v down) to texture coordinates before the matrix: queue
     * buffers have their first row at t = 0; the SurfaceTexture has t up.
     */
    private void st(float u, float v, int rot, float[] out, int o) {
        float nx, ny;
        switch (rot) {
            case 90: nx = v; ny = 1 - u; break;
            case 180: nx = 1 - u; ny = 1 - v; break;
            case 270: nx = 1 - v; ny = u; break;
            default: nx = u; ny = v;
        }
        out[o] = nx;
        out[o + 1] = readerMode ? ny : 1 - ny;
    }

    /** SurfaceTexture: latch the newest frame and handle it. */
    private void onFrame() {
        if (closed || eglDisplay == EGL14.EGL_NO_DISPLAY || texture == null || readerMode) return;
        try {
            boolean onScreen = makeCurrent();
            texture.updateTexImage();
            texture.getTransformMatrix(matrix);
            handleFrame(texture.getTimestamp(), onScreen);
        } catch (Throwable e) {
            sink.failed("slow-motion frame: " + e);
        }
    }

    /** Queue: every waiting frame, oldest first. */
    private void drainImages() {
        if (Build.VERSION.SDK_INT < 29) return;
        while (!closed && readerMode && reader != null && eglDisplay != EGL14.EGL_NO_DISPLAY) {
            Image img;
            try { img = reader.acquireNextImage(); } catch (Throwable e) { img = null; }
            if (img == null) return;
            long eglImage = 0;
            try {
                boolean onScreen = makeCurrent();
                HardwareBuffer hb = img.getHardwareBuffer();
                if (hb != null) { eglImage = HwTexture.bind(hb, oesTex); hb.close(); }
                if (eglImage == 0) { fallBackToTexture("frames could not be put on the GPU"); return; }
                android.opengl.Matrix.setIdentityM(matrix, 0);
                handleFrame(img.getTimestamp(), onScreen);
                waitGpu(); // the buffer goes back to the camera at close()
            } catch (Throwable e) {
                sink.failed("slow-motion frame: " + e);
            } finally {
                if (eglImage != 0) HwTexture.release(eglImage);
                img.close();
            }
        }
    }

    private void waitGpu() {
        if (es3) {
            long sync = GLES30.glFenceSync(GLES30.GL_SYNC_GPU_COMMANDS_COMPLETE, 0);
            GLES30.glClientWaitSync(sync, GLES30.GL_SYNC_FLUSH_COMMANDS_BIT, 100_000_000L);
            GLES30.glDeleteSync(sync);
        } else {
            GLES20.glFinish();
        }
    }

    /** The current frame is on the texture (and matrix set): samples, riders, preview, stats. */
    private void handleFrame(long ts, boolean onScreen) {
        {
            int rot = rotation();
            int dw = rot % 180 != 0 ? baseH() : baseW();
            int dh = rot % 180 != 0 ? baseW() : baseH();

            long t0 = System.nanoTime();
            if (es3) samplePointsAsync(rot, ts);
            else samplePoints(rot, ts);
            sink.rider(ts, dw, dh, rot, new Source() {
                @Override public float[] luma(float[] uv) { return readPoints(uv, rot); }
                @Override public byte[] rgbHalf(int[] size) { return readRgbHalf(rot, dw, dh, size); }
            });

            // The preview needs far fewer frames than the timing: about 30 a second.
            long now = SystemClock.elapsedRealtime();
            if (onScreen && now - lastDrawMs >= 30) {
                lastDrawMs = now;
                drawPreview(rot, dw, dh);
                EGL14.eglSwapBuffers(eglDisplay, windowSurface);
            }
            statFrames++;
            long took = System.nanoTime() - t0;
            statWorkNs += took;
            statMaxNs = Math.max(statMaxNs, took);
            if (statStart == 0) statStart = now;
            if (now - statStart >= 1000) {
                double sec = (now - statStart) / 1000.0;
                camFps = (int) Math.round(statResults.getAndSet(0) / sec);
                doneFps = (int) Math.round(statFrames / sec);
                workMs = statFrames > 0 ? statWorkNs / 1e6f / statFrames : 0;
                maxMs = statMaxNs / 1e6f;
                statStart = now; statFrames = 0; statWorkNs = 0; statMaxNs = 0;
            }
        }
    }

    private void useProgram() {
        GLES20.glUseProgram(program);
        GLES20.glActiveTexture(GLES20.GL_TEXTURE0);
        GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, oesTex);
        GLES20.glUniform1i(uTex, 0);
        GLES20.glUniformMatrix4fv(uM, 1, false, matrix, 0);
    }

    private void bindFbo(Fbo f, int w, int h) {
        int[] fbo = f.id, fboTex = f.tex;
        if (fbo[0] == 0 || f.w != w || f.h != h) {
            if (fbo[0] != 0) {
                GLES20.glDeleteFramebuffers(1, fbo, 0);
                GLES20.glDeleteTextures(1, fboTex, 0);
            }
            GLES20.glGenTextures(1, fboTex, 0);
            GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, fboTex[0]);
            GLES20.glTexImage2D(GLES20.GL_TEXTURE_2D, 0, GLES20.GL_RGBA, w, h, 0, GLES20.GL_RGBA, GLES20.GL_UNSIGNED_BYTE, null);
            GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_NEAREST);
            GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_NEAREST);
            GLES20.glGenFramebuffers(1, fbo, 0);
            GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, fbo[0]);
            GLES20.glFramebufferTexture2D(GLES20.GL_FRAMEBUFFER, GLES20.GL_COLOR_ATTACHMENT0, GLES20.GL_TEXTURE_2D, fboTex[0], 0);
            f.w = w; f.h = h;
        }
        GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, fbo[0]);
        GLES20.glViewport(0, 0, w, h);
    }

    private ByteBuffer read(int w, int h) {
        int need = w * h * 4;
        if (readBuf.capacity() < need) readBuf = ByteBuffer.allocateDirect(need).order(ByteOrder.nativeOrder());
        readBuf.clear();
        GLES20.glReadPixels(0, 0, w, h, GLES20.GL_RGBA, GLES20.GL_UNSIGNED_BYTE, readBuf);
        return readBuf;
    }

    private static FloatBuffer floats(float[] a) {
        FloatBuffer b = ByteBuffer.allocateDirect(a.length * 4).order(ByteOrder.nativeOrder()).asFloatBuffer();
        b.put(a).position(0);
        return b;
    }

    private void draw(FloatBuffer pos, FloatBuffer st, int mode, int count) {
        useProgram();
        GLES20.glEnableVertexAttribArray(aPos);
        GLES20.glVertexAttribPointer(aPos, 2, GLES20.GL_FLOAT, false, 0, pos);
        GLES20.glEnableVertexAttribArray(aSt);
        GLES20.glVertexAttribPointer(aSt, 2, GLES20.GL_FLOAT, false, 0, st);
        GLES20.glDrawArrays(mode, 0, count);
    }

    /** Points laid out in a w x h grid, one pixel each. */
    private static int gridW(int n) { return Math.max(1, Math.min(n, 1024)); }

    private static float[] gridPos(int n, int w, int h) {
        float[] p = new float[n * 2];
        for (int i = 0; i < n; i++) {
            p[i * 2] = (2f * (i % w) + 1f) / w - 1f;
            p[i * 2 + 1] = (2f * (i / w) + 1f) / h - 1f;
        }
        return p;
    }

    private static byte[] lumaOf(ByteBuffer b, int n) {
        byte[] out = new byte[n];
        for (int i = 0; i < n; i++) {
            int r = b.get(i * 4) & 255, g = b.get(i * 4 + 1) & 255, bl = b.get(i * 4 + 2) & 255;
            out[i] = (byte) ((77 * r + 150 * g + 29 * bl) >> 8);
        }
        return out;
    }

    private void samplePoints(int rot, long ts) {
        if (!samplePointsDraw(rot)) { sink.frame(ts, new byte[0]); return; }
        ByteBuffer b = read(geomW, geomH);
        if (geomN > geomL) sink.band(ts, b, geomL, geomN - geomL);
        sink.frame(ts, lumaOf(b, geomL));
    }

    /** ES3: draws this frame's samples and starts their read-back; hands over the previous frame's. */
    private void samplePointsAsync(int rot, long ts) {
        if (pbo[0] == 0) GLES30.glGenBuffers(2, pbo, 0);
        int cur = pboNext, prev = 1 - cur;
        // Draw + start reading this frame.
        if (samplePointsDraw(rot)) {
            GLES30.glBindBuffer(GLES30.GL_PIXEL_PACK_BUFFER, pbo[cur]);
            int need = geomW * geomH * 4;
            if (pboW[cur] * pboH[cur] * 4 < need) {
                GLES30.glBufferData(GLES30.GL_PIXEL_PACK_BUFFER, need, null, GLES30.GL_STREAM_READ);
            }
            GLES30.glReadPixels(0, 0, geomW, geomH, GLES30.GL_RGBA, GLES30.GL_UNSIGNED_BYTE, 0);
            pboN[cur] = geomN; pboL[cur] = geomL; pboW[cur] = geomW; pboH[cur] = geomH; pboTs[cur] = ts;
        } else {
            pboN[cur] = 0; pboTs[cur] = ts;
        }
        // Collect the previous frame (its copy has had a whole frame to finish).
        if (pboTs[prev] != 0) {
            byte[] l = new byte[0];
            if (pboN[prev] > 0) {
                GLES30.glBindBuffer(GLES30.GL_PIXEL_PACK_BUFFER, pbo[prev]);
                java.nio.Buffer m = GLES30.glMapBufferRange(GLES30.GL_PIXEL_PACK_BUFFER, 0, pboW[prev] * pboH[prev] * 4, GLES30.GL_MAP_READ_BIT);
                if (m instanceof ByteBuffer) {
                    ByteBuffer b = ((ByteBuffer) m).order(ByteOrder.nativeOrder());
                    if (pboN[prev] > pboL[prev]) sink.band(pboTs[prev], b, pboL[prev], pboN[prev] - pboL[prev]);
                    l = lumaOf(b, pboL[prev]);
                }
                GLES30.glUnmapBuffer(GLES30.GL_PIXEL_PACK_BUFFER);
            }
            sink.frame(pboTs[prev], l);
        }
        GLES30.glBindBuffer(GLES30.GL_PIXEL_PACK_BUFFER, 0);
        pboNext = prev;
    }

    /** Draws the samples into their buffer; false when there are none. */
    private boolean samplePointsDraw(int rot) {
        int ver = sink.pointsVersion();
        if (ver != geomVersion || rot != geomRot) {
            float[] pts = sink.points(), bp = sink.bandPoints();
            int nl = pts.length / 2, n = nl + bp.length / 2;
            geomN = n; geomL = nl; geomW = gridW(n); geomH = Math.max(1, (n + geomW - 1) / geomW);
            float[] s = new float[n * 2];
            for (int i = 0; i < nl; i++) st(pts[i * 2], pts[i * 2 + 1], rot, s, i * 2);
            for (int i = nl; i < n; i++) st(bp[(i - nl) * 2], bp[(i - nl) * 2 + 1], rot, s, i * 2);
            geomPos = floats(gridPos(n, geomW, geomH));
            geomSt = floats(s);
            geomVersion = ver; geomRot = rot;
        }
        if (geomN == 0) return false;
        bindFbo(pointsFbo, geomW, geomH);
        draw(geomPos, geomSt, GLES20.GL_POINTS, geomN);
        return true;
    }

    private float[] readPoints(float[] uv, int rot) {
        int n = uv.length / 2;
        int w = gridW(n), h = Math.max(1, (n + w - 1) / w);
        float[] s = new float[n * 2];
        for (int i = 0; i < n; i++) st(uv[i * 2], uv[i * 2 + 1], rot, s, i * 2);
        bindFbo(gateFbo, w, h);
        draw(floats(gridPos(n, w, h)), floats(s), GLES20.GL_POINTS, n);
        byte[] l = lumaOf(read(w, h), n);
        float[] out = new float[n];
        for (int i = 0; i < n; i++) out[i] = l[i] & 255;
        return out;
    }

    /** A strip of 4 vertices covering the display picture: top-left, bottom-left, top-right, bottom-right. */
    private float[] quadSt(int rot) {
        float[] s = new float[8];
        st(0, 0, rot, s, 0);
        st(0, 1, rot, s, 2);
        st(1, 0, rot, s, 4);
        st(1, 1, rot, s, 6);
        return s;
    }

    private byte[] readRgbHalf(int rot, int dw, int dh, int[] size) {
        int w = dw / 2, h = dh / 2;
        bindFbo(rgbFbo, w, h);
        draw(floats(new float[] { -1, 1, -1, -1, 1, 1, 1, -1 }), floats(quadSt(rot)), GLES20.GL_TRIANGLE_STRIP, 4);
        ByteBuffer b = read(w, h);
        byte[] out = new byte[w * h * 3];
        for (int y = 0; y < h; y++) {
            int src = (h - 1 - y) * w * 4; // GL rows go bottom-up
            int dst = y * w * 3;
            for (int x = 0; x < w; x++) {
                out[dst++] = b.get(src);
                out[dst++] = b.get(src + 1);
                out[dst++] = b.get(src + 2);
                src += 4;
            }
        }
        size[0] = w; size[1] = h;
        return out;
    }

    /** The picture, fitted and centred in the view (as PreviewView FIT_CENTER). */
    private void drawPreview(int rot, int dw, int dh) {
        int vw = viewW, vh = viewH;
        if (vw <= 0 || vh <= 0) return;
        GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, 0);
        GLES20.glViewport(0, 0, vw, vh);
        GLES20.glClearColor(0, 0, 0, 1);
        GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT);
        float s = Math.min(vw / (float) dw, vh / (float) dh);
        float rw = dw * s, rh = dh * s, x0 = (vw - rw) / 2, y0 = (vh - rh) / 2;
        float l = 2 * x0 / vw - 1, r = 2 * (x0 + rw) / vw - 1, t = 1 - 2 * y0 / vh, b = 1 - 2 * (y0 + rh) / vh;
        draw(floats(new float[] { l, t, l, b, r, t, r, b }), floats(quadSt(rot)), GLES20.GL_TRIANGLE_STRIP, 4);
    }
}
