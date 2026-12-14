package io.github.yuramonastyrskyy.tracktime;

import android.content.Context;
import android.content.Intent;
import android.media.AudioDeviceCallback;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import com.getcapacitor.Plugin;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

/**
 * Where the voice goes, for the main page's Speaker strip (js/devicesView.js):
 * the page finds this as window.TrackTimeAudio.
 *
 * output() is JSON {type, name, volume}: type "bt" (a Bluetooth speaker or
 * headset), "wired", "usb" or "phone"; name the device's name ("JBL Flip 5");
 * volume the media volume 0..1. setVolume(0..1) sets the media volume (the
 * phone's volume buttons). bluetoothSettings() opens Android's Bluetooth page
 * to pair or connect a speaker. When an output comes or goes the page hears
 * window.__ttAudio(output) (a dropped speaker during a ride).
 *
 * Plain @JavascriptInterface methods, like TrackBoardPlugin. Bump VERSION
 * when this interface changes.
 */
@CapacitorPlugin(name = "TrackAudio")
public class TrackAudioPlugin extends Plugin {

    static final int VERSION = 1;
    private AudioManager am;
    private final Handler main = new Handler(Looper.getMainLooper());

    @Override
    public void load() {
        am = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
        if (am != null) am.registerAudioDeviceCallback(devices, main);
        getBridge().getWebView().addJavascriptInterface(new Api(), "TrackTimeAudio");
    }

    @Override
    protected void handleOnDestroy() {
        if (am != null) am.unregisterAudioDeviceCallback(devices);
    }

    private final AudioDeviceCallback devices = new AudioDeviceCallback() {
        @Override
        public void onAudioDevicesAdded(AudioDeviceInfo[] added) { push(); }

        @Override
        public void onAudioDevicesRemoved(AudioDeviceInfo[] removed) { push(); }
    };

    private void push() {
        final String js = "window.__ttAudio && window.__ttAudio(" + output() + ")";
        WebView wv = getBridge().getWebView();
        wv.post(() -> wv.evaluateJavascript(js, null));
    }

    private static boolean isBluetooth(int t) {
        return t == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP || t == 26 /* TYPE_BLE_HEADSET */ || t == 27 /* TYPE_BLE_SPEAKER */
            || t == 30 /* TYPE_BLE_BROADCAST */;
    }

    private static boolean isWired(int t) {
        return t == AudioDeviceInfo.TYPE_WIRED_HEADSET || t == AudioDeviceInfo.TYPE_WIRED_HEADPHONES || t == AudioDeviceInfo.TYPE_LINE_ANALOG;
    }

    private static boolean isUsb(int t) {
        return t == AudioDeviceInfo.TYPE_USB_DEVICE || t == AudioDeviceInfo.TYPE_USB_HEADSET || t == AudioDeviceInfo.TYPE_USB_ACCESSORY;
    }

    /** Media goes to the newest external output: Bluetooth, then wired/USB, else the phone. */
    private String output() {
        String type = "phone", name = "";
        float vol = 1f;
        try {
            if (am != null) {
                AudioDeviceInfo bt = null, wired = null, usb = null;
                for (AudioDeviceInfo d : am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)) {
                    int t = d.getType();
                    if (bt == null && isBluetooth(t)) bt = d;
                    else if (wired == null && isWired(t)) wired = d;
                    else if (usb == null && isUsb(t)) usb = d;
                }
                AudioDeviceInfo pick = bt != null ? bt : wired != null ? wired : usb;
                if (pick != null) {
                    type = pick == bt ? "bt" : pick == wired ? "wired" : "usb";
                    CharSequence n = pick.getProductName();
                    name = n == null ? "" : n.toString();
                }
                int max = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
                vol = max > 0 ? am.getStreamVolume(AudioManager.STREAM_MUSIC) / (float) max : 1f;
            }
        } catch (Exception ignored) { }
        try {
            JSONObject o = new JSONObject();
            o.put("type", type);
            o.put("name", name);
            o.put("volume", vol);
            return o.toString();
        } catch (Exception e) {
            return "{\"type\":\"phone\"}";
        }
    }

    class Api {
        @JavascriptInterface
        public int version() { return VERSION; }

        @JavascriptInterface
        public String output() { return TrackAudioPlugin.this.output(); }

        @JavascriptInterface
        public void setVolume(float v) {
            if (am == null) return;
            int max = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
            int idx = Math.round(Math.max(0f, Math.min(1f, v)) * max);
            try { am.setStreamVolume(AudioManager.STREAM_MUSIC, idx, 0); } catch (Exception ignored) { }
        }

        @JavascriptInterface
        public void bluetoothSettings() {
            main.post(() -> {
                try {
                    Intent i = new Intent(Settings.ACTION_BLUETOOTH_SETTINGS);
                    i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    getContext().startActivity(i);
                } catch (Exception ignored) { }
            });
        }
    }
}
