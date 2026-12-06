package com.mediadock.app

import android.content.Context
import android.content.pm.PackageManager
import android.database.Cursor
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import fi.iki.elonen.NanoHTTPD
import fi.iki.elonen.NanoWSD
import org.json.JSONObject
import java.io.FileInputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.InetSocketAddress
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.URL
import java.net.URLEncoder
import java.security.MessageDigest
import java.util.ArrayDeque
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import kotlin.concurrent.thread

@CapacitorPlugin(name = "MediaDockProjector")
class MediaDockProjectorPlugin : Plugin() {
    private var server: ProjectorServer? = null
    private var discoverySocket: DatagramSocket? = null
    private var discoveryThread: Thread? = null
    private var advertisementThread: Thread? = null
    private val discoveredRooms = ConcurrentHashMap<String, JSObject>()
    private val projectorIoExecutor = Executors.newFixedThreadPool(2)

    @PluginMethod
    fun getNetworkStatus(call: PluginCall) {
        val result = JSObject()
        result.put("reachable", isNetworkReachable())
        result.put("address", getLocalAddress())
        result.put("deviceName", Build.MODEL)
        call.resolve(result)
    }

    @PluginMethod
    fun startServer(call: PluginCall) {
        try {
            val roomId = requireText(call, "roomId")
            val roomCode = requireText(call, "roomCode")
            val token = requireText(call, "token")
            val password = call.getString("password")
            val mediaId = requireText(call, "mediaId")
            val port = call.getInt("port") ?: 4876
            val actualPort = if (port in 1024..65535) port else 4876

            stopServerInternal()
            val projector = ProjectorServer(
                context = context,
                port = actualPort,
                roomId = roomId,
                roomCode = roomCode,
                token = token,
                password = password,
                mediaId = mediaId
            )
            projector.start(1500, false)
            server = projector
            startAdvertisement(roomId, roomCode, actualPort)

            val result = JSObject()
            result.put("port", projector.listeningPort)
            result.put("address", getLocalAddress())
            result.put("roomId", roomId)
            call.resolve(result)
        } catch (error: Exception) {
            call.reject("Could not start the Projector server.", error)
        }
    }

    @PluginMethod
    fun stopServer(call: PluginCall) {
        stopServerInternal()
        call.resolve(JSObject())
    }

    @PluginMethod
    fun broadcastEvent(call: PluginCall) {
        val event = call.data?.toString()
        if (event.isNullOrBlank()) {
            call.reject("Event payload is required.")
            return
        }
        val count = server?.broadcast(event) ?: 0
        val result = JSObject()
        result.put("deliveredTo", count)
        call.resolve(result)
    }

    @PluginMethod
    fun getMediaFingerprint(call: PluginCall) {
        val mediaId = requireText(call, "mediaId")
        projectorIoExecutor.execute {
            try {
                val cursor = context.contentResolver.query(
                    mediaUri(mediaId),
                    arrayOf(
                        MediaStore.MediaColumns._ID,
                        MediaStore.MediaColumns.DISPLAY_NAME,
                        MediaStore.MediaColumns.SIZE,
                        MediaStore.MediaColumns.DURATION,
                        MediaStore.MediaColumns.MIME_TYPE
                    ),
                    "_id=?",
                    arrayOf(mediaId.substringAfter(":")),
                    null
                )
                cursor?.use {
                    if (it.moveToFirst()) {
                        val filename = it.getString(it.getColumnIndexOrThrow(MediaStore.MediaColumns.DISPLAY_NAME))
                        val size = it.getLong(it.getColumnIndexOrThrow(MediaStore.MediaColumns.SIZE))
                        val duration = it.getLong(it.getColumnIndexOrThrow(MediaStore.MediaColumns.DURATION))
                        val mime = it.getString(it.getColumnIndexOrThrow(MediaStore.MediaColumns.MIME_TYPE))
                        val uri = mediaUri(mediaId)
                        val digest = sha256(uri)
                        val result = JSObject()
                        result.put("mediaId", mediaId)
                        result.put("filename", filename)
                        result.put("sizeBytes", size)
                        result.put("durationSec", duration / 1000.0)
                        result.put("mimeType", mime ?: "application/octet-stream")
                        result.put("sha256", digest)
                        call.resolve(result)
                        return@execute
                    }
                }
                call.reject("Media file is unavailable.")
            } catch (error: Exception) {
                call.reject("Could not fingerprint media.", error)
            }
        }
    }

