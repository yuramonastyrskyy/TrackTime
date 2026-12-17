package io.github.yuramonastyrskyy.tracktime;

import android.Manifest;
import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCallback;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattDescriptor;
import android.bluetooth.BluetoothGattService;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothProfile;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanFilter;
import android.bluetooth.le.ScanResult;
import android.bluetooth.le.ScanSettings;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.os.ParcelUuid;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

import com.getcapacitor.Plugin;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.UUID;

/**
 * The LED time board over Bluetooth LE, for the app (its web view has no Web
 * Bluetooth). The page finds this as window.TrackTimeBoard; js/board.js uses
 * it instead of navigator.bluetooth when it is there.
 *
 * connect() asks for the Bluetooth permission if needed, scans for the board's
 * service (firmware: board/time_board/time_board.ino) and connects to the
 * first board found. write(text) sends the text to show. When the link drops
 * it reconnects by itself until disconnect(). State changes are pushed to the
 * page as window.__ttBoard({state, name, detail, info}).
 *
 * Firmware updates (VERSION 2): on connect it asks for a big MTU, subscribes to
 * the board's update characteristic and reads its version ("fw 3 mtu 517",
 * the info above; empty for older firmware). updWrite(base64, withResponse)
 * writes one update packet; the page hears window.__ttBoardUpd({wrote}) when it
 * went out and __ttBoardUpd({note}) for each notification. The protocol itself
 * lives in js/boardFw.js.
 *
 * Every write waits for the board's reply; the round trip (how long the text
 * took to get through the Bluetooth link) is pushed to the page as
 * window.__ttBoardSent({text, ms}) (VERSION 3). The board shows the text as
 * soon as it arrives, so the reply adds no delay to what riders see.
 *
 * Plain @JavascriptInterface methods, like TrackCameraPlugin. Bump VERSION
 * when this interface changes.
 */
@SuppressLint("MissingPermission")
@CapacitorPlugin(name = "TrackBoard", requestCodes = { TrackBoardPlugin.PERM_CODE })
public class TrackBoardPlugin extends Plugin {

    static final int VERSION = 3;
    static final int PERM_CODE = 7102;
    static final UUID SERVICE = UUID.fromString("7a1e0001-5c2b-4d8e-9f00-7472616b7469");
    static final UUID TEXT = UUID.fromString("7a1e0002-5c2b-4d8e-9f00-7472616b7469");
    static final UUID UPDATE = UUID.fromString("7a1e0003-5c2b-4d8e-9f00-7472616b7469");
    static final UUID CCCD = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb");
    private static final long SCAN_MS = 15000;
    /** Most bytes in one write: BluetoothGatt throws on more (Android 13+). js/boardFw.js MAX_WRITE. */
    static final int MAX_WRITE = 512;

    private final Handler main = new Handler(Looper.getMainLooper());
    private BluetoothLeScanner scanner;
    private BluetoothDevice device;
    private BluetoothGatt gatt;
    private BluetoothGattCharacteristic ch, updCh;
    private boolean wanted = false, scanning = false, writing = false, writingUpd = false;
    private String next = null;
    private String sentText = null;   // the write waiting for the board's reply
    private long sentAt = 0;          // ...and when it went out (elapsedRealtime ms)
    private byte[] nextUpd = null;
    private boolean nextUpdResp = false;
    private String state = "off", name = "", detail = "", info = "";
    private int retry = 0;

    @Override
    public void load() {
        getBridge().getWebView().addJavascriptInterface(new Api(), "TrackTimeBoard");
    }

    // ---------- permission ----------

