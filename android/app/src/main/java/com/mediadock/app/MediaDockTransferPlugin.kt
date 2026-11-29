package com.mediadock.app

import android.Manifest
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import androidx.activity.result.ActivityResult
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import org.json.JSONObject
import java.util.UUID

@CapacitorPlugin(
    name = "MediaDockTransfer",
    permissions = [
        Permission(
            alias = "notifications",
            strings = [Manifest.permission.POST_NOTIFICATIONS]
        )
    ]
)
class MediaDockTransferPlugin : Plugin() {
    private lateinit var engine: MediaDockTransferEngine

    override fun load() {
        engine = MediaDockTransferEngine.get(context)
        engine.setEventSink { event ->
            notifyListeners("transferEvent", event, true)
        }
    }

    @PluginMethod
    fun startDiscovery(call: PluginCall) {
        try {
            engine.startDiscovery()
            call.resolve(engine.getState())
        } catch (error: Exception) {
            call.reject("Nearby-device discovery could not start.", error)
        }
    }

    @PluginMethod
    fun stopDiscovery(call: PluginCall) {
        engine.stopDiscovery()
        call.resolve(engine.getState())
    }

    @PluginMethod
    fun refreshDiscovery(call: PluginCall) {
        try {
            engine.refreshDiscovery()
            call.resolve(engine.getState())
        } catch (error: Exception) {
            call.reject("Nearby-device discovery could not refresh.", error)
        }
    }