    @PluginMethod
    fun getRoomInfo(call: PluginCall) {
        val address = call.getString("address")?.trim().orEmpty()
        val port = call.getInt("port") ?: -1
        val roomCode = call.getString("roomCode")
            ?.trim()
            ?.uppercase(java.util.Locale.ROOT)
            .orEmpty()
        if (!isIpv4Address(address)) {
            call.reject("Enter the host's local IPv4 address.")
            return
        }
        if (port !in 1024..65535) {
            call.reject("Enter a valid projector port.")
            return
        }
        if (roomCode.isBlank()) {
            call.reject("Enter the room code.")
            return
        }

        projectorIoExecutor.execute {
            var connection: HttpURLConnection? = null
            try {
                val encodedCode = URLEncoder.encode(roomCode, "UTF-8")
                connection = URL(
                    "http://$address:$port/projector/info?code=$encodedCode"
                ).openConnection() as HttpURLConnection
                connection.requestMethod = "GET"
                connection.connectTimeout = 5000
                connection.readTimeout = 5000
                connection.useCaches = false

                when (connection.responseCode) {
                    HttpURLConnection.HTTP_UNAUTHORIZED -> {
                        call.reject("The room code is invalid.")
                        return@execute
                    }
                    429 -> {
                        call.reject("Too many code attempts. Wait a minute and try again.")
                        return@execute
                    }
                }
                if (connection.responseCode !in 200..299) {
                    call.reject("The host is unreachable or the room has expired.")
                    return@execute
                }

                val body = connection.inputStream.bufferedReader(Charsets.UTF_8)
                    .use { it.readText() }
                val payload = JSONObject(body)
                val result = JSObject()
                val keys = payload.keys()
                while (keys.hasNext()) {
                    val key = keys.next()
                    result.put(key, payload.get(key))
                }
                call.resolve(result)
            } catch (error: Exception) {
                call.reject(
                    "Could not reach the projector host at $address:$port. Make sure both devices are on the same Wi-Fi network and the host room is open.",
                    error
                )
            } finally {
                connection?.disconnect()
            }
        }
    }

    private fun isIpv4Address(address: String): Boolean {
        val parts = address.split(".")
        return parts.size == 4 && parts.all { part ->
            part.toIntOrNull()?.let { it in 0..255 } == true
        }
    }

    @PluginMethod
    fun startDiscovery(call: PluginCall) {
        try {
            discoveryThread?.interrupt()
            discoverySocket?.close()
            discoveredRooms.clear()
            discoverySocket = DatagramSocket(null).apply {
                reuseAddress = true
                bind(InetSocketAddress(47777))
                soTimeout = 1000
            }
            discoveryThread = thread(start = true, name = "MediaDockProjectorDiscovery") {
                val buffer = ByteArray(2048)
                while (!Thread.currentThread().isInterrupted) {
                    try {
                        val packet = DatagramPacket(buffer, buffer.size)
                        discoverySocket?.receive(packet)
                        val payload = String(packet.data, 0, packet.length)
                        val json = JSONObject(payload)
                        val roomId = json.optString("roomId")
                        if (roomId.isNotBlank()) {
                            val room = JSObject()
                            room.put("roomId", roomId)
                            room.put("roomCode", json.optString("roomCode"))
                            room.put("address", packet.address.hostAddress)
                            room.put("port", json.optInt("port"))
                            discoveredRooms[roomId] = room
                        }
                    } catch (_: Exception) {
                    }
                }
            }
            val result = JSObject()
            result.put("discoveryEnabled", true)
            call.resolve(result)
        } catch (error: Exception) {
            call.reject("Could not start LAN discovery.", error)
        }
    }

