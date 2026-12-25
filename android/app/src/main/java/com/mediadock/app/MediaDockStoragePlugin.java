package com.mediadock.app;

import android.Manifest;
import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.ContentUris;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.media.MediaMetadataRetriever;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Base64;
import android.util.Log;
import android.util.Size;
import android.webkit.MimeTypeMap;

import androidx.activity.result.ActivityResult;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.IntentSenderRequest;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.content.FileProvider;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.IOException;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;
import java.util.function.LongConsumer;
import java.util.regex.Pattern;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@CapacitorPlugin(
    name = "MediaDockStorage",
    permissions = {
        @Permission(
            alias = "legacyStorage",
            strings = { Manifest.permission.WRITE_EXTERNAL_STORAGE }
        ),
        @Permission(
            alias = "legacyMediaRead",
            strings = { Manifest.permission.READ_EXTERNAL_STORAGE }
        ),
        @Permission(
            alias = "mediaAudio",
            strings = { Manifest.permission.READ_MEDIA_AUDIO }
        ),
        @Permission(
            alias = "mediaVideo",
            strings = { Manifest.permission.READ_MEDIA_VIDEO }
        ),
        @Permission(
            alias = "selectedVideo",
            strings = { Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED }
        ),
        @Permission(
            alias = "postNotifications",
            strings = { Manifest.permission.POST_NOTIFICATIONS }
        )
    }
)
public class MediaDockStoragePlugin extends Plugin {
    private static final String TAG = "MediaDockStorage";
    private static final String UPDATE_DOWNLOAD_CHANNEL_ID = "app_update_downloads";
    private static final int UPDATE_DOWNLOAD_NOTIFICATION_ID = 0x4D44001;
    private static final Pattern MEDIA_ID_PATTERN = Pattern.compile("^(audio|video):(\\d+)$");
    private final ExecutorService ioExecutor = Executors.newSingleThreadExecutor();
    private boolean initialSharedTextConsumed;
    private ActivityResultLauncher<IntentSenderRequest> mediaActionLauncher;
    private PluginCall pendingMediaActionCall;
    private DeviceMediaAction pendingMediaAction;

    @Override
    public void load() {
        mediaActionLauncher = getBridge().registerForActivityResult(
            new ActivityResultContracts.StartIntentSenderForResult(),
            this::handleMediaActionApproval
        );
    }

    @PluginMethod
    public void readClipboardText(PluginCall call) {
        try {
            ClipboardManager clipboard = (ClipboardManager) getContext()
                .getSystemService(Context.CLIPBOARD_SERVICE);
            String text = "";
            if (clipboard != null && clipboard.hasPrimaryClip()) {
                ClipData clip = clipboard.getPrimaryClip();
                if (clip != null && clip.getItemCount() > 0) {
                    CharSequence itemText = clip.getItemAt(0).coerceToText(getContext());
                    if (itemText != null) text = itemText.toString();
                }
            }
            JSObject result = new JSObject();
            result.put("text", text);
            call.resolve(result);
        } catch (Exception error) {
            call.reject("Could not read clipboard text.", error);
        }
    }

    @PluginMethod
    public void getInitialSharedText(PluginCall call) {
        String text = "";
        if (!initialSharedTextConsumed) {
            initialSharedTextConsumed = true;
            String sharedText = extractSharedText(getActivity().getIntent());
            if (sharedText != null) text = sharedText;
        }
        JSObject result = new JSObject();
        result.put("text", text);
        call.resolve(result);
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        String text = extractSharedText(intent);
        if (text == null) return;

        initialSharedTextConsumed = true;
        JSObject result = new JSObject();
        result.put("text", text);
        notifyListeners("sharedText", result, true);
    }

    private String extractSharedText(Intent intent) {
        if (intent == null || !Intent.ACTION_SEND.equals(intent.getAction())) return null;
        String type = intent.getType();
        if (type != null && !type.startsWith("text/")) return null;

        CharSequence text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
        if (text == null && intent.getClipData() != null
            && intent.getClipData().getItemCount() > 0) {
            text = intent.getClipData().getItemAt(0).coerceToText(getContext());
        }
        if (text == null) return null;
        String value = text.toString().trim();
        return value.isEmpty() ? null : value;
    }

    @PluginMethod
    public void requestLegacyStoragePermission(PluginCall call) {
        if (Build.VERSION.SDK_INT > Build.VERSION_CODES.P
            || getPermissionState("legacyStorage") == PermissionState.GRANTED) {
            resolvePermission(call, true);
            return;
        }
        requestPermissionForAlias("legacyStorage", call, "storagePermissionResult");
    }

    @PluginMethod
    public void requestDeviceMediaPermissions(PluginCall call) {
        if (hasAudioMediaPermission() && hasVideoMediaPermission()) {
            resolveDeviceMediaAccess(call);
            return;
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            String[] aliases = Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE
                ? new String[] { "mediaAudio", "mediaVideo", "selectedVideo" }
                : new String[] { "mediaAudio", "mediaVideo" };
            requestPermissionForAliases(aliases, call, "deviceMediaPermissionResult");
            return;
        }
        requestPermissionForAlias(
            "legacyMediaRead",
            call,
            "deviceMediaPermissionResult"
        );
    }

    @PluginMethod
    public void checkDeviceMediaPermissions(PluginCall call) {
        resolveDeviceMediaAccess(call);
    }