    @PluginMethod
    fun requestNotificationPermission(call: PluginCall) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
            getPermissionState("notifications") == PermissionState.GRANTED
        ) {
            resolveNotificationPermission(call)
            return
        }
        requestPermissionForAlias("notifications", call, "notificationPermissionResult")
    }

    @PermissionCallback
    private fun notificationPermissionResult(call: PluginCall) {
        resolveNotificationPermission(call)
    }

    private fun resolveNotificationPermission(call: PluginCall) {
        call.resolve(
            JSObject().put(
                "granted",
                Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
                    getPermissionState("notifications") == PermissionState.GRANTED
            )
        )
    }

    @PluginMethod
    fun setReceivingEnabled(call: PluginCall) {
        val enabled = call.getBoolean("enabled") ?: false
        if (!enabled) {
            engine.stopReceiving()
            if (!engine.isBusy()) MediaDockTransferService.stop(context)
            call.resolve(engine.getState())
            return
        }
        try {
            MediaDockTransferService.start(context, "Receiving is on")
            call.resolve(engine.startReceiving())
        } catch (error: Exception) {
            MediaDockTransferService.stop(context)
            call.reject("Receiving could not be started.", error)
        }
    }

    @PluginMethod
    fun renewPairingCode(call: PluginCall) {
        try {
            call.resolve(engine.renewPairingCode())
        } catch (error: Exception) {
            call.reject(error.message ?: "A new pairing code could not be created.", error)
        }
    }

    @PluginMethod
    fun pickFiles(call: PluginCall) {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "*/*"
            putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
            addFlags(
                Intent.FLAG_GRANT_READ_URI_PERMISSION or
                    Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
            )
        }
        startActivityForResult(call, intent, "handlePickedFiles")
    }

    @ActivityCallback
    private fun handlePickedFiles(call: PluginCall, result: ActivityResult?) {
        if (result?.resultCode != android.app.Activity.RESULT_OK || result.data == null) {
            call.resolve(JSObject().put("cancelled", true).put("files", JSArray()))
            return
        }
        try {
            val intent = result.data!!
            val uris = mutableListOf<Uri>()
            intent.data?.let(uris::add)
            intent.clipData?.let { clip ->
                for (index in 0 until clip.itemCount) {
                    clip.getItemAt(index).uri?.let { uri ->
                        if (uri !in uris) uris.add(uri)
                    }
                }
            }
            if (uris.isEmpty()) {
                call.resolve(JSObject().put("cancelled", true).put("files", JSArray()))
                return
            }
            val flags = intent.flags and
                (Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
            val files = JSArray()
            uris.forEach { uri ->
                context.contentResolver.takePersistableUriPermission(
                    uri,
                    flags and Intent.FLAG_GRANT_READ_URI_PERMISSION
                )
                val metadata = queryFile(uri)
                val id = UUID.randomUUID().toString()
                val saved = JSONObject()
                    .put("id", id)
                    .put("name", metadata.first)
                    .put("mimeType", context.contentResolver.getType(uri) ?: "application/octet-stream")
                    .put("sizeBytes", metadata.second)
                    .put("uri", uri.toString())
                context.getSharedPreferences(PREFERENCES_NAME, android.content.Context.MODE_PRIVATE)
                    .edit()
                    .putString(KEY_FILE_PREFIX + id, saved.toString())
                    .apply()
                files.put(
                    JSObject()
                        .put("id", id)
                        .put("name", metadata.first)
                        .put("mimeType", context.contentResolver.getType(uri) ?: "application/octet-stream")
                        .put("sizeBytes", metadata.second)
                )
            }
            call.resolve(JSObject().put("cancelled", false).put("files", files))
        } catch (error: Exception) {
            call.reject("The selected files could not be opened.", error)
        }
    }

    @PluginMethod
    fun chooseReceiveFolder(call: PluginCall) {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).apply {
            addFlags(
                Intent.FLAG_GRANT_READ_URI_PERMISSION or
                    Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
                    Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
            )
        }
        startActivityForResult(call, intent, "handleReceiveFolder")
    }

    @ActivityCallback
    private fun handleReceiveFolder(call: PluginCall, result: ActivityResult?) {
        if (result?.resultCode != android.app.Activity.RESULT_OK || result.data?.data == null) {
            call.resolve(JSObject().put("cancelled", true))
            return
        }
        try {
            val intent = result.data!!
            val uri = intent.data!!
            val flags = intent.flags and
                (Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
            context.contentResolver.takePersistableUriPermission(uri, flags)
            val documentUri = DocumentsContract.buildDocumentUriUsingTree(
                uri,
                DocumentsContract.getTreeDocumentId(uri)
            )
            val folderName = context.contentResolver.query(
                documentUri,
                arrayOf(DocumentsContract.Document.COLUMN_DISPLAY_NAME),
                null,
                null,
                null
            )?.use { cursor ->
                if (cursor.moveToFirst()) {
                    cursor.getString(
                        cursor.getColumnIndexOrThrow(DocumentsContract.Document.COLUMN_DISPLAY_NAME)
                    )
                } else {
                    null
                }
            } ?: "Selected folder"
            context.getSharedPreferences(PREFERENCES_NAME, android.content.Context.MODE_PRIVATE)
                .edit()
                .putString(KEY_RECEIVE_TREE_URI, uri.toString())
                .putString(KEY_RECEIVE_FOLDER_NAME, folderName)
                .apply()
            call.resolve(JSObject().put("cancelled", false).put("folderName", folderName))
        } catch (error: Exception) {
            call.reject("The selected destination folder could not be saved.", error)
        }
    }

    @PluginMethod
    fun getState(call: PluginCall) {
        try {
            call.resolve(engine.getState())
        } catch (error: Exception) {
            call.reject("Transfer status could not be loaded.", error)
        }
    }

    @PluginMethod
    fun sendFiles(call: PluginCall) {
        try {
            val deviceId = call.getString("deviceId")
                ?: throw IllegalArgumentException("Choose a nearby device.")
            val pairingCode = call.getString("pairingCode")
                ?.filter(Char::isDigit)
                ?: throw IllegalArgumentException("Enter the receiver's pairing code.")
            val fileIdsArray = call.getArray("fileIds")
                ?: throw IllegalArgumentException("Select at least one file to send.")
            val fileIds = (0 until fileIdsArray.length()).mapNotNull { index ->
                fileIdsArray.optString(index).takeIf { it.isNotBlank() }
            }
            MediaDockTransferService.start(context, "Sending files securely")
            val id = engine.sendFiles(deviceId, pairingCode, fileIds)
            call.resolve(JSObject().put("transferId", id))
        } catch (error: Exception) {
            if (!engine.isReceiving() && !engine.isBusy()) {
                MediaDockTransferService.stop(context)
            }
            call.reject(error.message ?: "The transfer could not be started.", error)
        }
    }

    @PluginMethod
    fun acceptTransfer(call: PluginCall) {
        try {
            val id = call.getString("transferId")
                ?: throw IllegalArgumentException("The transfer request is invalid.")
            engine.acceptTransfer(id)
            call.resolve(JSObject())
        } catch (error: Exception) {
            call.reject(error.message ?: "The incoming transfer could not be accepted.", error)
        }
    }

    @PluginMethod
    fun rejectTransfer(call: PluginCall) {
        try {
            val id = call.getString("transferId")
                ?: throw IllegalArgumentException("The transfer request is invalid.")
            engine.rejectTransfer(id)
            call.resolve(JSObject())
        } catch (error: Exception) {
            call.reject(error.message ?: "The incoming transfer could not be declined.", error)
        }
    }

    @PluginMethod
    fun cancelTransfer(call: PluginCall) {
        try {
            val id = call.getString("transferId")
                ?: throw IllegalArgumentException("The transfer reference is invalid.")
            engine.cancelTransfer(id)
            call.resolve(JSObject())
        } catch (error: Exception) {
            call.reject(error.message ?: "The transfer could not be cancelled.", error)
        }
    }

    @PluginMethod
    fun clearHistory(call: PluginCall) {
        engine.clearHistory(call.getString("transferId"))
        call.resolve(JSObject())
    }

    @PluginMethod
    fun removeSelectedFile(call: PluginCall) {
        try {
            val id = call.getString("fileId")
                ?: throw IllegalArgumentException("The selected file reference is invalid.")
            engine.removeSelectedFile(id)
            call.resolve(JSObject())
        } catch (error: Exception) {
            call.reject(error.message ?: "The selected file could not be removed.", error)
        }
    }

    override fun handleOnDestroy() {
        engine.setEventSink(null)
        super.handleOnDestroy()
    }

    private fun queryFile(uri: Uri): Pair<String, Long> {
        context.contentResolver.query(
            uri,
            arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE),
            null,
            null,
            null
        )?.use { cursor ->
            if (cursor.moveToFirst()) {
                val nameIndex = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                val sizeIndex = cursor.getColumnIndex(OpenableColumns.SIZE)
                val name = if (nameIndex >= 0) cursor.getString(nameIndex) else null
                val size = if (sizeIndex >= 0 && !cursor.isNull(sizeIndex)) {
                    cursor.getLong(sizeIndex)
                } else {
                    -1L
                }
                return (name?.takeIf { it.isNotBlank() } ?: "File") to size
            }
        }
        return "File" to -1L
    }

    companion object {
        private const val PREFERENCES_NAME = "mediadock-transfer"
        private const val KEY_FILE_PREFIX = "file:"
        private const val KEY_RECEIVE_TREE_URI = "receiveTreeUri"
        private const val KEY_RECEIVE_FOLDER_NAME = "receiveFolderName"
    }
}