    @PluginMethod
    fun stopDiscovery(call: PluginCall) {
        discoveryThread?.interrupt()
        discoveryThread = null
        discoverySocket?.close()
        discoverySocket = null
        call.resolve(JSObject())
    }

    @PluginMethod
    fun getDiscoveredRooms(call: PluginCall) {
        val result = JSObject()
        val rooms = com.getcapacitor.JSArray()
        for (room in discoveredRooms.values) {
            rooms.put(room)
        }
        result.put("rooms", rooms)
        call.resolve(result)
    }

    override fun handleOnDestroy() {
        stopServerInternal()
        advertisementThread?.interrupt()
        advertisementThread = null
        discoveryThread?.interrupt()
        discoveryThread = null
        discoverySocket?.close()
        discoverySocket = null
        super.handleOnDestroy()
    }

    private fun stopServerInternal() {
        server?.stop()
        server = null
        advertisementThread?.interrupt()
        advertisementThread = null
    }

    private fun startAdvertisement(roomId: String, roomCode: String, port: Int) {
        advertisementThread?.interrupt()
        advertisementThread = thread(start = true, name = "MediaDockProjectorAdvertisement") {
            DatagramSocket().use { socket ->
                socket.broadcast = true
                val payload = JSONObject()
                    .put("protocol", "mediadock-projector")
                    .put("protocolVersion", 1)
                    .put("roomId", roomId)
                    .put("roomCode", roomCode)
                    .put("port", port)
                    .toString()
                    .toByteArray()
                while (!Thread.currentThread().isInterrupted) {
                    try {
                        val packet = DatagramPacket(
                            payload,
                            payload.size,
                            java.net.InetAddress.getByName("255.255.255.255"),
                            47777
                        )
                        socket.send(packet)
                    } catch (_: Exception) {
                    }
                    Thread.sleep(3000)
                }
            }
        }
    }

    private fun isNetworkReachable(): Boolean {
        return getLocalAddress() != null
    }

    private fun getLocalAddress(): String? {
        return LanAddress.getIpv4(context)
    }

    private fun requireText(call: PluginCall, key: String): String {
        val value = call.getString(key)
        if (value.isNullOrBlank()) throw IllegalArgumentException("$key is required")
        return value
    }

    private fun mediaUri(mediaId: String): Uri {
        val id = mediaId.substringAfter(":").toLongOrNull()
            ?: throw IllegalArgumentException("Invalid media id")
        val collection = if (mediaId.startsWith("video:")) {
            MediaStore.Video.Media.EXTERNAL_CONTENT_URI
        } else {
            MediaStore.Audio.Media.EXTERNAL_CONTENT_URI
        }
        return Uri.withAppendedPath(collection, id.toString())
    }

    private fun sha256(uri: Uri): String {
        val digest = MessageDigest.getInstance("SHA-256")
        context.contentResolver.openInputStream(uri)?.use { input ->
            val buffer = ByteArray(1024 * 1024)
            while (true) {
                val read = input.read(buffer)
                if (read < 0) break
                digest.update(buffer, 0, read)
            }
        } ?: throw IllegalArgumentException("Media file could not be opened")
        return digest.digest().joinToString("") { "%02x".format(it) }
    }
}

