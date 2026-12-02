package com.mediadock.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.Build;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "MediaDockBackgroundPlayback")
public class MediaDockBackgroundPlaybackPlugin extends Plugin {
    private BroadcastReceiver mediaActionReceiver;

    @Override
    public void load() {
        mediaActionReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                JSObject event = new JSObject();
                event.put(
                    "action",
                    intent.getStringExtra(
                        MediaDockBackgroundPlaybackService.EXTRA_ACTION
                    )
                );
                event.put(
                    "positionSeconds",
                    intent.getDoubleExtra(
                        MediaDockBackgroundPlaybackService.EXTRA_POSITION_SECONDS,
                        0
                    )
                );
                notifyListeners("mediaAction", event);
            }
        };
        IntentFilter filter = new IntentFilter(
            MediaDockBackgroundPlaybackService.ACTION_MEDIA_CONTROL
        );
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            getContext().registerReceiver(
                mediaActionReceiver,
                filter,
                Context.RECEIVER_NOT_EXPORTED
            );
        } else {
            getContext().registerReceiver(mediaActionReceiver, filter);
        }
    }

    @PluginMethod
    public void updatePlayback(PluginCall call) {
        boolean playing = Boolean.TRUE.equals(call.getBoolean("isPlaying"));
        if (!playing && !MediaDockBackgroundPlaybackService.isRunning()) {
            call.resolve();
            return;
        }
        Intent intent = new Intent(
            getContext(),
            MediaDockBackgroundPlaybackService.class
        )
            .setAction(MediaDockBackgroundPlaybackService.ACTION_UPDATE)
            .putExtra("title", call.getString("title"))
            .putExtra("artist", call.getString("artist"))
            .putExtra("artworkUrl", call.getString("artworkUrl"))
            .putExtra("positionSeconds", numberOrZero(call, "positionSeconds"))
            .putExtra("durationSeconds", numberOrZero(call, "durationSeconds"))
            .putExtra("isPlaying", playing)
            .putExtra(
                "canSkipPrevious",
                Boolean.TRUE.equals(call.getBoolean("canSkipPrevious"))
            )
            .putExtra(
                "canSkipNext",
                Boolean.TRUE.equals(call.getBoolean("canSkipNext"))
            );
        try {
            if (MediaDockBackgroundPlaybackService.isRunning()) {
                getContext().startService(intent);
            } else {
                ContextCompat.startForegroundService(getContext(), intent);
            }
            call.resolve();
        } catch (Exception error) {
            call.reject("Could not start Android background playback controls.", error);
        }
    }

    @PluginMethod
    public void stopPlayback(PluginCall call) {
        Intent intent = new Intent(
            getContext(),
            MediaDockBackgroundPlaybackService.class
        );
        getContext().stopService(intent);
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        if (mediaActionReceiver != null) {
            getContext().unregisterReceiver(mediaActionReceiver);
            mediaActionReceiver = null;
        }
        super.handleOnDestroy();
    }

    private double numberOrZero(PluginCall call, String key) {
        Double value = call.getDouble(key);
        return value == null || !Double.isFinite(value) ? 0 : value;
    }
}
