package com.mediadock.app;

import android.app.Activity;
import android.content.pm.ActivityInfo;
import android.os.Build;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "MediaDockDisplay")
public class MediaDockDisplayPlugin extends Plugin {
    private int previousRequestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED;
    private boolean orientationLocked;

    @PluginMethod
    public void setImmersiveMode(PluginCall call) {
        Boolean enabled = call.getBoolean("enabled");
        if (enabled == null) {
            call.reject("The immersive mode state is required.");
            return;
        }

        Activity activity = getActivity();
        if (activity == null) {
            call.reject("The MediaDock activity is unavailable.");
            return;
        }

        activity.runOnUiThread(() -> {
            Window window = activity.getWindow();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                WindowInsetsController controller = window.getInsetsController();
                if (controller != null) {
                    if (enabled) {
                        controller.hide(
                            WindowInsets.Type.statusBars()
                                | WindowInsets.Type.navigationBars()
                        );
                        controller.setSystemBarsBehavior(
                            WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                        );
                    } else {
                        controller.show(
                            WindowInsets.Type.statusBars()
                                | WindowInsets.Type.navigationBars()
                        );
                    }
                }
            } else {
                View decorView = window.getDecorView();
                if (enabled) {
                    decorView.setSystemUiVisibility(
                        View.SYSTEM_UI_FLAG_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                            | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                            | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                            | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                    );
                } else {
                    decorView.setSystemUiVisibility(View.SYSTEM_UI_FLAG_VISIBLE);
                }
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void setOrientationLock(PluginCall call) {
        Boolean locked = call.getBoolean("locked");
        if (locked == null) {
            call.reject("The orientation lock state is required.");
            return;
        }

        Activity activity = getActivity();
        if (activity == null) {
            call.reject("The MediaDock activity is unavailable.");
            return;
        }

        activity.runOnUiThread(() -> {
            if (locked) {
                if (!orientationLocked) {
                    previousRequestedOrientation =
                        activity.getRequestedOrientation();
                }
                activity.setRequestedOrientation(
                    ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                );
                orientationLocked = true;
            } else if (orientationLocked) {
                activity.setRequestedOrientation(previousRequestedOrientation);
                orientationLocked = false;
            }
            call.resolve();
        });
    }

    @Override
    protected void handleOnDestroy() {
        Activity activity = getActivity();
        if (activity != null && !activity.isFinishing()) {
            activity.runOnUiThread(() -> {
                if (orientationLocked) {
                    activity.setRequestedOrientation(previousRequestedOrientation);
                    orientationLocked = false;
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    WindowInsetsController controller =
                        activity.getWindow().getInsetsController();
                    if (controller != null) {
                        controller.show(
                            WindowInsets.Type.statusBars()
                                | WindowInsets.Type.navigationBars()
                        );
                    }
                } else {
                    activity.getWindow()
                        .getDecorView()
                        .setSystemUiVisibility(View.SYSTEM_UI_FLAG_VISIBLE);
                }
            });
        }
        super.handleOnDestroy();
    }
}