private class ProjectorServer(
    private val context: Context,
    port: Int,
    private val roomId: String,
    private val roomCode: String,
    private val token: String,
    private val password: String?,
    private val mediaId: String
) : NanoWSD(port) {
    private val sockets = CopyOnWriteArrayList<WebSocket>()
    private val infoAttemptLock = Any()
    private val failedInfoAttempts = mutableMapOf<String, ArrayDeque<Long>>()
    @Volatile private var lastPlaybackEvent: String? = null

    override fun openWebSocket(session: NanoHTTPD.IHTTPSession): WebSocket {
        return ProjectorWebSocket(session)
    }

    override fun serve(session: NanoHTTPD.IHTTPSession): NanoHTTPD.Response {
        if (session.uri == "/projector/ws") {
            return super.serve(session)
        }
        val uri = session.uri
        if (session.method == NanoHTTPD.Method.OPTIONS) {
            return withCors(
                NanoHTTPD.newFixedLengthResponse(
                    NanoHTTPD.Response.Status.OK,
                    "text/plain",
                    ""
                )
            )
        }
        if (uri == "/projector/info") {
            val clientAddress = session.remoteIpAddress ?: "unknown"
            if (isInfoRateLimited(clientAddress)) {
                return withCors(
                    NanoHTTPD.newFixedLengthResponse(
                        NanoHTTPD.Response.Status.TOO_MANY_REQUESTS,
                        "text/plain",
                        "Too many room-code attempts. Try again shortly."
                    )
                )
            }
            val suppliedCode = session.parameters["code"]?.firstOrNull()
                ?.uppercase(java.util.Locale.ROOT)
                .orEmpty()
            val codeMatches = MessageDigest.isEqual(
                roomCode.toByteArray(Charsets.UTF_8),
                suppliedCode.toByteArray(Charsets.UTF_8)
            )
            if (!codeMatches) {
                recordFailedInfoAttempt(clientAddress)
                return withCors(
                    NanoHTTPD.newFixedLengthResponse(
                        NanoHTTPD.Response.Status.UNAUTHORIZED,
                        "text/plain",
                        "The room code is invalid."
                    )
                )
            }
            synchronized(infoAttemptLock) {
                failedInfoAttempts.remove(clientAddress)
            }
            val result = JSONObject()
            result.put("protocol", "mediadock-projector")
            result.put("protocolVersion", 1)
            result.put("roomId", roomId)
            result.put("roomCode", roomCode)
            result.put("mediaId", mediaId)
            result.put("authRequired", !password.isNullOrBlank())
            result.put("joinToken", token)
            return withCors(
                NanoHTTPD.newFixedLengthResponse(
                    NanoHTTPD.Response.Status.OK,
                    "application/json",
                    result.toString()
                )
            )
        }
        if (uri.startsWith("/projector/media/")) {
            val suppliedToken = session.parameters["token"]?.firstOrNull()
            val suppliedPassword = session.parameters["password"]?.firstOrNull().orEmpty()
            if (!sameSecret(suppliedToken, token) ||
                (!password.isNullOrBlank() && !sameSecret(suppliedPassword, password))
            ) {
                return withCors(
                    NanoHTTPD.newFixedLengthResponse(
                        NanoHTTPD.Response.Status.UNAUTHORIZED,
                        "text/plain",
                        "Unauthorized"
                    )
                )
            }
            val opaqueMediaId = uri.substringAfterLast("/")
            if (opaqueMediaId != mediaId) {
                return withCors(
                    NanoHTTPD.newFixedLengthResponse(
                        NanoHTTPD.Response.Status.NOT_FOUND,
                        "text/plain",
                        "Media not found"
                    )
                )
            }
            return withCors(serveMedia(session))
        }
        return withCors(
            NanoHTTPD.newFixedLengthResponse(
                NanoHTTPD.Response.Status.NOT_FOUND,
                "text/plain",
                "Not found"
            )
        )
    }

    private fun sameSecret(supplied: String?, expected: String): Boolean =
        supplied != null && MessageDigest.isEqual(
            supplied.toByteArray(Charsets.UTF_8),
            expected.toByteArray(Charsets.UTF_8)
        )

    private fun withCors(response: NanoHTTPD.Response): NanoHTTPD.Response {
        response.addHeader("Access-Control-Allow-Origin", "*")
        response.addHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS")
        response.addHeader("Access-Control-Allow-Headers", "Content-Type, Range")
        response.addHeader(
            "Access-Control-Expose-Headers",
            "Accept-Ranges, Content-Length, Content-Range"
        )
        response.addHeader("Access-Control-Max-Age", "600")
        return response
    }

    private fun isInfoRateLimited(address: String): Boolean = synchronized(infoAttemptLock) {
        val attempts = failedInfoAttempts[address] ?: return@synchronized false
        val cutoff = System.currentTimeMillis() - INFO_ATTEMPT_WINDOW_MS
        while (attempts.isNotEmpty() && attempts.first() < cutoff) attempts.removeFirst()
        attempts.size >= MAX_INFO_ATTEMPTS
    }

    private fun recordFailedInfoAttempt(address: String) = synchronized(infoAttemptLock) {
        val attempts = failedInfoAttempts.getOrPut(address) { ArrayDeque() }
        val cutoff = System.currentTimeMillis() - INFO_ATTEMPT_WINDOW_MS
        while (attempts.isNotEmpty() && attempts.first() < cutoff) attempts.removeFirst()
        attempts.addLast(System.currentTimeMillis())
    }

    fun broadcast(event: String): Int {
        val payload = JSONObject(event)
        if (payload.optString("type") == "PLAYBACK_STATE") {
            lastPlaybackEvent = event
        }
        var delivered = 0
        for (socket in sockets) {
            try {
                socket.send(event)
                delivered++
            } catch (_: Exception) {
                sockets.remove(socket)
            }
        }
        return delivered
    }

    private inner class ProjectorWebSocket(
        private val handshake: NanoHTTPD.IHTTPSession
    ) : WebSocket(handshake) {
        private var authenticated = false

        override fun onOpen() {
            val suppliedToken = handshake.parameters["token"]?.firstOrNull()
            val suppliedRoom = handshake.parameters["roomId"]?.firstOrNull()
            if (suppliedToken != token || suppliedRoom != roomId) {
                try {
                    send(
                        JSONObject()
                            .put("type", "ERROR")
                            .put("code", "INVALID_ROOM_CREDENTIALS")
                            .put("message", "Invalid room or connection token")
                            .put("timestamp", System.currentTimeMillis())
                            .toString()
                    )
                } catch (_: Exception) {
                }
            }
        }

        override fun onClose(
            code: WebSocketFrame.CloseCode?,
            reason: String?,
            initiatedByRemote: Boolean
        ) {
            sockets.remove(this)
        }

        override fun onMessage(message: WebSocketFrame) {
            val text = message.textPayload
            try {
                val event = JSONObject(text)
                val suppliedToken = event.optString("token")
                val eventRoom = event.optString("roomId")
                val suppliedPassword = event.optString("password")
                val passwordValid = password.isNullOrBlank() ||
                    sameSecret(suppliedPassword, password)
                if (eventRoom != roomId || !sameSecret(suppliedToken, token) ||
                    !passwordValid
                ) {
                    send(
                        JSONObject()
                            .put("type", "ERROR")
                            .put("code", "INVALID_ROOM_CREDENTIALS")
                            .put("message", "Invalid room or connection token")
                            .put("timestamp", System.currentTimeMillis())
                            .toString()
                    )
                    return
                }
                if (!authenticated) {
                    authenticated = true
                    sockets.add(this)
                    send(
                        JSONObject()
                            .put("type", "ROOM_JOINED")
                            .put("protocolVersion", 1)
                            .put("eventId", UUID.randomUUID().toString())
                            .put("timestamp", System.currentTimeMillis())
                            .put("roomId", roomId)
                            .put("sequence", 0)
                            .put("senderId", "host")
                            .toString()
                    )
                }
                if (event.optString("type") == "SYNC_REQUEST") {
                    lastPlaybackEvent?.let(::send)
                    return
                }
                broadcast(text)
            } catch (_: Exception) {
                try {
                    send(
                        JSONObject()
                            .put("type", "ERROR")
                            .put("code", "INVALID_EVENT")
                            .put("message", "Event payload is invalid")
                            .put("timestamp", System.currentTimeMillis())
                            .toString()
                    )
                } catch (_: Exception) {
                }
            }
        }

        override fun onPong(pong: WebSocketFrame?) {
        }

        override fun onException(exception: IOException) {
            sockets.remove(this)
        }
    }

    private fun serveMedia(session: NanoHTTPD.IHTTPSession): NanoHTTPD.Response {
        val uri = mediaUri(context, mediaId)
            ?: return NanoHTTPD.newFixedLengthResponse(
                NanoHTTPD.Response.Status.NOT_FOUND,
                "text/plain",
                "Media unavailable"
            )
        val contentType = context.contentResolver.getType(uri) ?: "application/octet-stream"
        val parcel = context.contentResolver.openAssetFileDescriptor(uri, "r")
            ?: return NanoHTTPD.newFixedLengthResponse(
                NanoHTTPD.Response.Status.NOT_FOUND,
                "text/plain",
                "Media unavailable"
            )
        val length = parcel.length
        if (session.method == NanoHTTPD.Method.HEAD) {
            val response = NanoHTTPD.newFixedLengthResponse(
                NanoHTTPD.Response.Status.OK,
                contentType,
                null as java.io.InputStream?,
                length
            )
            response.addHeader("Accept-Ranges", "bytes")
            response.addHeader("Content-Length", length.toString())
            parcel.close()
            return response
        }
        val rangeHeader = session.headers["range"]
        return try {
            if (rangeHeader != null) {
                val range = parseRange(rangeHeader, length)
                val start = range.first
                val end = range.second
                val bodyLength = end - start + 1
                val input = context.contentResolver.openInputStream(uri)
                    ?: throw IllegalStateException("Could not open media")
                input.skip(start)
                val response = NanoHTTPD.newFixedLengthResponse(
                    NanoHTTPD.Response.Status.PARTIAL_CONTENT,
                    contentType,
                    input,
                    bodyLength
                )
                response.addHeader("Accept-Ranges", "bytes")
                response.addHeader("Content-Range", "bytes $start-$end/$length")
                response.addHeader("Content-Length", bodyLength.toString())
                response
            } else {
                val input = context.contentResolver.openInputStream(uri)
                    ?: throw IllegalStateException("Could not open media")
                val response = NanoHTTPD.newFixedLengthResponse(
                    NanoHTTPD.Response.Status.OK,
                    contentType,
                    input,
                    length
                )
                response.addHeader("Accept-Ranges", "bytes")
                response.addHeader("Content-Length", length.toString())
                response
            }
        } catch (_: Exception) {
            NanoHTTPD.newFixedLengthResponse(
                NanoHTTPD.Response.Status.INTERNAL_ERROR,
                "text/plain",
                "Streaming failed"
            )
        } finally {
            parcel.close()
        }
    }

    private fun parseRange(header: String, length: Long): Pair<Long, Long> {
        val match = Regex("bytes=(\\d*)-(\\d*)").find(header)
            ?: throw IllegalArgumentException("Invalid range")
        val startText = match.groupValues[1]
        val endText = match.groupValues[2]
        val start = if (startText.isNotBlank()) startText.toLong() else 0L
        val end = if (endText.isNotBlank()) minOf(endText.toLong(), length - 1) else length - 1
        if (start < 0 || start >= length || end < start) throw IllegalArgumentException("Invalid range")
        return Pair(start, end)
    }

    companion object {
        private const val INFO_ATTEMPT_WINDOW_MS = 60_000L
        private const val MAX_INFO_ATTEMPTS = 5
    }

    private fun mediaUri(context: Context, mediaId: String): Uri? {
        val id = mediaId.substringAfter(":").toLongOrNull() ?: return null
        val collection = if (mediaId.startsWith("video:")) {
            MediaStore.Video.Media.EXTERNAL_CONTENT_URI
        } else {
            MediaStore.Audio.Media.EXTERNAL_CONTENT_URI
        }
        return Uri.withAppendedPath(collection, id.toString())
    }
}
