package com.mediadock.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.IBinder;

import java.util.ArrayList;

public class MediaDockBackgroundPlaybackService extends Service {
    static final String ACTION_UPDATE =
        "com.mediadock.app.action.UPDATE_BACKGROUND_PLAYBACK";
    static final String ACTION_COMMAND =
        "com.mediadock.app.action.BACKGROUND_PLAYBACK_COMMAND";
    static final String ACTION_MEDIA_CONTROL =
        "com.mediadock.app.action.BACKGROUND_MEDIA_CONTROL";
    static final String EXTRA_ACTION = "mediaAction";
    static final String EXTRA_POSITION_SECONDS = "positionSeconds";

    private static final String CHANNEL_ID = "media-playback";
    private static final int NOTIFICATION_ID = 42;
    private static volatile MediaDockBackgroundPlaybackService instance;

    private MediaSession mediaSession;
    private NotificationManager notificationManager;
    private String title = "MediaDock";
    private String artist = "";
    private String artworkUrl = "";
    private double positionSeconds;
    private double durationSeconds;
    private boolean playing;
    private boolean canSkipPrevious;
    private boolean canSkipNext;
    private boolean foreground;

    static boolean isRunning() {
        return instance != null;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
        notificationManager =
            (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        createNotificationChannel();
        mediaSession = new MediaSession(this, "MediaDock");
        mediaSession.setFlags(
            MediaSession.FLAG_HANDLES_MEDIA_BUTTONS
                | MediaSession.FLAG_HANDLES_TRANSPORT_CONTROLS
        );
        mediaSession.setCallback(new MediaSession.Callback() {
            @Override
            public void onPlay() {
                dispatchAction("play", positionSeconds);
            }

            @Override
            public void onPause() {
                dispatchAction("pause", positionSeconds);
            }

            @Override
            public void onStop() {
                dispatchAction("stop", positionSeconds);
            }

            @Override
            public void onSeekTo(long position) {
                dispatchAction("seekTo", position / 1000.0);
            }

            @Override
            public void onSkipToPrevious() {
                dispatchAction("previous", positionSeconds);
            }

            @Override
            public void onSkipToNext() {
                dispatchAction("next", positionSeconds);
            }
        });
        mediaSession.setSessionActivity(createContentIntent());
        mediaSession.setActive(true);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) return START_NOT_STICKY;
        String action = intent.getAction();
        if (ACTION_COMMAND.equals(action)) {
            handleCommand(intent.getStringExtra(EXTRA_ACTION));
            return START_NOT_STICKY;
        }
        if ("stop".equals(action)) {
            stopForeground(STOP_FOREGROUND_REMOVE);
            stopSelf();
            return START_NOT_STICKY;
        }

        title = valueOrDefault(intent.getStringExtra("title"), "MediaDock");
        artist = valueOrDefault(intent.getStringExtra("artist"), "");
        artworkUrl = valueOrDefault(intent.getStringExtra("artworkUrl"), "");
        positionSeconds = Math.max(0, intent.getDoubleExtra("positionSeconds", 0));
        durationSeconds = Math.max(0, intent.getDoubleExtra("durationSeconds", 0));
        playing = intent.getBooleanExtra("isPlaying", false);
        canSkipPrevious = intent.getBooleanExtra("canSkipPrevious", false);
        canSkipNext = intent.getBooleanExtra("canSkipNext", false);

        updateMediaSession();
        Notification notification = buildNotification();
        if (!foreground) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(
                    NOTIFICATION_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
                );
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
            foreground = true;
        } else {
            notificationManager.notify(NOTIFICATION_ID, notification);
        }
        return START_NOT_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onDestroy() {
        if (mediaSession != null) {
            mediaSession.setActive(false);
            mediaSession.release();
            mediaSession = null;
        }
        instance = null;
        super.onDestroy();
    }

