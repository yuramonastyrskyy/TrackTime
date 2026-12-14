package io.github.yuramonastyrskyy.tracktime;

import android.os.Bundle;
import android.webkit.WebView;

import androidx.activity.OnBackPressedCallback;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(TrackCameraPlugin.class);
        registerPlugin(TrackBoardPlugin.class);
        registerPlugin(TrackAudioPlugin.class);
        super.onCreate(savedInstanceState);
        // Back (gesture or button) takes one step back in the web app, like its
        // own "‹" links (js/backNav.js, window.ttBack). Only on the main screen,
        // or with a web app too old to answer, does back leave TrackTime.
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                WebView web = bridge == null ? null : bridge.getWebView();
                if (web == null) { leave(); return; }
                web.evaluateJavascript(
                    "(function(){try{return !!(window.ttBack&&window.ttBack())}catch(e){return false}})()",
                    (answer) -> { if (!"true".equals(answer)) leave(); });
            }

            private void leave() {
                setEnabled(false);
                getOnBackPressedDispatcher().onBackPressed();
                setEnabled(true);
            }
        });
    }
}
