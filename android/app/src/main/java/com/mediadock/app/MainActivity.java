package com.mediadock.app;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(MediaDockStoragePlugin.class);
        registerPlugin(MediaDockBackgroundPlaybackPlugin.class);
        registerPlugin(MediaDockDisplayPlugin.class);
        registerPlugin(MediaDockProjectorPlugin.class);
        registerPlugin(MediaDockTransferPlugin.class);
        super.onCreate(savedInstanceState);
        getBridge()
            .getWebView()
            .getSettings()
            .setMediaPlaybackRequiresUserGesture(false);
    }
}