    @PluginMethod
    public void requestDownloadNotificationPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU
            || getPermissionState("postNotifications") == PermissionState.GRANTED) {
            resolveNotificationPermission(call);
            return;
        }

        SharedPreferences preferences = getContext().getSharedPreferences(
            TAG,
            Context.MODE_PRIVATE
        );
        if (preferences.getBoolean("notification_permission_requested", false)) {
            resolveNotificationPermission(call);
            return;
        }
        preferences.edit().putBoolean("notification_permission_requested", true).apply();
        requestPermissionForAlias(
            "postNotifications",
            call,
            "downloadNotificationPermissionResult"
        );
    }

    @PermissionCallback
    private void downloadNotificationPermissionResult(PluginCall call) {
        resolveNotificationPermission(call);
    }

    private void resolveNotificationPermission(PluginCall call) {
        boolean granted = Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU
            || getPermissionState("postNotifications") == PermissionState.GRANTED;
        NotificationManager manager = (NotificationManager) getContext().getSystemService(
            Context.NOTIFICATION_SERVICE
        );
        if (manager != null && !manager.areNotificationsEnabled()) {
            granted = false;
        }
        JSObject result = new JSObject();
        result.put("granted", granted);
        call.resolve(result);
    }

    @PermissionCallback
    private void deviceMediaPermissionResult(PluginCall call) {
        resolveDeviceMediaAccess(call);
    }

    private void resolveDeviceMediaAccess(PluginCall call) {
        boolean audioGranted = hasAudioMediaPermission();
        boolean fullVideoGranted = hasFullVideoMediaPermission();
        boolean selectedVideoGranted = hasSelectedVideoPermission();
        boolean videoGranted = fullVideoGranted || selectedVideoGranted;
        JSObject result = new JSObject();
        result.put("granted", audioGranted || videoGranted);
        result.put("audioGranted", audioGranted);
        result.put("videoGranted", videoGranted);
        result.put("videoSelectedOnly", selectedVideoGranted && !fullVideoGranted);
        call.resolve(result);
    }

    private boolean hasAudioMediaPermission() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return getPermissionState("mediaAudio") == PermissionState.GRANTED;
        }
        return getPermissionState("legacyMediaRead") == PermissionState.GRANTED;
    }

    private boolean hasFullVideoMediaPermission() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return getPermissionState("mediaVideo") == PermissionState.GRANTED;
        }
        return getPermissionState("legacyMediaRead") == PermissionState.GRANTED;
    }

    private boolean hasSelectedVideoPermission() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE
            && getPermissionState("selectedVideo") == PermissionState.GRANTED;
    }

    @PluginMethod
    public void listDeviceMedia(PluginCall call) {
        String kind = call.getString("kind", "all");
        Integer offsetValue = call.getInt("offset", 0);
        Integer limitValue = call.getInt("limit", 30);
        String sort = call.getString("sort", "newest");
        int offset = offsetValue == null ? 0 : offsetValue;
        int limit = limitValue == null ? 30 : limitValue;
        if (!kind.equals("all") && !kind.equals("audio") && !kind.equals("video")) {
            call.reject("Choose audio, video, or all device media.");
            return;
        }
        if (offset < 0 || limit < 1 || limit > 100) {
            call.reject("The device media page is invalid.");
            return;
        }
        if (!sort.equals("newest") && !sort.equals("oldest")
            && !sort.equals("largest") && !sort.equals("smallest")
            && !sort.equals("name-asc") && !sort.equals("name-desc")) {
            call.reject("Choose a supported device media sort order.");
            return;
        }

        boolean includeAudio = (kind.equals("all") || kind.equals("audio"))
            && hasAudioMediaPermission();
        boolean includeVideo = (kind.equals("all") || kind.equals("video"))
            && hasVideoMediaPermission();
        if ((kind.equals("audio") && !includeAudio)
            || (kind.equals("video") && !includeVideo)
            || (!includeAudio && !includeVideo)) {
            call.reject("Allow MediaDock access to the selected device media.");
            return;
        }

        ioExecutor.execute(() -> {
            try {
                List<DeviceMediaRow> rows = new ArrayList<>();
                boolean hasMore = false;
                if (includeVideo) {
                    DeviceMediaPage page = queryDeviceMedia("video", offset, limit, sort);
                    rows.addAll(page.rows);
                    hasMore = page.hasMore;
                }
                if (includeAudio) {
                    DeviceMediaPage page = queryDeviceMedia("audio", offset, limit, sort);
                    rows.addAll(page.rows);
                    hasMore = hasMore || page.hasMore;
                }
                if (kind.equals("all")) {
                    Collections.sort(
                        rows,
                        Comparator.comparingLong((DeviceMediaRow row) -> row.dateAdded).reversed()
                    );
                }
                JSArray items = new JSArray();
                for (DeviceMediaRow row : rows) {
                    items.put(row.value);
                }
                JSObject result = new JSObject();
                result.put("items", items);
                result.put("nextOffset", offset + limit);
                result.put("hasMore", hasMore);
                call.resolve(result);
            } catch (Exception error) {
                String message = error.getMessage();
                call.reject(
                    message == null
                        ? "Could not read the device media library."
                        : message
                );
            }
        });
    }

    @PluginMethod
    public void shareDeviceMedia(PluginCall call) {
        Uri mediaUri;
        try {
            mediaUri = deviceMediaUri(call.getString("mediaId"));
        } catch (IllegalArgumentException error) {
            call.reject(error.getMessage());
            return;
        }

        String mimeType = getContext().getContentResolver().getType(mediaUri);
        Intent shareIntent = new Intent(Intent.ACTION_SEND);
        shareIntent.setType(mimeType == null ? "*/*" : mimeType);
        shareIntent.putExtra(Intent.EXTRA_STREAM, mediaUri);
        shareIntent.setClipData(ClipData.newUri(
            getContext().getContentResolver(),
            "MediaDock media",
            mediaUri
        ));
        shareIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        try {
            getActivity().startActivity(Intent.createChooser(shareIntent, "Share media"));
            call.resolve();
        } catch (Exception error) {
            call.reject("Android could not open the media sharing options.", error);
        }
    }

    @PluginMethod
    public void deleteDeviceMedia(PluginCall call) {
        submitDeviceMediaAction(
            call,
            new DeviceMediaAction(
                "delete",
                call.getString("mediaId"),
                null,
                null
            )
        );
    }

    @PluginMethod
    public void renameDeviceMedia(PluginCall call) {
        String filename = call.getString("filename");
        try {
            validateMediaFilename(filename);
        } catch (IllegalArgumentException error) {
            call.reject(error.getMessage());
            return;
        }
        submitDeviceMediaAction(
            call,
            new DeviceMediaAction(
                "rename",
                call.getString("mediaId"),
                filename,
                null
            )
        );
    }

    @PluginMethod
    public void moveDeviceMedia(PluginCall call) {
        String relativePath = call.getString("relativePath");
        try {
            validateMediaRelativePath(relativePath);
        } catch (IllegalArgumentException error) {
            call.reject(error.getMessage());
            return;
        }
        submitDeviceMediaAction(
            call,
            new DeviceMediaAction(
                "move",
                call.getString("mediaId"),
                null,
                relativePath
            )
        );
    }

    @PluginMethod
    public void copyDeviceMedia(PluginCall call) {
        String filename = call.getString("filename");
        String relativePath = call.getString("relativePath");
        try {
            validateMediaFilename(filename);
            validateMediaRelativePath(relativePath);
        } catch (IllegalArgumentException error) {
            call.reject(error.getMessage());
            return;
        }
        submitDeviceMediaAction(
            call,
            new DeviceMediaAction(
                "copy",
                call.getString("mediaId"),
                filename,
                relativePath
            )
        );
    }

    private void submitDeviceMediaAction(PluginCall call, DeviceMediaAction action) {
        try {
            deviceMediaUri(action.mediaId);
        } catch (IllegalArgumentException error) {
            call.reject(error.getMessage());
            return;
        }
        ioExecutor.execute(() -> executeDeviceMediaAction(call, action));
    }

    private void executeDeviceMediaAction(PluginCall call, DeviceMediaAction action) {
        try {
            Uri source = deviceMediaUri(action.mediaId);
            ContentResolver resolver = getContext().getContentResolver();
            JSObject result = new JSObject();
            switch (action.operation) {
                case "delete": {
                    int deleted = resolver.delete(source, null, null);
                    if (deleted == 0 && mediaUriExists(source)) {
                        requestMediaActionApproval(call, action, null);
                        return;
                    }
                    result.put("deleted", true);
                    break;
                }
                case "rename": {
                    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
                        File sourceFile = legacyMediaFile(source);
                        File renamedFile = new File(sourceFile.getParentFile(), action.filename);
                        if (!sourceFile.renameTo(renamedFile)) {
                            throw new IOException("Android could not rename this media file.");
                        }
                        scanMediaFile(renamedFile);
                        result.put("updated", true);
                        break;
                    }
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.MediaColumns.DISPLAY_NAME, action.filename);
                    int updated = resolver.update(source, values, null, null);
                    if (updated == 0 && mediaUriExists(source)) {
                        requestMediaActionApproval(call, action, null);
                        return;
                    }
                    if (updated == 0) {
                        throw new java.io.FileNotFoundException(
                            "This media file is no longer available."
                        );
                    }
                    result.put("updated", true);
                    break;
                }
                case "move": {
                    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
                        File sourceFile = legacyMediaFile(source);
                        File destinationDirectory =
                            Environment.getExternalStoragePublicDirectory(action.relativePath);
                        if (!destinationDirectory.exists() && !destinationDirectory.mkdirs()) {
                            throw new IOException("Android could not create the destination folder.");
                        }
                        File movedFile = new File(
                            destinationDirectory,
                            sourceFile.getName()
                        );
                        if (movedFile.exists() || !sourceFile.renameTo(movedFile)) {
                            throw new IOException("Android could not move this media file.");
                        }
                        scanMediaFile(movedFile);
                        result.put("updated", true);
                        break;
                    }
                    ContentValues values = new ContentValues();
                    values.put(
                        MediaStore.MediaColumns.RELATIVE_PATH,
                        ensureTrailingSlash(action.relativePath)
                    );
                    int updated = resolver.update(source, values, null, null);
                    if (updated == 0 && mediaUriExists(source)) {
                        requestMediaActionApproval(call, action, null);
                        return;
                    }
                    if (updated == 0) {
                        throw new java.io.FileNotFoundException(
                            "This media file is no longer available."
                        );
                    }
                    result.put("updated", true);
                    break;
                }
                case "copy":
                    copyDeviceMediaFile(source, action);
                    result.put("copied", true);
                    break;
                default:
                    throw new IllegalArgumentException("Unsupported device media action.");
            }
            call.resolve(result);
        } catch (SecurityException error) {
            requestMediaActionApproval(call, action, error);
        } catch (Exception error) {
            String message = error.getMessage();
            call.reject(
                message == null ? "Could not update this device media file." : message,
                error
            );
        }
    }

    private void requestMediaActionApproval(
        PluginCall call,
        DeviceMediaAction action,
        SecurityException securityError
    ) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            call.reject("Android did not allow MediaDock to change this file.");
            return;
        }

        try {
            android.content.IntentSender intentSender = null;
            if (securityError instanceof android.app.RecoverableSecurityException) {
                intentSender = ((android.app.RecoverableSecurityException) securityError)
                    .getUserAction()
                    .getActionIntent()
                    .getIntentSender();
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                Uri mediaUri = deviceMediaUri(action.mediaId);
                PendingIntent permission = "delete".equals(action.operation)
                    ? MediaStore.createDeleteRequest(
                        getContext().getContentResolver(),
                        Collections.singletonList(mediaUri)
                    )
                    : MediaStore.createWriteRequest(
                        getContext().getContentResolver(),
                        Collections.singletonList(mediaUri)
                    );
                intentSender = permission.getIntentSender();
            }

            if (intentSender == null || mediaActionLauncher == null) {
                call.reject(
                    "Android requires permission to change this file. Allow the request and try again."
                );
                return;
            }
            final android.content.IntentSender approvalIntent = intentSender;
            getActivity().runOnUiThread(() -> {
                pendingMediaActionCall = call;
                pendingMediaAction = action;
                saveCall(call);
                mediaActionLauncher.launch(
                    new IntentSenderRequest.Builder(approvalIntent).build()
                );
            });
        } catch (Exception error) {
            call.reject("Could not request Android permission to change this file.", error);
        }
    }

    private void handleMediaActionApproval(ActivityResult result) {
        PluginCall call = pendingMediaActionCall;
        DeviceMediaAction action = pendingMediaAction;
        pendingMediaActionCall = null;
        pendingMediaAction = null;
        if (call == null || action == null) return;
        if (result.getResultCode() != Activity.RESULT_OK) {
            call.reject("Permission to change the media file was not granted.");
            return;
        }
        ioExecutor.execute(() -> executeDeviceMediaAction(call, action));
    }

    private boolean mediaUriExists(Uri mediaUri) throws Exception {
        try (Cursor cursor = getContext().getContentResolver().query(
            mediaUri,
            new String[] { MediaStore.MediaColumns._ID },
            null,
            null,
            null
        )) {
            return cursor != null && cursor.moveToFirst();
        }
    }

    private void copyDeviceMediaFile(Uri source, DeviceMediaAction action)
        throws Exception {
        ContentResolver resolver = getContext().getContentResolver();
        String mimeType = resolver.getType(source);
        String filename = uniqueCopyFilename(
            action.filename,
            action.relativePath,
            action.mediaId.startsWith("video:")
                ? MediaStore.Video.Media.EXTERNAL_CONTENT_URI
                : MediaStore.Audio.Media.EXTERNAL_CONTENT_URI
        );
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            Uri collection = action.mediaId.startsWith("video:")
                ? MediaStore.Video.Media.EXTERNAL_CONTENT_URI
                : MediaStore.Audio.Media.EXTERNAL_CONTENT_URI;
            ContentValues values = new ContentValues();
            values.put(MediaStore.MediaColumns.DISPLAY_NAME, filename);
            values.put(MediaStore.MediaColumns.MIME_TYPE, mimeType);
            values.put(
                MediaStore.MediaColumns.RELATIVE_PATH,
                ensureTrailingSlash(action.relativePath)
            );
            values.put(MediaStore.MediaColumns.IS_PENDING, 1);
            Uri destination = resolver.insert(collection, values);
            if (destination == null) {
                throw new IOException("Android could not create the copied media file.");
            }
            try {
                copyMediaStream(source, destination);
                ContentValues ready = new ContentValues();
                ready.put(MediaStore.MediaColumns.IS_PENDING, 0);
                resolver.update(destination, ready, null, null);
            } catch (Exception error) {
                resolver.delete(destination, null, null);
                throw error;
            }
            return;
        }

        File directory = Environment.getExternalStoragePublicDirectory(
            action.relativePath
        );
        if (!directory.exists() && !directory.mkdirs()) {
            throw new IOException("Android could not create the destination folder.");
        }
        File destination = new File(directory, filename);
        try (InputStream input = resolver.openInputStream(source);
             OutputStream output = new FileOutputStream(destination)) {
            if (input == null) throw new IOException("The source media file could not be opened.");
            copyStream(input, output);
        }
        MediaScannerConnection.scanFile(
            getContext(),
            new String[] { destination.getAbsolutePath() },
            new String[] { mimeType },
            null
        );
    }

    private void copyMediaStream(Uri source, Uri destination) throws Exception {
        InputStream input = getContext().getContentResolver().openInputStream(source);
        OutputStream output = getContext().getContentResolver().openOutputStream(destination);
        if (input == null || output == null) {
            if (input != null) input.close();
            if (output != null) output.close();
            throw new IOException("Android could not open the media file for copying.");
        }
        try (InputStream sourceStream = input; OutputStream destinationStream = output) {
            copyStream(sourceStream, destinationStream);
        }
    }

    private static void copyStream(InputStream input, OutputStream output)
        throws IOException {
        byte[] buffer = new byte[64 * 1024];
        int count;
        while ((count = input.read(buffer)) != -1) {
            output.write(buffer, 0, count);
        }
        output.flush();
    }

    private String uniqueCopyFilename(String filename, String relativePath, Uri collection)
        throws Exception {
        String base = filename;
        String extension = "";
        int dot = filename.lastIndexOf('.');
        if (dot > 0) {
            base = filename.substring(0, dot);
            extension = filename.substring(dot);
        }
        String candidate = filename;
        int suffix = 2;
        while (
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                ? mediaFilenameExists(candidate, relativePath, collection)
                : new File(
                    Environment.getExternalStoragePublicDirectory(relativePath),
                    candidate
                ).exists()
        ) {
            candidate = base + " (" + suffix + ")" + extension;
            suffix++;
        }
        return candidate;
    }

    private File legacyMediaFile(Uri mediaUri) throws Exception {
        try (Cursor cursor = getContext().getContentResolver().query(
            mediaUri,
            new String[] { MediaStore.MediaColumns.DATA },
            null,
            null,
            null
        )) {
            if (cursor == null || !cursor.moveToFirst()) {
                throw new java.io.FileNotFoundException(
                    "This media file is no longer available."
                );
            }
            String path = cursor.getString(
                cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.DATA)
            );
            if (path == null || path.isEmpty()) {
                throw new java.io.FileNotFoundException(
                    "Android could not locate this media file."
                );
            }
            return new File(path);
        }
    }

    private void scanMediaFile(File file) {
        MediaScannerConnection.scanFile(
            getContext(),
            new String[] { file.getAbsolutePath() },
            null,
            null
        );
    }

    private boolean mediaFilenameExists(
        String filename,
        String relativePath,
        Uri collection
    ) throws Exception {
        String[] projection = { MediaStore.MediaColumns._ID };
        String selection = MediaStore.MediaColumns.DISPLAY_NAME + "=? AND "
            + MediaStore.MediaColumns.RELATIVE_PATH + "=?";
        try (Cursor cursor = getContext().getContentResolver().query(
            collection,
            projection,
            selection,
            new String[] { filename, ensureTrailingSlash(relativePath) },
            null
        )) {
            return cursor != null && cursor.moveToFirst();
        }
    }

    private Uri deviceMediaUri(String mediaId) {
        if (mediaId == null) {
            throw new IllegalArgumentException("Choose a device media file first.");
        }
        java.util.regex.Matcher matcher = MEDIA_ID_PATTERN.matcher(mediaId);
        if (!matcher.matches()) {
            throw new IllegalArgumentException("This device media file is invalid.");
        }
        Uri collection = "video".equals(matcher.group(1))
            ? MediaStore.Video.Media.EXTERNAL_CONTENT_URI
            : MediaStore.Audio.Media.EXTERNAL_CONTENT_URI;
        return ContentUris.withAppendedId(collection, Long.parseLong(matcher.group(2)));
    }

    private static void validateMediaFilename(String filename) {
        if (filename == null || filename.trim().isEmpty()
            || filename.contains("/") || filename.contains("\\")
            || filename.equals(".") || filename.equals("..")
            || filename.length() > 240) {
            throw new IllegalArgumentException("Enter a valid file name.");
        }
    }

    private static void validateMediaRelativePath(String relativePath) {
        if (relativePath == null || relativePath.trim().isEmpty()
            || relativePath.startsWith("/") || relativePath.contains("\\")
            || relativePath.contains("..")) {
            throw new IllegalArgumentException("Choose a valid destination folder.");
        }
        for (String segment : relativePath.split("/")) {
            if (!segment.isEmpty()
                && !segment.matches("[A-Za-z0-9 _().-]{1,80}")) {
                throw new IllegalArgumentException("Choose a valid destination folder.");
            }
        }
    }

    private static class DeviceMediaAction {
        final String operation;
        final String mediaId;
        final String filename;
        final String relativePath;

        DeviceMediaAction(
            String operation,
            String mediaId,
            String filename,
            String relativePath
        ) {
            this.operation = operation;
            this.mediaId = mediaId;
            this.filename = filename;
            this.relativePath = relativePath;
        }
    }

    private boolean hasVideoMediaPermission() {
        return hasFullVideoMediaPermission() || hasSelectedVideoPermission();
    }

    private DeviceMediaPage queryDeviceMedia(String kind, int offset, int limit, String sort)
        throws Exception {
        boolean video = kind.equals("video");
        Uri collection = video
            ? MediaStore.Video.Media.EXTERNAL_CONTENT_URI
            : MediaStore.Audio.Media.EXTERNAL_CONTENT_URI;
        String[] baseProjection = video
            ? new String[] {
                MediaStore.MediaColumns._ID,
                MediaStore.MediaColumns.DISPLAY_NAME,
                MediaStore.MediaColumns.TITLE,
                MediaStore.MediaColumns.MIME_TYPE,
                MediaStore.MediaColumns.DURATION,
                MediaStore.MediaColumns.SIZE,
                MediaStore.MediaColumns.DATE_ADDED
            }
            : new String[] {
                MediaStore.MediaColumns._ID,
                MediaStore.MediaColumns.DISPLAY_NAME,
                MediaStore.MediaColumns.TITLE,
                MediaStore.MediaColumns.MIME_TYPE,
                MediaStore.MediaColumns.DURATION,
                MediaStore.MediaColumns.SIZE,
                MediaStore.MediaColumns.DATE_ADDED,
                MediaStore.Audio.AudioColumns.ARTIST,
                MediaStore.Audio.AudioColumns.ALBUM_ID
            };
        String[] projection = baseProjection;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            projection = new String[baseProjection.length + 1];
            System.arraycopy(baseProjection, 0, projection, 0, baseProjection.length);
            projection[baseProjection.length] = MediaStore.MediaColumns.RELATIVE_PATH;
        }
        Cursor cursor = queryMediaCursor(collection, projection, offset, limit + 1, sort);
        if (cursor == null) {
            throw new IllegalStateException("Android could not read device media.");
        }

        List<DeviceMediaRow> rows = new ArrayList<>();
        boolean hasMore;
        try (Cursor mediaCursor = cursor) {
            int count = 0;
            hasMore = mediaCursor.getCount() > limit;
            while (mediaCursor.moveToNext() && count < limit) {
                long id = cursorLong(mediaCursor, MediaStore.MediaColumns._ID);
                String filename = cursorString(
                    mediaCursor,
                    MediaStore.MediaColumns.DISPLAY_NAME,
                    "media-" + id
                );
                String title = cursorString(
                    mediaCursor,
                    MediaStore.MediaColumns.TITLE,
                    filename
                );
                String relativePath = cursorString(
                    mediaCursor,
                    MediaStore.MediaColumns.RELATIVE_PATH,
                    ""
                );
                String mimeType = cursorString(
                    mediaCursor,
                    MediaStore.MediaColumns.MIME_TYPE,
                    video ? "video/*" : "audio/*"
                );
                long durationMs = cursorLong(
                    mediaCursor,
                    MediaStore.MediaColumns.DURATION
                );
                long sizeBytes = cursorLong(mediaCursor, MediaStore.MediaColumns.SIZE);
                long dateAdded = cursorLong(
                    mediaCursor,
                    MediaStore.MediaColumns.DATE_ADDED
                ) * 1000L;
                long albumId = video
                    ? -1
                    : cursorLong(mediaCursor, MediaStore.Audio.AudioColumns.ALBUM_ID);
                Uri mediaUri = ContentUris.withAppendedId(collection, id);

                JSObject item = new JSObject();
                item.put("id", kind + ":" + id);
                item.put("kind", kind);
                item.put("title", title);
                item.put(
                    "creator",
                    video
                        ? "On this device"
                        : cursorString(
                            mediaCursor,
                            MediaStore.Audio.AudioColumns.ARTIST,
                            "Unknown artist"
                        )
                );
                item.put("filename", filename);
                item.put("relativePath", relativePath);
                item.put("uri", mediaUri.toString());
                item.put(
                    "thumbnailUrl",
                    getMediaThumbnail(mediaUri, kind, id, albumId)
                );
                item.put("mimeType", mimeType);
                item.put("durationSec", Math.max(0, durationMs / 1000L));
                item.put("sizeBytes", Math.max(0, sizeBytes));
                item.put("dateAdded", dateAdded);
                rows.add(new DeviceMediaRow(item, dateAdded));
                count++;
            }
        }
        return new DeviceMediaPage(rows, hasMore);
    }

    private Cursor queryMediaCursor(
        Uri collection,
        String[] projection,
        int offset,
        int limit,
        String sort
    ) {
        ContentResolver resolver = getContext().getContentResolver();
        String sortColumn;
        String sortDirection;
        switch (sort) {
            case "oldest":
                sortColumn = MediaStore.MediaColumns.DATE_ADDED;
                sortDirection = "ASC";
                break;
            case "largest":
                sortColumn = MediaStore.MediaColumns.SIZE;
                sortDirection = "DESC";
                break;
            case "smallest":
                sortColumn = MediaStore.MediaColumns.SIZE;
                sortDirection = "ASC";
                break;
            case "name-asc":
                sortColumn = MediaStore.MediaColumns.TITLE + " COLLATE LOCALIZED";
                sortDirection = "ASC";
                break;
            case "name-desc":
                sortColumn = MediaStore.MediaColumns.TITLE + " COLLATE LOCALIZED";
                sortDirection = "DESC";
                break;
            case "newest":
            default:
                sortColumn = MediaStore.MediaColumns.DATE_ADDED;
                sortDirection = "DESC";
                break;
        }
        String sortOrder = sortColumn + " " + sortDirection;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Bundle queryArgs = new Bundle();
            queryArgs.putString(
                ContentResolver.QUERY_ARG_SQL_SORT_ORDER,
                sortOrder
            );
            queryArgs.putInt(ContentResolver.QUERY_ARG_LIMIT, limit);
            queryArgs.putInt(ContentResolver.QUERY_ARG_OFFSET, offset);
            return resolver.query(collection, projection, queryArgs, null);
        }
        String pagedSortOrder = sortOrder + " LIMIT " + limit + " OFFSET " + offset;
        return resolver.query(collection, projection, null, null, pagedSortOrder);
    }

    private static String cursorString(Cursor cursor, String column, String fallback) {
        int index = cursor.getColumnIndex(column);
        if (index < 0 || cursor.isNull(index)) return fallback;
        String value = cursor.getString(index);
        return value == null || value.trim().isEmpty() ? fallback : value;
    }

    private static long cursorLong(Cursor cursor, String column) {
        int index = cursor.getColumnIndex(column);
        return index < 0 || cursor.isNull(index) ? 0 : cursor.getLong(index);
    }

    private String getMediaThumbnail(Uri mediaUri, String kind, long mediaId, long albumId) {
        Bitmap bitmap = null;
        try {
            if (kind.equals("video")) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    bitmap = getContext().getContentResolver().loadThumbnail(
                        mediaUri,
                        new Size(640, 360),
                        null
                    );
                } else {
                    bitmap = MediaStore.Video.Thumbnails.getThumbnail(
                        getContext().getContentResolver(),
                        mediaId,
                        MediaStore.Video.Thumbnails.MINI_KIND,
                        null
                    );
                }
            } else {
                if (albumId >= 0) {
                    Uri albumArtUri = ContentUris.withAppendedId(
                        Uri.parse("content://media/external/audio/albumart"),
                        albumId
                    );
                    try {
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                            bitmap = getContext().getContentResolver().loadThumbnail(
                                albumArtUri,
                                new Size(400, 400),
                                null
                            );
                        } else {
                            bitmap = decodeAudioThumbnail(albumArtUri);
                        }
                    } catch (Exception ignored) {
                        bitmap = null;
                    }
                }
                if (bitmap == null) {
                    bitmap = getEmbeddedAudioThumbnail(mediaUri);
                }
            }
            if (bitmap == null) return "";
            ByteArrayOutputStream output = new ByteArrayOutputStream();
            bitmap.compress(Bitmap.CompressFormat.JPEG, 86, output);
            return "data:image/jpeg;base64,"
                + Base64.encodeToString(output.toByteArray(), Base64.NO_WRAP);
        } catch (Exception error) {
            Log.w(TAG, "Could not load a device media thumbnail.", error);
            return "";
        } finally {
            if (bitmap != null) bitmap.recycle();
        }
    }

    private Bitmap getEmbeddedAudioThumbnail(Uri mediaUri) throws Exception {
        MediaMetadataRetriever retriever = new MediaMetadataRetriever();
        try {
            retriever.setDataSource(getContext(), mediaUri);
            byte[] picture = retriever.getEmbeddedPicture();
            if (picture == null || picture.length == 0) return null;

            BitmapFactory.Options bounds = new BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(picture, 0, picture.length, bounds);
            int sampleSize = 1;
            while (
                bounds.outWidth / sampleSize > 480
                    || bounds.outHeight / sampleSize > 480
            ) {
                sampleSize *= 2;
            }
            BitmapFactory.Options options = new BitmapFactory.Options();
            options.inSampleSize = sampleSize;
            return BitmapFactory.decodeByteArray(
                picture,
                0,
                picture.length,
                options
            );
        } finally {
            retriever.release();
        }
    }

    private Bitmap decodeAudioThumbnail(Uri albumArtUri) throws Exception {
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        try (InputStream input = getContext().getContentResolver().openInputStream(albumArtUri)) {
            if (input == null) return null;
            BitmapFactory.decodeStream(input, null, bounds);
        }
        int sampleSize = 1;
        while (bounds.outWidth / sampleSize > 480 || bounds.outHeight / sampleSize > 480) {
            sampleSize *= 2;
        }
        BitmapFactory.Options options = new BitmapFactory.Options();
        options.inSampleSize = sampleSize;
        try (InputStream input = getContext().getContentResolver().openInputStream(albumArtUri)) {
            return input == null ? null : BitmapFactory.decodeStream(input, null, options);
        }
    }

    private static class DeviceMediaRow {
        final JSObject value;
        final long dateAdded;

        DeviceMediaRow(JSObject value, long dateAdded) {
            this.value = value;
            this.dateAdded = dateAdded;
        }
    }

    private static class DeviceMediaPage {
        final List<DeviceMediaRow> rows;
        final boolean hasMore;

        DeviceMediaPage(List<DeviceMediaRow> rows, boolean hasMore) {
            this.rows = rows;
            this.hasMore = hasMore;
        }
    }

    @PermissionCallback
    private void storagePermissionResult(PluginCall call) {
        boolean granted = Build.VERSION.SDK_INT > Build.VERSION_CODES.P
            || getPermissionState("legacyStorage") == PermissionState.GRANTED;
        if (!granted) {
            call.reject("Allow MediaDock storage access to save downloads.");
            return;
        }
        if (call.getString("url") == null) {
            resolvePermission(call, true);
            return;
        }
        download(
            call,
            call.getString("url"),
            call.getString("filename"),
            call.getString("relativeDirectory"),
            Boolean.TRUE.equals(call.getBoolean("appUpdate"))
        );
    }

    @PluginMethod
    public void downloadToDownloads(PluginCall call) {
        String url = call.getString("url");
        String filename = call.getString("filename");
        String relativeDirectory = call.getString("relativeDirectory");
        boolean appUpdate = Boolean.TRUE.equals(call.getBoolean("appUpdate"));
        try {
            validateUrl(url);
            validateFilename(filename);
            validateDirectory(relativeDirectory);
        } catch (IllegalArgumentException error) {
            call.reject(error.getMessage());
            return;
        }

        if (Build.VERSION.SDK_INT <= Build.VERSION_CODES.P
            && getPermissionState("legacyStorage") != PermissionState.GRANTED) {
            requestPermissionForAlias("legacyStorage", call, "downloadPermissionResult");
            return;
        }
        download(call, url, filename, relativeDirectory, appUpdate);
    }

    @PermissionCallback
    private void downloadPermissionResult(PluginCall call) {
        if (getPermissionState("legacyStorage") != PermissionState.GRANTED) {
            call.reject("Allow MediaDock storage access to save downloads.");
            return;
        }
        download(
            call,
            call.getString("url"),
            call.getString("filename"),
            call.getString("relativeDirectory"),
            Boolean.TRUE.equals(call.getBoolean("appUpdate"))
        );
    }

    private void resolvePermission(PluginCall call, boolean granted) {
        JSObject result = new JSObject();
        result.put("granted", granted);
        call.resolve(result);
    }

    @PluginMethod
    public void deleteFromDownloads(PluginCall call) {
        String relativePath = call.getString("relativePath");
        try {
            validateRelativePath(relativePath);
        } catch (IllegalArgumentException error) {
            call.reject(error.getMessage());
            return;
        }

        if (Build.VERSION.SDK_INT <= Build.VERSION_CODES.P
            && getPermissionState("legacyStorage") != PermissionState.GRANTED) {
            requestPermissionForAlias("legacyStorage", call, "deletePermissionResult");
            return;
        }
        delete(call, relativePath);
    }

    @PluginMethod
    public void getDownloadUri(PluginCall call) {
        String relativePath = call.getString("relativePath");
        try {
            validateRelativePath(relativePath);
        } catch (IllegalArgumentException error) {
            call.reject(error.getMessage());
            return;
        }
        ioExecutor.execute(() -> {
            try {
                JSObject result = new JSObject();
                result.put("uri", findDownloadUri(relativePath).toString());
                call.resolve(result);
            } catch (Exception error) {
                String message = error.getMessage();
                call.reject(message == null ? "Could not open the saved MediaDock file." : message);
            }
        });
    }

    @PluginMethod
    public void installDownloadedApk(PluginCall call) {
        String relativePath = call.getString("relativePath");
        try {
            validateRelativePath(relativePath);
            if (relativePath == null || !relativePath.toLowerCase().endsWith(".apk")) {
                throw new IllegalArgumentException("The update file must be an APK.");
            }
        } catch (IllegalArgumentException error) {
            call.reject(error.getMessage());
            return;
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            && !getContext().getPackageManager().canRequestPackageInstalls()) {
            try {
                Intent settingsIntent = new Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + getContext().getPackageName())
                );
                settingsIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(settingsIntent);
                JSObject result = new JSObject();
                result.put("started", false);
                call.resolve(result);
            } catch (Exception error) {
                call.reject("Could not open Android install permission settings.", error);
            }
            return;
        }

        ioExecutor.execute(() -> {
            try {
                Uri apkUri = findDownloadUri(relativePath);
                if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
                    apkUri = FileProvider.getUriForFile(
                        getContext(),
                        getContext().getPackageName() + ".fileprovider",
                        new File(apkUri.getPath())
                    );
                }

                Intent installIntent = new Intent(Intent.ACTION_VIEW);
                installIntent.setDataAndType(
                    apkUri,
                    "application/vnd.android.package-archive"
                );
                installIntent.addFlags(
                    Intent.FLAG_ACTIVITY_NEW_TASK
                        | Intent.FLAG_GRANT_READ_URI_PERMISSION
                );
                getActivity().runOnUiThread(() -> {
                    try {
                        getActivity().startActivity(installIntent);
                        JSObject result = new JSObject();
                        result.put("started", true);
                        call.resolve(result);
                    } catch (Exception error) {
                        call.reject("Could not start the Android package installer.", error);
                    }
                });
            } catch (Exception error) {
                call.reject("Could not open the downloaded app update.", error);
            }
        });
    }

    @PermissionCallback
    private void deletePermissionResult(PluginCall call) {
        if (getPermissionState("legacyStorage") != PermissionState.GRANTED) {
            call.reject("Allow MediaDock storage access to remove this download.");
            return;
        }
        delete(call, call.getString("relativePath"));
    }

    @Override
    protected void handleOnDestroy() {
        ioExecutor.shutdown();
        super.handleOnDestroy();
    }

    private void download(
        PluginCall call,
        String url,
        String filename,
        String relativeDirectory,
        boolean appUpdate
    ) {
        if (appUpdate) {
            postUpdateDownloadNotification(filename, 0, -1, false, false);
        }
        ioExecutor.execute(() -> {
            try {
                String path = downloadFile(url, filename, relativeDirectory, appUpdate);
                if (appUpdate) {
                    postUpdateDownloadNotification(filename, 0, 0, true, false);
                } else {
                    try {
                        showSavedNotification(filename, relativeDirectory);
                    } catch (RuntimeException error) {
                        Log.w(TAG, "Media saved, but its notification could not be displayed.", error);
                    }
                }
                JSObject result = new JSObject();
                result.put("path", path);
                call.resolve(result);
            } catch (Exception error) {
                if (appUpdate) {
                    postUpdateDownloadNotification(filename, 0, 0, false, true);
                }
                String message = error.getMessage();
                call.reject(message == null ? "Could not download the file to Downloads/MediaDock." : message);
            }
        });
    }

    private String downloadFile(
        String downloadUrl,
        String filename,
        String relativeDirectory,
        boolean appUpdate
    )
        throws Exception {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            File downloads = Environment.getExternalStoragePublicDirectory(
                Environment.DIRECTORY_DOWNLOADS
            );
            File directory = new File(downloads, "MediaDock/" + relativeDirectory);
            if (!directory.exists() && !directory.mkdirs()) {
                throw new IllegalStateException("Could not create the MediaDock download folder.");
            }
            File target = new File(directory, filename);
            File temporary = new File(directory, "." + filename + ".part");
            try {
                HttpURLConnection connection = openConnection(downloadUrl);
                long contentLength = connection.getContentLengthLong();
                try (InputStream input = connection.getInputStream();
                     OutputStream output = new FileOutputStream(temporary)) {
                    LongConsumer progressListener = appUpdate
                        ? downloaded -> postUpdateDownloadNotification(
                            filename,
                            downloaded,
                            contentLength,
                            false,
                            false
                        )
                        : null;
                    if (copy(input, output, progressListener) <= 0) {
                        throw new IllegalStateException("The media server returned an empty download.");
                    }
                } finally {
                    connection.disconnect();
                }
                if (target.exists() && !target.delete()) {
                    throw new IllegalStateException("Could not replace the existing MediaDock file.");
                }
                if (!temporary.renameTo(target)) {
                    throw new IllegalStateException("Could not finish saving the MediaDock download.");
                }
                MediaScannerConnection.scanFile(
                    getContext(),
                    new String[] { target.getAbsolutePath() },
                    new String[] { mimeType(filename) },
                    null
                );
            } finally {
                if (temporary.exists()) temporary.delete();
            }
            return Uri.fromFile(target).toString();
        }

        ContentResolver resolver = getContext().getContentResolver();
        Uri collection = MediaStore.Downloads.EXTERNAL_CONTENT_URI;
        String relativePath = ensureTrailingSlash(
            Environment.DIRECTORY_DOWNLOADS + "/MediaDock/" + relativeDirectory
        );
        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, filename);
        values.put(MediaStore.MediaColumns.MIME_TYPE, mimeType(filename));
        values.put(MediaStore.MediaColumns.RELATIVE_PATH, relativePath);
        values.put(MediaStore.MediaColumns.IS_PENDING, 1);
        Uri target = resolver.insert(collection, values);
        if (target == null) {
            throw new IllegalStateException("Android could not create the MediaDock download file.");
        }

        HttpURLConnection connection = null;
        try {
            connection = openConnection(downloadUrl);
            long contentLength = connection.getContentLengthLong();
            try (InputStream input = connection.getInputStream();
                 OutputStream output = resolver.openOutputStream(target, "w")) {
                if (output == null) {
                    throw new IllegalStateException("Android could not open the MediaDock download file.");
                }
                LongConsumer progressListener = appUpdate
                    ? downloaded -> postUpdateDownloadNotification(
                        filename,
                        downloaded,
                        contentLength,
                        false,
                        false
                    )
                    : null;
                if (copy(input, output, progressListener) <= 0) {
                    throw new IllegalStateException("The media server returned an empty download.");
                }
            }
            ContentValues complete = new ContentValues();
            complete.put(MediaStore.MediaColumns.IS_PENDING, 0);
            if (resolver.update(target, complete, null, null) == 0) {
                throw new IllegalStateException("Android could not finish the MediaDock download.");
            }
            verifySavedMedia(resolver, target);
            deleteDuplicateDownloads(
                collection,
                filename,
                relativePath,
                ContentUris.parseId(target)
            );
        } catch (Exception error) {
            resolver.delete(target, null, null);
            throw error;
        } finally {
            if (connection != null) connection.disconnect();
        }

        return target.toString();
    }

    private void delete(PluginCall call, String relativePath) {
        ioExecutor.execute(() -> {
            try {
                boolean deleted = deleteFile(relativePath);
                JSObject result = new JSObject();
                result.put("deleted", deleted);
                call.resolve(result);
            } catch (Exception error) {
                String message = error.getMessage();
                call.reject(message == null ? "Could not remove the MediaDock download." : message);
            }
        });
    }

    private boolean deleteFile(String relativePath) {
        String[] segments = relativePath.split("/");
        String filename = segments[segments.length - 1];
        StringBuilder directory = new StringBuilder();
        for (int index = 0; index < segments.length - 1; index++) {
            if (index > 0) directory.append('/');
            directory.append(segments[index]);
        }

        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            File target = new File(
                Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
                "MediaDock/" + directory + "/" + filename
            );
            return !target.exists() || target.delete();
        }

        String mediaDirectory = ensureTrailingSlash(
            Environment.DIRECTORY_DOWNLOADS + "/MediaDock/" + directory
        );
        String selection = MediaStore.MediaColumns.DISPLAY_NAME + "=? AND "
            + MediaStore.MediaColumns.RELATIVE_PATH + "=? AND "
            + MediaStore.MediaColumns.OWNER_PACKAGE_NAME + "=?";
        String[] selectionArgs = {
            filename,
            mediaDirectory,
            getContext().getPackageName()
        };
        ContentResolver resolver = getContext().getContentResolver();
        return resolver.delete(
            MediaStore.Downloads.EXTERNAL_CONTENT_URI,
            selection,
            selectionArgs
        ) > 0;
    }

    private Uri findDownloadUri(String relativePath) throws Exception {
        String[] segments = relativePath.split("/");
        String filename = segments[segments.length - 1];
        StringBuilder directory = new StringBuilder();
        for (int index = 0; index < segments.length - 1; index++) {
            if (index > 0) directory.append('/');
            directory.append(segments[index]);
        }

        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            File file = new File(
                Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
                "MediaDock/" + directory + "/" + filename
            );
            if (!file.isFile()) {
                throw new java.io.FileNotFoundException("The saved MediaDock file was not found.");
            }
            return Uri.fromFile(file);
        }

        String mediaDirectory = ensureTrailingSlash(
            Environment.DIRECTORY_DOWNLOADS + "/MediaDock/" + directory
        );
        String selection = MediaStore.MediaColumns.DISPLAY_NAME + "=? AND "
            + MediaStore.MediaColumns.RELATIVE_PATH + "=? AND "
            + MediaStore.MediaColumns.OWNER_PACKAGE_NAME + "=?";
        String[] selectionArgs = {
            filename,
            mediaDirectory,
            getContext().getPackageName()
        };
        Uri collection = MediaStore.Downloads.EXTERNAL_CONTENT_URI;
        try (Cursor cursor = getContext().getContentResolver().query(
            collection,
            new String[] { MediaStore.MediaColumns._ID },
            selection,
            selectionArgs,
            MediaStore.MediaColumns.DATE_ADDED + " DESC"
        )) {
            if (cursor != null && cursor.moveToFirst()) {
                long id = cursor.getLong(
                    cursor.getColumnIndexOrThrow(MediaStore.MediaColumns._ID)
                );
                return ContentUris.withAppendedId(collection, id);
            }
        }
        throw new java.io.FileNotFoundException("The saved MediaDock file was not found.");
    }

    private void verifySavedMedia(ContentResolver resolver, Uri target) throws Exception {
        try (Cursor cursor = resolver.query(
            target,
            new String[] { MediaStore.MediaColumns.SIZE },
            null,
            null,
            null
        )) {
            if (cursor == null || !cursor.moveToFirst()
                || cursor.getLong(cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.SIZE)) <= 0) {
                throw new IllegalStateException(
                    "Android did not confirm that the media file was saved."
                );
            }
        }
    }

    private void deleteDuplicateDownloads(
        Uri collection,
        String filename,
        String relativePath,
        long exceptId
    ) {
        String selection = MediaStore.MediaColumns.DISPLAY_NAME + "=? AND "
            + MediaStore.MediaColumns.RELATIVE_PATH + "=? AND "
            + MediaStore.MediaColumns.OWNER_PACKAGE_NAME + "=?"
            + (exceptId >= 0 ? " AND " + MediaStore.MediaColumns._ID + "!=?" : "");
        String[] selectionArgs = exceptId >= 0
            ? new String[] {
                filename,
                relativePath,
                getContext().getPackageName(),
                Long.toString(exceptId)
            }
            : new String[] { filename, relativePath, getContext().getPackageName() };
        getContext().getContentResolver().delete(collection, selection, selectionArgs);
    }

    private void postUpdateDownloadNotification(
        String filename,
        long downloadedBytes,
        long totalBytes,
        boolean completed,
        boolean failed
    ) {
        try {
            showUpdateDownloadNotification(
                filename,
                downloadedBytes,
                totalBytes,
                completed,
                failed
            );
        } catch (RuntimeException error) {
            Log.w(TAG, "Update download notification could not be displayed.", error);
        }
    }

    private void showUpdateDownloadNotification(
        String filename,
        long downloadedBytes,
        long totalBytes,
        boolean completed,
        boolean failed
    ) {
        Context context = getContext();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
            && context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) {
            return;
        }
        NotificationManager manager = (NotificationManager) context.getSystemService(
            Context.NOTIFICATION_SERVICE
        );
        if (manager == null || !manager.areNotificationsEnabled()) return;

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            manager.createNotificationChannel(
                new NotificationChannel(
                    UPDATE_DOWNLOAD_CHANNEL_ID,
                    "App updates",
                    NotificationManager.IMPORTANCE_LOW
                )
            );
        }

        Intent launchIntent = new Intent(context, MainActivity.class);
        launchIntent.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        int pendingIntentFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            pendingIntentFlags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent contentIntent = PendingIntent.getActivity(
            context,
            UPDATE_DOWNLOAD_NOTIFICATION_ID,
            launchIntent,
            pendingIntentFlags
        );
        int progress = totalBytes > 0
            ? (int) Math.min(100, downloadedBytes * 100.0 / totalBytes)
            : 0;
        String title = failed
            ? "Update download failed"
            : completed
                ? "Update downloaded"
                : "Downloading MediaDock update";
        String content = failed
            ? "Open MediaDock and try again."
            : completed
                ? filename + " is ready to install."
                : totalBytes > 0
                    ? filename + " - " + progress + "%"
                    : filename;

        Bitmap appIcon = BitmapFactory.decodeResource(
            context.getResources(),
            R.mipmap.ic_launcher_foreground
        );
        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? new Notification.Builder(context, UPDATE_DOWNLOAD_CHANNEL_ID)
            : new Notification.Builder(context);
        Notification notification = builder
            .setSmallIcon(R.drawable.ic_stat_mediadock)
            .setLargeIcon(appIcon)
            .setContentTitle(title)
            .setContentText(content)
            .setProgress(
                totalBytes > 0 && !completed && !failed ? 100 : 0,
                progress,
                totalBytes <= 0 && !completed && !failed
            )
            .setCategory(Notification.CATEGORY_PROGRESS)
            .setContentIntent(contentIntent)
            .setOnlyAlertOnce(true)
            .setOngoing(!completed && !failed)
            .setAutoCancel(completed || failed)
            .build();
        manager.notify(UPDATE_DOWNLOAD_NOTIFICATION_ID, notification);
    }

    private void showSavedNotification(String filename, String relativeDirectory) {
        Context context = getContext();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
            && context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) {
            return;
        }
        NotificationManager manager = (NotificationManager) context.getSystemService(
            Context.NOTIFICATION_SERVICE
        );
        if (manager == null
            || (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N
                && !manager.areNotificationsEnabled())) {
            return;
        }

        String channelId = "downloads";
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            manager.createNotificationChannel(
                new NotificationChannel(
                    channelId,
                    "Downloads",
                    NotificationManager.IMPORTANCE_DEFAULT
                )
            );
        }

        Intent launchIntent = new Intent(context, MainActivity.class);
        launchIntent.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        int notificationId = (int) (System.currentTimeMillis() & 0x7fffffff);
        int pendingIntentFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            pendingIntentFlags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent contentIntent = PendingIntent.getActivity(
            context,
            notificationId,
            launchIntent,
            pendingIntentFlags
        );
        String category = mimeType(filename).startsWith("audio/") ? "Audio" : "Video";
        String path = "Downloads/MediaDock/" + relativeDirectory;
        Bitmap appIcon = BitmapFactory.decodeResource(
            context.getResources(),
            R.mipmap.ic_launcher_foreground
        );
        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? new Notification.Builder(context, channelId)
            : new Notification.Builder(context);
        Notification notification = builder
            .setSmallIcon(R.drawable.ic_stat_mediadock)
            .setLargeIcon(appIcon)
            .setContentTitle(category + " Added")
            .setContentText(filename)
            .setStyle(new Notification.BigTextStyle().bigText("Added to " + path))
            .setContentIntent(contentIntent)
            .setAutoCancel(true)
            .build();
        manager.notify(notificationId, notification);
    }

    private static HttpURLConnection openConnection(String downloadUrl) throws Exception {
        HttpURLConnection connection = (HttpURLConnection) new URL(downloadUrl).openConnection();
        connection.setInstanceFollowRedirects(true);
        connection.setConnectTimeout(30_000);
        connection.setReadTimeout(120_000);
        int status = connection.getResponseCode();
        if (status < 200 || status >= 300) {
            connection.disconnect();
            throw new IllegalStateException(
                "The media server returned HTTP " + status + " while saving the download."
            );
        }
        String contentType = connection.getContentType();
        if (contentType != null
            && (contentType.toLowerCase().startsWith("text/html")
                || contentType.toLowerCase().startsWith("application/json"))) {
            connection.disconnect();
            throw new IllegalStateException(
                "The media server returned an error page instead of the media file."
            );
        }
        return connection;
    }

    private static long copy(
        InputStream input,
        OutputStream output,
        LongConsumer progressListener
    ) throws Exception {
        if (input == null) {
            throw new IllegalStateException("The completed MediaDock download is missing.");
        }
        byte[] buffer = new byte[64 * 1024];
        int count;
        long total = 0;
        long lastProgressAt = 0;
        while ((count = input.read(buffer)) != -1) {
            output.write(buffer, 0, count);
            total += count;
            long now = System.currentTimeMillis();
            if (progressListener != null
                && (lastProgressAt == 0 || now - lastProgressAt >= 750)) {
                progressListener.accept(total);
                lastProgressAt = now;
            }
        }
        output.flush();
        if (progressListener != null) progressListener.accept(total);
        return total;
    }

    private static String mimeType(String filename) {
        int dot = filename.lastIndexOf('.');
        if (dot < 0 || dot == filename.length() - 1) return "application/octet-stream";
        String mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(
            filename.substring(dot + 1).toLowerCase()
        );
        return mime == null ? "application/octet-stream" : mime;
    }

    private static String ensureTrailingSlash(String path) {
        return path.endsWith("/") ? path : path + "/";
    }

    private static void validateUrl(String downloadUrl) {
        if (downloadUrl == null || !(downloadUrl.startsWith("https://") || downloadUrl.startsWith("http://"))) {
            throw new IllegalArgumentException("The media download URL is invalid.");
        }
    }

    private static void validateFilename(String filename) {
        if (filename == null || filename.isEmpty() || filename.equals(".") || filename.equals("..")
            || filename.contains("/") || filename.contains("\\") || filename.contains(":")) {
            throw new IllegalArgumentException("The download filename is not safe.");
        }
    }

    private static void validateDirectory(String directory) {
        String[] segments = validateRelativePath(directory + "/placeholder");
        String category = segments[0];
        if (!category.equals("videos") && !category.equals("audios")
            && !category.equals("images") && !category.equals("documents")
            && !category.equals("files") && !category.equals("Updates")) {
            throw new IllegalArgumentException("The MediaDock media folder is not valid.");
        }
    }

    private static String[] validateRelativePath(String path) {
        if (path == null || path.isEmpty() || path.startsWith("/") || path.contains("\\")) {
            throw new IllegalArgumentException("The MediaDock file path is not safe.");
        }
        String[] segments = path.split("/");
        List<String> validated = new ArrayList<>();
        for (String segment : segments) {
            if (segment.isEmpty() || segment.equals(".") || segment.equals("..")
                || segment.contains(":")) {
                throw new IllegalArgumentException("The MediaDock file path is not safe.");
            }
            validated.add(segment);
        }
        return validated.toArray(new String[0]);
    }
}