    private String[] perms() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            return new String[] { Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT };
        }
        return new String[] { Manifest.permission.ACCESS_FINE_LOCATION };
    }

    private boolean hasPerms() {
        for (String p : perms()) {
            if (ContextCompat.checkSelfPermission(getContext(), p) != PackageManager.PERMISSION_GRANTED) return false;
        }
        return true;
    }

    @Override
    protected void handleRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        if (requestCode != PERM_CODE) return;
        main.post(() -> {
            if (!wanted) return;
            if (hasPerms()) startScan();
            else { wanted = false; setState("off", "Bluetooth permission was not given. Allow Nearby devices for TrackTime in Android settings."); }
        });
    }

    // ---------- state to the page ----------

    private void setState(String s, String d) {
        state = s;
        detail = d == null ? "" : d;
        String json;
        try {
            JSONObject o = new JSONObject();
            o.put("state", state);
            o.put("name", name);
            o.put("detail", detail);
            o.put("info", info);
            json = o.toString();
        } catch (Exception e) { json = "{\"state\":\"" + state + "\"}"; }
        js("window.__ttBoard && window.__ttBoard(" + json + ")");
    }

    private void js(String code) {
        WebView wv = getBridge().getWebView();
        wv.post(() -> wv.evaluateJavascript(code, null));
    }

    private void toUpd(String key, Object value) {
        try {
            JSONObject o = new JSONObject();
            o.put(key, value);
            js("window.__ttBoardUpd && window.__ttBoardUpd(" + o + ")");
        } catch (Exception ignored) { }
    }

    // ---------- scan + connect (all on the main thread) ----------

    private void connect() {
        wanted = true;
        retry = 0;
        if (!hasPerms()) {
            setState("connecting", "Asking for Bluetooth permission…");
            ActivityCompat.requestPermissions(getActivity(), perms(), PERM_CODE);
            return;
        }
        startScan();
    }

    private void startScan() {
        BluetoothManager bm = (BluetoothManager) getContext().getSystemService(Context.BLUETOOTH_SERVICE);
        BluetoothAdapter adapter = bm == null ? null : bm.getAdapter();
        if (adapter == null || !adapter.isEnabled()) {
            wanted = false;
            setState("off", "Bluetooth is off. Turn it on and tap Connect again.");
            return;
        }
        closeGatt();
        scanner = adapter.getBluetoothLeScanner();
        if (scanner == null) { wanted = false; setState("off", "Bluetooth isn't ready. Try again."); return; }
        ScanFilter filter = new ScanFilter.Builder().setServiceUuid(new ParcelUuid(SERVICE)).build();
        ScanSettings settings = new ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build();
        try {
            scanner.startScan(Collections.singletonList(filter), settings, scanCb);
        } catch (Exception e) {
            wanted = false;
            setState("off", "Could not scan: " + e.getMessage());
            return;
        }
        scanning = true;
        setState("connecting", "Looking for the board…");
        main.postDelayed(scanTimeout, SCAN_MS);
    }

    private final Runnable scanTimeout = () -> {
        if (!scanning) return;
        stopScan();
        wanted = false;
        setState("off", "No board found. Is it switched on and near the phone?");
    };

    private void stopScan() {
        main.removeCallbacks(scanTimeout);
        if (scanning && scanner != null) {
            try { scanner.stopScan(scanCb); } catch (Exception ignored) { }
        }
        scanning = false;
    }

    private final ScanCallback scanCb = new ScanCallback() {
        @Override
        public void onScanResult(int callbackType, ScanResult result) {
            main.post(() -> {
                if (!scanning) return;
                stopScan();
                device = result.getDevice();
                String n = device.getName();
                name = n == null ? "TrackTime Board" : n;
                openGatt(false);
            });
        }

        @Override
        public void onScanFailed(int errorCode) {
            main.post(() -> { scanning = false; wanted = false; setState("off", "Scan failed (" + errorCode + "). Try again."); });
        }
    };

    private void openGatt(boolean auto) {
        if (device == null) return;
        setState("connecting", auto ? "Reconnecting…" : "Connecting…");
        gatt = device.connectGatt(getContext(), auto, gattCb, BluetoothDevice.TRANSPORT_LE);
    }

    private void closeGatt() {
        ch = null;
        updCh = null;
        info = "";
        writing = false;
        sentText = null;
        next = null;
        if (writingUpd || nextUpd != null) toUpd("wrote", false);
        writingUpd = false;
        nextUpd = null;
        if (gatt != null) {
            try { gatt.disconnect(); } catch (Exception ignored) { }
            try { gatt.close(); } catch (Exception ignored) { }
            gatt = null;
        }
    }

    private final BluetoothGattCallback gattCb = new BluetoothGattCallback() {
        @Override
        public void onConnectionStateChange(BluetoothGatt g, int status, int newState) {
            main.post(() -> {
                if (g != gatt) { g.close(); return; }
                if (newState == BluetoothProfile.STATE_CONNECTED) {
                    // Big packets for firmware updates; services after the answer.
                    if (!g.requestMtu(517)) g.discoverServices();
                } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                    closeGatt();
                    if (!wanted) { setState("off", ""); return; }
                    long wait = Math.min(15000, 1000L << Math.min(retry++, 4));
                    setState("lost", "Lost the board. Reconnecting…");
                    main.postDelayed(() -> { if (wanted && gatt == null) openGatt(true); }, wait);
                }
            });
        }

        @Override
        public void onMtuChanged(BluetoothGatt g, int mtu, int status) {
            main.post(() -> { if (g == gatt) g.discoverServices(); });
        }

        @Override
        public void onServicesDiscovered(BluetoothGatt g, int status) {
            main.post(() -> {
                if (g != gatt) return;
                BluetoothGattService svc = g.getService(SERVICE);
                ch = svc == null ? null : svc.getCharacteristic(TEXT);
                if (ch == null) {
                    wanted = false;
                    closeGatt();
                    setState("off", "That device isn't a TrackTime board.");
                    return;
                }
                retry = 0;
                // Short connection interval while the link is up, so a lap time
                // goes out at once. The board asks for a slow link itself while
                // no time can come (QUIET_RADIO in the firmware). Asked a moment
                // later, so it doesn't get in the way of the setup reads below.
                main.postDelayed(() -> {
                    if (g != gatt) return;
                    try { g.requestConnectionPriority(BluetoothGatt.CONNECTION_PRIORITY_HIGH); } catch (Exception ignored) { }
                }, 2000);
                updCh = svc.getCharacteristic(UPDATE);
                if (updCh == null || !subscribe(g)) { updCh = null; setState("on", ""); }
                // else: on once the board's version is read (onDescriptorWrite -> read)
            });
        }

        @Override
        public void onDescriptorWrite(BluetoothGatt g, BluetoothGattDescriptor d, int status) {
            main.post(() -> {
                if (g != gatt || updCh == null) return;
                if (!g.readCharacteristic(updCh)) setState("on", "");
            });
        }

        @Override
        public void onCharacteristicRead(BluetoothGatt g, BluetoothGattCharacteristic c, byte[] value, int status) {
            gotInfo(g, value, status);
        }

        @Override
        @SuppressWarnings("deprecation")
        public void onCharacteristicRead(BluetoothGatt g, BluetoothGattCharacteristic c, int status) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) return; // the one above
            gotInfo(g, c.getValue(), status);
        }

        private void gotInfo(BluetoothGatt g, byte[] value, int status) {
            final String text = status == BluetoothGatt.GATT_SUCCESS && value != null ? new String(value, StandardCharsets.UTF_8) : "";
            main.post(() -> {
                if (g != gatt) return;
                info = text;
                setState("on", "");
            });
        }

        @Override
        public void onCharacteristicChanged(BluetoothGatt g, BluetoothGattCharacteristic c, byte[] value) {
            note(value);
        }

        @Override
        @SuppressWarnings("deprecation")
        public void onCharacteristicChanged(BluetoothGatt g, BluetoothGattCharacteristic c) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) return; // the one above
            note(c.getValue());
        }

        private void note(byte[] value) {
            final String text = value == null ? "" : new String(value, StandardCharsets.UTF_8);
            main.post(() -> toUpd("note", text));
        }

        @Override
        public void onCharacteristicWrite(BluetoothGatt g, BluetoothGattCharacteristic c, int status) {
            final long ms = SystemClock.elapsedRealtime() - sentAt;
            main.post(() -> {
                writing = false;
                if (sentText != null && status == BluetoothGatt.GATT_SUCCESS) sent(sentText, ms);
                sentText = null;
                if (writingUpd) { writingUpd = false; toUpd("wrote", status == BluetoothGatt.GATT_SUCCESS); }
                if (nextUpd != null) { byte[] d = nextUpd; nextUpd = null; updWrite(d, nextUpdResp); return; }
                if (next != null) { String n = next; next = null; write(n); }
            });
        }
    };

    /** Turns on the update characteristic's notifications. */
    @SuppressWarnings("deprecation")
    private boolean subscribe(BluetoothGatt g) {
        if (!g.setCharacteristicNotification(updCh, true)) return false;
        BluetoothGattDescriptor d = updCh.getDescriptor(CCCD);
        if (d == null) return false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return g.writeDescriptor(d, BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE) == 0;
        }
        d.setValue(BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE);
        return g.writeDescriptor(d);
    }

    /** One firmware update packet; the page waits for {wrote} before the next. */
    @SuppressWarnings("deprecation")
    private void updWrite(byte[] data, boolean withResponse) {
        if (updCh == null || gatt == null) { toUpd("wrote", false); return; }
        if (writing) { nextUpd = data; nextUpdResp = withResponse; return; }
        // Android 13+ throws (it doesn't just return false) on a packet over
        // MAX_WRITE bytes; that crashed the app when updates sent 514.
        if (data.length > MAX_WRITE) { toUpd("wrote", false); return; }
        int type = withResponse ? BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT : BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE;
        boolean ok;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                ok = gatt.writeCharacteristic(updCh, data, type) == 0;
            } else {
                updCh.setWriteType(type);
                updCh.setValue(data);
                ok = gatt.writeCharacteristic(updCh);
            }
        } catch (RuntimeException e) { toUpd("wrote", false); return; }
        if (ok) { writing = true; writingUpd = true; updTries = 0; return; }
        // The stack is busy (it has a short queue): try again in a moment, for up to a second.
        if (++updTries > 100) { updTries = 0; toUpd("wrote", false); return; }
        main.postDelayed(() -> { if (!writing) updWrite(data, withResponse); else { nextUpd = data; nextUpdResp = withResponse; } }, 10);
    }
    private int updTries = 0;

    @SuppressWarnings("deprecation")
    private void write(String text) {
        if (ch == null || gatt == null) return;
        if (writing) { next = text; return; }
        byte[] data = text.getBytes(StandardCharsets.UTF_8);
        if (data.length > MAX_WRITE) return; // Android 13+ would throw
        boolean ok;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                ok = gatt.writeCharacteristic(ch, data, BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT) == 0;
            } else {
                ch.setWriteType(BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT);
                ch.setValue(data);
                ok = gatt.writeCharacteristic(ch);
            }
        } catch (RuntimeException e) { return; }
        writing = ok;
        if (ok) { sentText = text; sentAt = SystemClock.elapsedRealtime(); }
        if (!ok) next = text; // try again after the next write callback or reconnect
    }

    /** Tells the page how long a write took to reach the board and come back. */
    private void sent(String text, long ms) {
        String json;
        try {
            JSONObject o = new JSONObject();
            o.put("text", text);
            o.put("ms", ms);
            json = o.toString();
        } catch (Exception e) { return; }
        final String js = "window.__ttBoardSent && window.__ttBoardSent(" + json + ")";
        WebView wv = getBridge().getWebView();
        wv.post(() -> wv.evaluateJavascript(js, null));
    }

    private void disconnect() {
        wanted = false;
        stopScan();
        closeGatt();
        device = null;
        setState("off", "");
    }

    @Override
    protected void handleOnDestroy() {
        main.post(this::disconnect);
    }

    // ---------- the page's interface ----------

    class Api {
        @JavascriptInterface
        public int version() { return VERSION; }

        @JavascriptInterface
        public String state() {
            try {
                JSONObject o = new JSONObject();
                o.put("state", state);
                o.put("name", name);
                o.put("detail", detail);
                o.put("info", info);
                return o.toString();
            } catch (Exception e) { return "{\"state\":\"off\"}"; }
        }

        @JavascriptInterface
        public void updWrite(String base64, boolean withResponse) {
            final byte[] d;
            try { d = Base64.decode(base64 == null ? "" : base64, Base64.DEFAULT); } catch (Exception e) { toUpd("wrote", false); return; }
            main.post(() -> TrackBoardPlugin.this.updWrite(d, withResponse));
        }

        @JavascriptInterface
        public void connect() { main.post(TrackBoardPlugin.this::connect); }

        @JavascriptInterface
        public void disconnect() { main.post(TrackBoardPlugin.this::disconnect); }

        @JavascriptInterface
        public void write(String text) {
            final String t = text == null ? "" : text;
            main.post(() -> TrackBoardPlugin.this.write(t));
        }
    }
}