    private void updateMediaSession() {
        if (mediaSession == null) return;
        MediaMetadata.Builder metadata = new MediaMetadata.Builder()
            .putString(MediaMetadata.METADATA_KEY_TITLE, title)
            .putString(MediaMetadata.METADATA_KEY_ARTIST, artist)
            .putString(MediaMetadata.METADATA_KEY_ALBUM, "MediaDock")
            .putLong(
                MediaMetadata.METADATA_KEY_DURATION,
                (long) (durationSeconds * 1000)
            );
        if (!artworkUrl.isEmpty()) {
            metadata.putString(MediaMetadata.METADATA_KEY_ART_URI, artworkUrl);
        }
        mediaSession.setMetadata(metadata.build());

        long actions = PlaybackState.ACTION_PLAY
            | PlaybackState.ACTION_PAUSE
            | PlaybackState.ACTION_PLAY_PAUSE
            | PlaybackState.ACTION_STOP
            | PlaybackState.ACTION_SEEK_TO;
        if (canSkipPrevious) actions |= PlaybackState.ACTION_SKIP_TO_PREVIOUS;
        if (canSkipNext) actions |= PlaybackState.ACTION_SKIP_TO_NEXT;
        PlaybackState state = new PlaybackState.Builder()
            .setActions(actions)
            .setState(
                playing ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED,
                (long) (positionSeconds * 1000),
                playing ? 1f : 0f
            )
            .build();
        mediaSession.setPlaybackState(state);
    }

    private Notification buildNotification() {
        ArrayList<Notification.Action> actions = new ArrayList<>();
        ArrayList<Integer> compactIndexes = new ArrayList<>();
        if (canSkipPrevious) {
            actions.add(createAction(
                android.R.drawable.ic_media_previous,
                "Previous",
                "previous"
            ));
            compactIndexes.add(actions.size() - 1);
        }
        actions.add(createAction(
            playing ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play,
            playing ? "Pause" : "Play",
            playing ? "pause" : "play"
        ));
        compactIndexes.add(actions.size() - 1);
        if (canSkipNext) {
            actions.add(createAction(
                android.R.drawable.ic_media_next,
                "Next",
                "next"
            ));
            compactIndexes.add(actions.size() - 1);
        }

        int[] compact = new int[compactIndexes.size()];
        for (int index = 0; index < compactIndexes.size(); index++) {
            compact[index] = compactIndexes.get(index);
        }
        Notification.MediaStyle style = new Notification.MediaStyle()
            .setMediaSession(mediaSession.getSessionToken())
            .setShowActionsInCompactView(compact);
        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? new Notification.Builder(this, CHANNEL_ID)
            : new Notification.Builder(this);
        builder
            .setSmallIcon(android.R.drawable.ic_media_play)
            .setContentTitle(title)
            .setContentText(artist.isEmpty() ? "MediaDock" : artist)
            .setContentIntent(createContentIntent())
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setCategory(Notification.CATEGORY_TRANSPORT)
            .setOnlyAlertOnce(true)
            .setOngoing(playing)
            .setStyle(style);
        for (Notification.Action action : actions) builder.addAction(action);
        return builder.build();
    }

    private Notification.Action createAction(int icon, String label, String action) {
        Intent intent = new Intent(this, MediaDockBackgroundPlaybackService.class)
            .setAction(ACTION_COMMAND)
            .putExtra(EXTRA_ACTION, action);
        PendingIntent pendingIntent = PendingIntent.getService(
            this,
            action.hashCode(),
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
        return new Notification.Action.Builder(icon, label, pendingIntent).build();
    }

    private PendingIntent createContentIntent() {
        Intent intent = new Intent(this, MainActivity.class)
            .setAction(Intent.ACTION_MAIN)
            .addCategory(Intent.CATEGORY_LAUNCHER)
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        return PendingIntent.getActivity(
            this,
            0,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
    }

    private void handleCommand(String action) {
        if (action == null) return;
        switch (action) {
            case "play":
                playing = true;
                break;
            case "pause":
                playing = false;
                break;
            case "stop":
                dispatchAction(action, positionSeconds);
                stopForeground(STOP_FOREGROUND_REMOVE);
                stopSelf();
                return;
            case "previous":
                dispatchAction(action, positionSeconds);
                return;
            case "next":
                dispatchAction(action, positionSeconds);
                return;
            default:
                return;
        }
        updateMediaSession();
        notificationManager.notify(NOTIFICATION_ID, buildNotification());
        dispatchAction(action, positionSeconds);
    }

    private void dispatchAction(String action, double position) {
        Intent intent = new Intent(ACTION_MEDIA_CONTROL)
            .setPackage(getPackageName())
            .putExtra(EXTRA_ACTION, action)
            .putExtra(EXTRA_POSITION_SECONDS, position);
        sendBroadcast(intent);
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationChannel channel = new NotificationChannel(
            CHANNEL_ID,
            getString(R.string.media_playback_notification_channel),
            NotificationManager.IMPORTANCE_LOW
        );
        channel.setDescription(
            getString(R.string.media_playback_notification_description)
        );
        notificationManager.createNotificationChannel(channel);
    }

    private String valueOrDefault(String value, String fallback) {
        return value == null || value.trim().isEmpty() ? fallback : value;
    }
}
