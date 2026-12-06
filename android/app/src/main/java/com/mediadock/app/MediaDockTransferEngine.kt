package com.mediadock.app

import android.content.ContentResolver
import android.content.Context
import android.net.Uri
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.os.Build
import android.provider.DocumentsContract
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.Socket
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.spec.ECGenParameterSpec
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.ArrayDeque
import java.util.Date
import java.util.Locale
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import javax.net.ssl.KeyManagerFactory
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLServerSocket
import javax.net.ssl.SSLSocket
import javax.net.ssl.X509TrustManager
import javax.security.auth.x500.X500Principal
import kotlin.concurrent.thread

internal class MediaDockTransferEngine private constructor(context: Context) {
    private val appContext = context.applicationContext
    private val resolver: ContentResolver = appContext.contentResolver
    private val preferences =
        appContext.getSharedPreferences(PREFERENCES_NAME, Context.MODE_PRIVATE)
    private val ioExecutor = Executors.newFixedThreadPool(3)
    private val nsdManager =
        appContext.getSystemService(Context.NSD_SERVICE) as NsdManager
    private val deviceId: String = preferences.getString(KEY_DEVICE_ID, null)
        ?: UUID.randomUUID().toString().also {
            preferences.edit().putString(KEY_DEVICE_ID, it).apply()
        }

    @Volatile private var eventSink: ((JSObject) -> Unit)? = null
    @Volatile private var receiving = false
    @Volatile private var pairCode: String? = null
    @Volatile private var pairCodeExpiresAt = 0L
    @Volatile private var serverSocket: SSLServerSocket? = null
    @Volatile private var acceptThread: Thread? = null
    @Volatile private var discoveryListener: NsdManager.DiscoveryListener? = null
    @Volatile private var registrationListener: NsdManager.RegistrationListener? = null
    @Volatile private var restartDiscoveryAfterStop = false

    private val devices = ConcurrentHashMap<String, TransferDevice>()
    private val serviceIds = ConcurrentHashMap<String, String>()
    private val pendingRequests = ConcurrentHashMap<String, IncomingRequest>()
    private val activeSockets = ConcurrentHashMap<String, Socket>()
    private val activeTransferIds = ConcurrentHashMap.newKeySet<String>()
    private val cancelledTransfers = ConcurrentHashMap.newKeySet<String>()
    private val authAttempts = ConcurrentHashMap<String, ArrayDeque<Long>>()
    private val authAttemptLock = Any()
    @Volatile private var lastNotificationUpdateAt = 0L

    init {
        reconcileHistoryOnStartup()
    }

    @Synchronized
    fun setEventSink(sink: ((JSObject) -> Unit)?) {
        eventSink = sink
    }

    @Synchronized
    fun startDiscovery() {
        if (discoveryListener != null) return
        devices.clear()
        serviceIds.clear()
        val listener = object : NsdManager.DiscoveryListener {
            override fun onDiscoveryStarted(serviceType: String) {
                emit("discovery", "active" to true)
            }

            override fun onServiceFound(serviceInfo: NsdServiceInfo) {
                if (!serviceInfo.serviceType.contains(SERVICE_TYPE.removeSuffix("."))) return
                try {
                    nsdManager.resolveService(serviceInfo, object : NsdManager.ResolveListener {
                        override fun onResolveFailed(info: NsdServiceInfo, errorCode: Int) = Unit

                        override fun onServiceResolved(info: NsdServiceInfo) {
                            val attributes = info.attributes ?: return
                            val id = attributes["id"]?.toString(Charsets.UTF_8) ?: return
                            if (id == deviceId) return
                            val fingerprint =
                                attributes["fp"]?.toString(Charsets.UTF_8) ?: return
                            val name = attributes["name"]?.toString(Charsets.UTF_8)
                                ?.takeIf { it.isNotBlank() } ?: info.serviceName
                            val address = info.host?.hostAddress ?: return
                            val device = TransferDevice(
                                deviceId = id,
                                name = name,
                                address = address,
                                port = info.port,
                                fingerprint = fingerprint
                            )
                            devices[id] = device
                            serviceIds[info.serviceName] = id
                            emitDevice(device)
                        }
                    })
                } catch (_: IllegalArgumentException) {
                    Unit
                }
            }

            override fun onServiceLost(serviceInfo: NsdServiceInfo) {
                val id = serviceIds.remove(serviceInfo.serviceName) ?: return
                devices.remove(id)?.let { emit("device-lost", "deviceId" to id) }
            }

            override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) {
                stopDiscoveryInternal()
                emit("error", "message" to "Nearby-device discovery could not start.")
            }

            override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) {
                stopDiscoveryInternal()
                emit("error", "message" to "Nearby-device discovery could not stop.")
            }

            override fun onDiscoveryStopped(serviceType: String) {
                discoveryListener = null
                emit("discovery", "active" to false)
                if (restartDiscoveryAfterStop) {
                    restartDiscoveryAfterStop = false
                    startDiscovery()
                }
            }
        }
        discoveryListener = listener
        nsdManager.discoverServices(SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, listener)
    }

    @Synchronized
    fun stopDiscovery() {
        restartDiscoveryAfterStop = false
        stopDiscoveryInternal()
        devices.clear()
        serviceIds.clear()
    }

    @Synchronized
    fun refreshDiscovery() {
        devices.clear()
        serviceIds.clear()
        val listener = discoveryListener
        if (listener == null) {
            startDiscovery()
            return
        }
        restartDiscoveryAfterStop = true
        try {
            nsdManager.stopServiceDiscovery(listener)
        } catch (_: IllegalArgumentException) {
            discoveryListener = null
            restartDiscoveryAfterStop = false
            startDiscovery()
        }
    }

    @Synchronized
    fun startReceiving(): JSObject {
        if (receiving && serverSocket?.isClosed == false) return getState()
        val sslContext = createServerSslContext()
        val socket = sslContext.serverSocketFactory.createServerSocket(0) as SSLServerSocket
        socket.reuseAddress = true
        socket.soTimeout = 1000
        socket.enabledProtocols = supportedTlsProtocols(socket.enabledProtocols)
        serverSocket = socket
        pairCode = newPairCode()
        pairCodeExpiresAt = System.currentTimeMillis() + PAIR_CODE_LIFETIME_MS
        receiving = true

        val listener = object : NsdManager.RegistrationListener {
            override fun onServiceRegistered(info: NsdServiceInfo) {
                emit("receiving", "enabled" to true)
            }

            override fun onRegistrationFailed(info: NsdServiceInfo, errorCode: Int) {
                stopReceiving()
                stopServiceIfIdle()
                emit("error", "message" to "This device could not be advertised on the local network.")
            }

            override fun onServiceUnregistered(info: NsdServiceInfo) = Unit

            override fun onUnregistrationFailed(info: NsdServiceInfo, errorCode: Int) = Unit
        }
        registrationListener = listener
        val serviceInfo = NsdServiceInfo().apply {
            serviceName = "MediaDock-${deviceId.take(8)}"
            serviceType = SERVICE_TYPE
            port = socket.localPort
            setAttribute("id", deviceId)
            setAttribute("name", Build.MODEL.take(60))
            setAttribute("fp", certificateFingerprint())
            setAttribute("v", PROTOCOL_VERSION.toString())
        }
        nsdManager.registerService(
            serviceInfo,
            NsdManager.PROTOCOL_DNS_SD,
            listener
        )

        acceptThread = thread(name = "MediaDockTransferAccept", isDaemon = true) {
            while (receiving && !Thread.currentThread().isInterrupted) {
                try {
                    val client = socket.accept() as SSLSocket
                    client.soTimeout = HANDSHAKE_TIMEOUT_MS
                    val connectionId = "connection-${UUID.randomUUID()}"
                    activeSockets[connectionId] = client
                    ioExecutor.execute { handleIncomingSocket(client, connectionId) }
                } catch (_: java.net.SocketTimeoutException) {
                    Unit
                } catch (_: Exception) {
                    if (receiving && !socket.isClosed) {
                        emit("error", "message" to "The transfer listener stopped unexpectedly.")
                    }
                    break
                }
            }
        }
        return getState()
    }

    @Synchronized
    fun stopReceiving() {
        receiving = false
        pairCode = null
        pairCodeExpiresAt = 0
        serverSocket?.close()
        serverSocket = null
        acceptThread?.interrupt()
        acceptThread = null
        registrationListener?.let {
            try {
                nsdManager.unregisterService(it)
            } catch (_: IllegalArgumentException) {
                Unit
            }
        }
        registrationListener = null
        emit("receiving", "enabled" to false)
    }

    @Synchronized
    fun renewPairingCode(): JSObject {
        if (!receiving) throw TransferException("Turn on receiving before creating a pairing code.")
        pairCode = newPairCode()
        pairCodeExpiresAt = System.currentTimeMillis() + PAIR_CODE_LIFETIME_MS
        return getState()
    }

    fun sendFiles(deviceId: String, pairingCode: String, fileIds: List<String>): String {
        val target = devices[deviceId]
            ?: throw TransferException("That nearby device is no longer available. Scan again.")
        require(fileIds.isNotEmpty()) { "Select at least one file to send." }
        require(fileIds.size <= MAX_FILES) { "A transfer can contain at most $MAX_FILES files." }
        val id = UUID.randomUUID().toString()
        val refs = fileIds.map { sourceFile(it) }
        activeTransferIds.add(id)
        val total = refs.sumOf { it.sizeBytes.coerceAtLeast(0) }
        saveHistory(
            historyEntry(
                id = id,
                peerName = target.name,
                direction = "sent",
                fileNames = refs.map { it.name },
                sizeBytes = total,
                status = "preparing"
            )
        )
        emitTransfer(
            "transfer-update",
            id,
            "sent",
            target.name,
            refs.map { it.name },
            total,
            0,
            "preparing"
        )
        ioExecutor.execute {
            val socketHolder = arrayOfNulls<Socket>(1)
            var transferStage = "preparing file checksums"
            try {
                val files = refs.map { source ->
                    val digest = digestUri(source.uri, id)
                    TransferFile(
                        id = source.id,
                        name = source.name,
                        mimeType = source.mimeType,
                        sizeBytes = digest.first,
                        sha256 = digest.second,
                        uri = source.uri
                    )
                }
                val verifiedTotal = files.sumOf { it.sizeBytes }
                saveHistory(
                    historyEntry(
                        id,
                        target.name,
                        "sent",
                        files.map { it.name },
                        verifiedTotal,
                        "connecting"
                    )
                )
                ensureNotCancelled(id)
                transferStage = "connecting to ${target.name}"
                emitTransfer(
                    "transfer-update",
                    id,
                    "sent",
                    target.name,
                    files.map { it.name },
                    verifiedTotal,
                    0,
                    "connecting"
                )
                val rawSocket = Socket()
                socketHolder[0] = rawSocket
                activeSockets[id] = rawSocket
                ensureNotCancelled(id)
                rawSocket.connect(
                    java.net.InetSocketAddress(target.address, target.port),
                    CONNECT_TIMEOUT_MS
                )
                transferStage = "establishing a secure connection to ${target.name}"
                val socket = createPinnedClient(target.fingerprint).socketFactory.createSocket(
                    rawSocket,
                    target.address,
                    target.port,
                    true
                ) as SSLSocket
                socketHolder[0] = socket
                activeSockets[id] = socket
                ensureNotCancelled(id)
                socket.soTimeout = SOCKET_TIMEOUT_MS
                socket.enabledProtocols = supportedTlsProtocols(socket.enabledProtocols)
                socket.startHandshake()

                transferStage = "requesting approval from ${target.name}"
                writeJson(
                    socket.outputStream,
                    JSONObject()
                        .put("type", "transfer-request")
                        .put("version", PROTOCOL_VERSION)
                        .put("transferId", id)
                        .put("senderId", deviceId)
                        .put("senderName", Build.MODEL.take(60))
                        .put("pairingCode", pairingCode)
                        .put("files", JSONArray().apply {
                            files.forEach { file ->
                                put(
                                    JSONObject()
                                        .put("name", file.name)
                                        .put("mimeType", file.mimeType)
                                        .put("sizeBytes", file.sizeBytes)
                                        .put("sha256", file.sha256)
                                )
                            }
                        })
                )
                val approval = readJson(socket.inputStream)
                if (!approval.optBoolean("accepted")) {
                    throw TransferException(
                        approval.optString("message").ifBlank { "The receiver declined this transfer." }
                    )
                }
                saveHistory(
                    historyEntry(
                        id,
                        target.name,
                        "sent",
                        files.map { it.name },
                        verifiedTotal,
                        "transferring"
                    )
                )
                var transferred = 0L
                files.forEach { file ->
                    transferStage = "sending ${file.name} to ${target.name}"
                    resolver.openInputStream(file.uri ?: throw TransferException("The selected file is no longer available."))?.use { input ->
                        transferBytes(
                            input,
                            socket.outputStream,
                            file.sizeBytes,
                            transferred,
                            verifiedTotal
                        ) { current ->
                            emitTransfer(
                                "transfer-update",
                                id,
                                "sent",
                                target.name,
                                files.map { it.name },
                                verifiedTotal,
                                current,
                                "transferring"
                            )
                        }
                    } ?: throw TransferException("The selected file is no longer available.")
                    transferStage = "waiting for ${target.name} to verify ${file.name}"
                    val result = readJson(socket.inputStream)
                    if (!result.optBoolean("verified")) {
                        throw TransferException(
                            result.optString("message").ifBlank { "The receiver could not verify a file." }
                        )
                    }
                    transferred += file.sizeBytes
                }
                finishTransfer(id, target.name, "sent", files.map { it.name }, verifiedTotal, "completed")
            } catch (error: Exception) {
                val cancelled = cancelledTransfers.remove(id)
                val status = if (cancelled) "cancelled" else "failed"
                finishTransfer(
                    id,
                    target.name,
                    "sent",
                    refs.map { it.name },
                    total,
                    status,
                    "$transferStage: ${error.message ?: "The transfer failed."}"
                )
            } finally {
                activeSockets.remove(id)?.closeQuietly()
                socketHolder[0]?.closeQuietly()
                cancelledTransfers.remove(id)
                activeTransferIds.remove(id)
                stopServiceIfIdle()
            }
        }
        return id
    }

    fun acceptTransfer(transferId: String) {
        val request = pendingRequests[transferId]
            ?: throw TransferException("This incoming transfer is no longer waiting.")
        if (preferences.getString(KEY_RECEIVE_TREE_URI, null).isNullOrBlank()) {
            throw TransferException("Choose a destination folder before accepting files.")
        }
        request.accepted = true
        request.decision.countDown()
    }

    fun rejectTransfer(transferId: String) {
        val request = pendingRequests[transferId]
            ?: throw TransferException("This incoming transfer is no longer waiting.")
        request.accepted = false
        request.decision.countDown()
    }

    fun cancelTransfer(transferId: String) {
        if (!activeTransferIds.contains(transferId) && !pendingRequests.containsKey(transferId)) return
        cancelledTransfers.add(transferId)
        pendingRequests[transferId]?.let {
            it.accepted = false
            it.decision.countDown()
        }
        activeSockets[transferId]?.closeQuietly()
    }

    fun getState(): JSObject {
        val result = JSObject()
        val deviceArray = JSArray()
        devices.values.sortedBy { it.name.lowercase(Locale.ROOT) }.forEach { deviceArray.put(it.toJs()) }
        result.put("devices", deviceArray)
        result.put("isDiscovering", discoveryListener != null)
        result.put("isReceiving", receiving && serverSocket?.isClosed == false)
        result.put("pairingCode", pairCode)
        result.put("pairCodeExpiresAt", pairCodeExpiresAt)
        result.put("deviceId", deviceId)
        result.put("deviceName", Build.MODEL)
        result.put("port", serverSocket?.localPort ?: 0)
        result.put("fingerprint", if (receiving) certificateFingerprint() else null)
        result.put("localAddress", getLocalAddress())
        result.put("receiveFolderName", preferences.getString(KEY_RECEIVE_FOLDER_NAME, null))
        result.put("selectedFiles", getSelectedFiles())
        result.put("history", getHistory())
        val incoming = JSArray()
        pendingRequests.values.forEach { request ->
            val files = JSArray()
            request.files.forEach { file ->
                files.put(
                    JSObject()
                        .put("name", file.name)
                        .put("mimeType", file.mimeType)
                        .put("sizeBytes", file.sizeBytes)
                )
            }
            incoming.put(
                JSObject()
                    .put("transferId", request.id)
                    .put("senderName", request.senderName)
                    .put("files", files)
                    .put("totalBytes", request.totalBytes)
            )
        }
        result.put("incomingRequests", incoming)
        return result
    }

    fun getSelectedFiles(): JSArray {
        val selected = JSArray()
        for ((key, value) in preferences.all) {
            if (!key.startsWith(KEY_FILE_PREFIX) || value !is String) continue
            try {
                selected.put(JSONObject(value).apply { remove("uri") })
            } catch (_: Exception) {
                Unit
            }
        }
        return selected
    }

    fun getHistory(): JSArray {
        val history = try {
            JSONArray(preferences.getString(KEY_HISTORY, "[]"))
        } catch (_: Exception) {
            JSONArray()
        }
        return JSArray(history.toString())
    }

    fun clearHistory(transferId: String?) {
        val history = try {
            JSONArray(preferences.getString(KEY_HISTORY, "[]"))
        } catch (_: Exception) {
            JSONArray()
        }
        val retained = JSONArray()
        for (index in 0 until history.length()) {
            val item = history.optJSONObject(index) ?: continue
            if (transferId == null) continue
            if (item.optString("id") != transferId) retained.put(item)
        }
        preferences.edit().putString(KEY_HISTORY, retained.toString()).apply()
    }

    fun removeSelectedFile(id: String) {
        val key = KEY_FILE_PREFIX + id
        val saved = preferences.getString(key, null)
            ?: throw TransferException("That selected file is no longer in the list.")
        val uri = android.net.Uri.parse(JSONObject(saved).getString("uri"))
        resolver.releasePersistableUriPermission(
            uri,
            android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION
        )
        preferences.edit().remove(key).apply()
    }

    fun isBusy(): Boolean = activeSockets.isNotEmpty() || pendingRequests.isNotEmpty()

    fun isReceiving(): Boolean = receiving

    private fun handleIncomingSocket(socket: SSLSocket, connectionId: String) {
        var transferId: String? = null
        var pending: IncomingRequest? = null
        try {
            socket.startHandshake()
            socket.soTimeout = SOCKET_TIMEOUT_MS
            val request = readJson(socket.inputStream)
            if (request.optString("type") != "transfer-request" ||
                request.optInt("version") != PROTOCOL_VERSION
            ) {
                writeJson(socket.outputStream, response(false, "Unsupported transfer protocol."))
                return
            }
            val address = socket.inetAddress.hostAddress ?: "unknown"
            if (!isPairAttemptAllowed(address)) {
                writeJson(socket.outputStream, response(false, "Too many pairing attempts. Try again shortly."))
                return
            }
            val currentCode = pairCode
            val suppliedCode = request.optString("pairingCode")
            if (!receiving || currentCode == null ||
                System.currentTimeMillis() > pairCodeExpiresAt ||
                !MessageDigest.isEqual(
                    currentCode.toByteArray(Charsets.UTF_8),
                    suppliedCode.toByteArray(Charsets.UTF_8)
                )
            ) {
                recordPairAttempt(address)
                writeJson(socket.outputStream, response(false, "The pairing code is invalid or expired."))
                return
            }
            val files = request.optJSONArray("files")
                ?: throw TransferException("The sender did not provide a file list.")
            if (files.length() !in 1..MAX_FILES) {
                throw TransferException("The transfer contains an invalid number of files.")
            }
            val manifests = (0 until files.length()).map { index ->
                val item = files.getJSONObject(index)
                val name = safeFileName(item.optString("name"))
                val size = item.optLong("sizeBytes", -1)
                val hash = item.optString("sha256")
                if (size < 0 || !hash.matches(Regex("^[a-fA-F0-9]{64}$"))) {
                    throw TransferException("The sender provided invalid file details.")
                }
                TransferFile(
                    id = "",
                    name = name,
                    mimeType = item.optString("mimeType").ifBlank { "application/octet-stream" },
                    sizeBytes = size,
                    sha256 = hash.lowercase(Locale.ROOT),
                    uri = null
                )
            }
            var totalBytes = 0L
            manifests.forEach { file ->
                if (file.sizeBytes > Long.MAX_VALUE - totalBytes) {
                    throw TransferException("The selected files exceed the supported transfer size.")
                }
                totalBytes += file.sizeBytes
            }
            val incomingId = request.optString("transferId").takeIf { it.isNotBlank() }
                ?: UUID.randomUUID().toString()
            if (!incomingId.matches(Regex("^[a-fA-F0-9-]{36}$")) ||
                activeTransferIds.contains(incomingId)
            ) {
                throw TransferException("The sender provided an invalid transfer identifier.")
            }
            transferId = incomingId
            val senderName = request.optString("senderName").ifBlank { "Nearby device" }.take(60)
            val incoming = IncomingRequest(
                id = incomingId,
                senderName = senderName,
                files = manifests,
                totalBytes = totalBytes
            )
            pending = incoming
            activeTransferIds.add(incomingId)
            pendingRequests[incomingId] = incoming
            activeSockets[incomingId] = socket
            activeSockets.remove(connectionId)
            saveHistory(
                historyEntry(
                    incomingId,
                    senderName,
                    "received",
                    manifests.map { it.name },
                    totalBytes,
                    "waiting"
                )
            )
            MediaDockTransferService.update(appContext, "Incoming transfer from $senderName")
            emitIncomingRequest(incoming)
            MediaDockTransferService.notifyIncomingRequest(
                appContext,
                incomingId,
                senderName
            )
            emitTransfer(
                "transfer-update",
                incomingId,
                "received",
                senderName,
                manifests.map { it.name },
                totalBytes,
                0,
                "waiting"
            )
            val decided = incoming.decision.await(APPROVAL_TIMEOUT_MS, TimeUnit.MILLISECONDS)
            pendingRequests.remove(incomingId)
            if (!decided || !incoming.accepted) {
                val cancelled = cancelledTransfers.remove(incomingId)
                val status = if (cancelled) "cancelled" else "declined"
                writeJson(
                    socket.outputStream,
                    response(false, if (cancelled) "The receiver cancelled this transfer." else "The receiver declined this transfer.")
                )
                finishTransfer(
                    incomingId,
                    senderName,
                    "received",
                    manifests.map { it.name },
                    totalBytes,
                    status
                )
                return
            }
            val preparedFiles = prepareReceiveFiles(socket, incoming)
            receiveFiles(socket, incoming, preparedFiles)
        } catch (error: Exception) {
            val failureMessage =
                error.message ?: "The transfer request could not be processed."
            if (pending == null || !pending.accepted) {
                try {
                    writeJson(
                        socket.outputStream,
                        response(false, failureMessage)
                    )
                } catch (_: Exception) {
                    Unit
                }
            }
            transferId?.let { id ->
                pendingRequests.remove(id)
                pending?.let {
                    finishTransfer(
                        id,
                        it.senderName,
                        "received",
                        it.files.map { file -> file.name },
                        it.totalBytes,
                        if (cancelledTransfers.remove(id)) "cancelled" else "failed",
                        failureMessage
                    )
                }
            }
            if (error !is java.net.SocketException) {
                emit("error", "message" to (error.message ?: "An incoming transfer failed."))
            }
        } finally {
            socket.closeQuietly()
            activeSockets.remove(connectionId)
            transferId?.let { activeSockets.remove(it) }
            transferId?.let { MediaDockTransferService.clearIncomingRequest(appContext, it) }
            transferId?.let { activeTransferIds.remove(it) }
            transferId?.let { cancelledTransfers.remove(it) }
            stopServiceIfIdle()
        }
    }

    private fun prepareReceiveFiles(
        socket: SSLSocket,
        request: IncomingRequest
    ): PreparedReceiveFiles {
        val preparedFiles = mutableListOf<PreparedReceiveFile>()
        try {
            val treeUri = preferences.getString(KEY_RECEIVE_TREE_URI, null)
                ?.let(Uri::parse)
                ?: throw TransferException("Choose a destination folder before accepting files.")
            val parent = DocumentsContract.buildDocumentUriUsingTree(
                treeUri,
                DocumentsContract.getTreeDocumentId(treeUri)
            )
            request.files.forEach { file ->
                val temporaryName = ".${file.name}.${request.id.take(8)}.part"
                val temporaryUri = DocumentsContract.createDocument(
                    resolver,
                    parent,
                    file.mimeType,
                    temporaryName
                ) ?: throw TransferException(
                    "The destination folder could not create a temporary file for ${file.name}."
                )
                preparedFiles.add(PreparedReceiveFile(file, temporaryUri))
                resolver.openOutputStream(temporaryUri, "w")?.use { }
                    ?: throw TransferException(
                        "The destination folder could not open a temporary file for ${file.name}."
                    )
            }
            return PreparedReceiveFiles(treeUri, preparedFiles)
        } catch (error: Exception) {
            preparedFiles.forEach { prepared ->
                try {
                    DocumentsContract.deleteDocument(resolver, prepared.temporaryUri)
                } catch (_: Exception) {
                    Unit
                }
            }
            try {
                writeJson(
                    socket.outputStream,
                    response(false, error.message ?: "The destination folder is not writable.")
                )
            } catch (_: Exception) {
                Unit
            }
            throw error
        }
    }

    private fun receiveFiles(
        socket: SSLSocket,
        request: IncomingRequest,
        prepared: PreparedReceiveFiles
    ) {
        var received = 0L
        val total = request.totalBytes
        val input = socket.inputStream
        try {
            writeJson(socket.outputStream, response(true))
            emitTransfer(
                "transfer-update",
                request.id,
                "received",
                request.senderName,
                request.files.map { it.name },
                total,
                0,
                "transferring"
            )
            prepared.files.forEach { preparedFile ->
                val file = preparedFile.file
                val temporaryUri = preparedFile.temporaryUri
                try {
                    val digest = MessageDigest.getInstance("SHA-256")
                    resolver.openOutputStream(temporaryUri, "w")?.use { output ->
                        copyAndDigest(
                            input,
                            output,
                            file.sizeBytes,
                            received,
                            total,
                            digest
                        ) { current ->
                            emitTransfer(
                                "transfer-update",
                                request.id,
                                "received",
                                request.senderName,
                                request.files.map { it.name },
                                total,
                                current,
                                "transferring"
                            )
                        }
                    } ?: throw TransferException("The destination file could not be opened.")
                    val actualHash = digest.digest().toHex()
                    if (!MessageDigest.isEqual(
                            file.sha256.toByteArray(Charsets.UTF_8),
                            actualHash.toByteArray(Charsets.UTF_8)
                        )
                    ) {
                        throw TransferException("${file.name} failed its SHA-256 integrity check.")
                    }
                    val finalName = uniqueName(prepared.treeUri, file.name)
                    val renamed = DocumentsContract.renameDocument(resolver, temporaryUri, finalName)
                        ?: throw TransferException("${file.name} could not be saved in the selected folder.")
                    val verified = JSONObject()
                        .put("verified", true)
                        .put("name", finalName)
                    writeJson(socket.outputStream, verified)
                    received += file.sizeBytes
                    emit("file-received", "name" to finalName, "uri" to renamed.toString())
                } catch (error: Exception) {
                    try {
                        writeJson(socket.outputStream, response(false, error.message ?: "The file could not be saved."))
                    } catch (_: Exception) {
                        Unit
                    }
                    throw error
                }
            }
        } catch (error: Exception) {
            prepared.files.forEach { preparedFile ->
                try {
                    DocumentsContract.deleteDocument(resolver, preparedFile.temporaryUri)
                } catch (_: Exception) {
                    Unit
                }
            }
            throw error
        }
        finishTransfer(
            request.id,
            request.senderName,
            "received",
            request.files.map { it.name },
            total,
            "completed"
        )
    }

    private fun createPinnedClient(expectedFingerprint: String): SSLContext {
        require(expectedFingerprint.matches(Regex("^[a-fA-F0-9]{64}$"))) {
            "The discovered device has an invalid security fingerprint."
        }
        val expected = expectedFingerprint.lowercase(Locale.ROOT)
        val trustManager = object : X509TrustManager {
            override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) = Unit

            override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
                val certificate = chain?.firstOrNull()
                    ?: throw CertificateException("The peer did not provide a TLS certificate.")
                val actual = sha256(certificate.encoded)
                if (!MessageDigest.isEqual(
                        expected.toByteArray(Charsets.UTF_8),
                        actual.toByteArray(Charsets.UTF_8)
                    )
                ) {
                    throw CertificateException("The peer certificate did not match the discovered device.")
                }
            }

            override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
        }
        return SSLContext.getInstance("TLS").apply {
            init(null, arrayOf(trustManager), SecureRandom())
        }
    }

    private fun createServerSslContext(): SSLContext {
        val keyStore = KeyStore.getInstance(ANDROID_KEY_STORE)
        keyStore.load(null)
        if (!keyStore.containsAlias(CERTIFICATE_ALIAS)) {
            val generator = KeyPairGenerator.getInstance(
                KeyProperties.KEY_ALGORITHM_EC,
                ANDROID_KEY_STORE
            )
            val now = System.currentTimeMillis()
            generator.initialize(
                KeyGenParameterSpec.Builder(
                    CERTIFICATE_ALIAS,
                    KeyProperties.PURPOSE_SIGN or KeyProperties.PURPOSE_VERIFY
                )
                    .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                    .setDigests(KeyProperties.DIGEST_SHA256)
                    .setCertificateSubject(X500Principal("CN=MediaDock Transfer"))
                    .setCertificateSerialNumber(java.math.BigInteger.ONE)
                    .setCertificateNotBefore(Date(now - TimeUnit.DAYS.toMillis(1)))
                    .setCertificateNotAfter(Date(now + TimeUnit.DAYS.toMillis(3650)))
                    .build()
            )
            generator.generateKeyPair()
            keyStore.load(null)
        }
        val keyManagers = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm())
        keyManagers.init(keyStore, null)
        return SSLContext.getInstance("TLS").apply {
            init(keyManagers.keyManagers, null, SecureRandom())
        }
    }

    private fun certificateFingerprint(): String {
        val keyStore = KeyStore.getInstance(ANDROID_KEY_STORE)
        keyStore.load(null)
        val certificate = keyStore.getCertificate(CERTIFICATE_ALIAS)
            ?: throw TransferException("The transfer security certificate is unavailable.")
        return sha256(certificate.encoded)
    }

    private fun sourceFile(id: String): SourceFile {
        require(id.matches(Regex("^[a-fA-F0-9-]{36}$"))) { "A selected file reference is invalid." }
        val raw = preferences.getString(KEY_FILE_PREFIX + id, null)
            ?: throw TransferException("A selected file is no longer available. Select it again.")
        val saved = JSONObject(raw)
        return SourceFile(
            id = id,
            name = safeFileName(saved.getString("name")),
            mimeType = saved.optString("mimeType").ifBlank { "application/octet-stream" },
            sizeBytes = saved.optLong("sizeBytes", -1),
            uri = android.net.Uri.parse(saved.getString("uri"))
        )
    }

    private fun digestUri(uri: android.net.Uri, transferId: String): Pair<Long, String> {
        val digest = MessageDigest.getInstance("SHA-256")
        var count = 0L
        resolver.openInputStream(uri)?.use { input ->
            val buffer = ByteArray(BUFFER_SIZE)
            while (true) {
                ensureNotCancelled(transferId)
                val read = input.read(buffer)
                if (read < 0) break
                digest.update(buffer, 0, read)
                count += read
            }
        } ?: throw TransferException("The selected file is no longer readable.")
        return count to digest.digest().toHex()
    }

    private fun ensureNotCancelled(transferId: String) {
        if (cancelledTransfers.contains(transferId)) {
            throw TransferException("Transfer cancelled by user.")
        }
    }

    private fun isPairAttemptAllowed(address: String): Boolean {
        val now = System.currentTimeMillis()
        synchronized(authAttemptLock) {
            val attempts = authAttempts.getOrPut(address) { ArrayDeque() }
            while (attempts.isNotEmpty() && now - attempts.first() > AUTH_WINDOW_MS) {
                attempts.removeFirst()
            }
            return attempts.size < MAX_PAIR_ATTEMPTS
        }
    }

    private fun recordPairAttempt(address: String) {
        synchronized(authAttemptLock) {
            authAttempts.getOrPut(address) { ArrayDeque() }.addLast(System.currentTimeMillis())
        }
    }

    private fun transferBytes(
        input: InputStream,
        output: OutputStream,
        byteCount: Long,
        alreadyTransferred: Long,
        totalBytes: Long,
        onProgress: (Long) -> Unit
    ) {
        val buffer = ByteArray(BUFFER_SIZE)
        var remaining = byteCount
        var lastUpdate = 0L
        while (remaining > 0) {
            val read = input.read(buffer, 0, minOf(buffer.size.toLong(), remaining).toInt())
            if (read < 0) throw TransferException("The selected file ended before it could be sent.")
            output.write(buffer, 0, read)
            remaining -= read
            val transferred = byteCount - remaining + alreadyTransferred
            val now = System.currentTimeMillis()
            if (now - lastUpdate >= PROGRESS_INTERVAL_MS || remaining == 0L) {
                onProgress(transferred.coerceAtMost(totalBytes))
                lastUpdate = now
            }
        }
        output.flush()
    }

    private fun copyAndDigest(
        input: InputStream,
        output: OutputStream,
        byteCount: Long,
        alreadyTransferred: Long,
        totalBytes: Long,
        digest: MessageDigest,
        onProgress: (Long) -> Unit
    ) {
        val buffer = ByteArray(BUFFER_SIZE)
        var remaining = byteCount
        var lastUpdate = 0L
        while (remaining > 0) {
            val read = input.read(buffer, 0, minOf(buffer.size.toLong(), remaining).toInt())
            if (read < 0) throw TransferException("The incoming file ended before it was complete.")
            output.write(buffer, 0, read)
            digest.update(buffer, 0, read)
            remaining -= read
            val transferred = byteCount - remaining + alreadyTransferred
            val now = System.currentTimeMillis()
            if (now - lastUpdate >= PROGRESS_INTERVAL_MS || remaining == 0L) {
                onProgress(transferred.coerceAtMost(totalBytes))
                lastUpdate = now
            }
        }
        output.flush()
    }

    private fun uniqueName(treeUri: android.net.Uri, requestedName: String): String {
        val parentId = DocumentsContract.getTreeDocumentId(treeUri)
        val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentId)
        val names = HashSet<String>()
        resolver.query(
            childrenUri,
            arrayOf(DocumentsContract.Document.COLUMN_DISPLAY_NAME),
            null,
            null,
            null
        )?.use { cursor ->
            val index = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME)
            while (cursor.moveToNext()) {
                if (index >= 0) names.add(cursor.getString(index).lowercase(Locale.ROOT))
            }
        }
        if (requestedName.lowercase(Locale.ROOT) !in names) return requestedName
        val dot = requestedName.lastIndexOf('.').takeIf { it > 0 } ?: requestedName.length
        val base = requestedName.substring(0, dot)
        val extension = requestedName.substring(dot)
        var suffix = 1
        while (true) {
            val candidate = "$base ($suffix)$extension"
            if (candidate.lowercase(Locale.ROOT) !in names) return candidate
            suffix++
        }
    }

    private fun finishTransfer(
        id: String,
        peerName: String,
        direction: String,
        fileNames: List<String>,
        sizeBytes: Long,
        status: String,
        error: String? = null
    ) {
        val entry = historyEntry(id, peerName, direction, fileNames, sizeBytes, status).apply {
            if (error != null) put("error", error)
        }
        saveHistory(entry)
        emitTransfer(
            "transfer-update",
            id,
            direction,
            peerName,
            fileNames,
            sizeBytes,
            if (status == "completed") sizeBytes else 0,
            status,
            error
        )
    }

    private fun historyEntry(
        id: String,
        peerName: String,
        direction: String,
        fileNames: List<String>,
        sizeBytes: Long,
        status: String
    ) = JSONObject()
        .put("id", id)
        .put("peerName", peerName)
        .put("direction", direction)
        .put("fileNames", JSONArray(fileNames))
        .put("sizeBytes", sizeBytes)
        .put("status", status)
        .put("updatedAt", System.currentTimeMillis())

    private fun saveHistory(entry: JSONObject) {
        val previous = try {
            JSONArray(preferences.getString(KEY_HISTORY, "[]"))
        } catch (_: Exception) {
            JSONArray()
        }
        val next = JSONArray()
        next.put(entry)
        for (index in 0 until previous.length()) {
            val old = previous.optJSONObject(index) ?: continue
            if (old.optString("id") == entry.optString("id")) continue
            next.put(old)
            if (next.length() >= HISTORY_LIMIT) break
        }
        preferences.edit().putString(KEY_HISTORY, next.toString()).apply()
    }

    private fun reconcileHistoryOnStartup() {
        val history = try {
            JSONArray(preferences.getString(KEY_HISTORY, "[]"))
        } catch (_: Exception) {
            JSONArray()
        }
        var changed = false
        for (index in 0 until history.length()) {
            val item = history.optJSONObject(index) ?: continue
            if (item.optString("status") !in ACTIVE_HISTORY_STATUSES) continue
            item.put("status", "failed")
            item.put("error", "The transfer was interrupted before it finished.")
            item.put("updatedAt", System.currentTimeMillis())
            changed = true
        }
        if (changed) preferences.edit().putString(KEY_HISTORY, history.toString()).apply()
    }

    private fun formatBytes(bytes: Long): String {
        if (bytes < 1024) return "$bytes B"
        val units = arrayOf("KB", "MB", "GB", "TB")
        var size = bytes.toDouble()
        var unit = -1
        do {
            size /= 1024
            unit++
        } while (size >= 1024 && unit < units.lastIndex)
        return String.format(Locale.ROOT, "%.1f %s", size, units[unit])
    }

    private fun emitTransfer(
        type: String,
        id: String,
        direction: String,
        peerName: String,
        fileNames: List<String>,
        totalBytes: Long,
        transferredBytes: Long,
        status: String,
        error: String? = null
    ) {
        val now = System.currentTimeMillis()
        if (status == "transferring" && now - lastNotificationUpdateAt >= NOTIFICATION_UPDATE_INTERVAL_MS) {
            lastNotificationUpdateAt = now
            MediaDockTransferService.update(
                appContext,
                "Transferring with $peerName · ${formatBytes(transferredBytes)} of ${formatBytes(totalBytes)}"
            )
        }
        emit(
            type,
            "transferId" to id,
            "direction" to direction,
            "peerName" to peerName,
            "fileNames" to JSONArray(fileNames),
            "totalBytes" to totalBytes,
            "transferredBytes" to transferredBytes,
            "status" to status,
            "error" to error
        )
    }

    private fun emitIncomingRequest(request: IncomingRequest) {
        val files = JSONArray().apply {
            request.files.forEach { file ->
                put(
                    JSONObject()
                        .put("name", file.name)
                        .put("mimeType", file.mimeType)
                        .put("sizeBytes", file.sizeBytes)
                )
            }
        }
        emit(
            "incoming-request",
            "transferId" to request.id,
            "senderName" to request.senderName,
            "files" to files,
            "totalBytes" to request.totalBytes,
            "expiresAt" to (System.currentTimeMillis() + APPROVAL_TIMEOUT_MS)
        )
    }

    private fun emitDevice(device: TransferDevice) {
        emit(
            "device-found",
            "device" to device.toJs()
        )
    }

    private fun emit(type: String, vararg values: Pair<String, Any?>) {
        val event = JSObject()
        event.put("type", type)
        values.forEach { (key, value) -> event.put(key, value) }
        eventSink?.invoke(event)
    }

    private fun stopDiscoveryInternal() {
        discoveryListener?.let {
            try {
                nsdManager.stopServiceDiscovery(it)
            } catch (_: IllegalArgumentException) {
                discoveryListener = null
            }
        }
    }

    private fun stopServiceIfIdle() {
        if (receiving || isBusy()) return
        appContext.stopService(
            android.content.Intent(appContext, MediaDockTransferService::class.java)
        )
    }

    private fun getLocalAddress(): String? {
        return try {
            LanAddress.getIpv4(appContext)
        } catch (_: Exception) {
            null
        }
    }

    private fun response(accepted: Boolean, message: String? = null): JSONObject =
        JSONObject().put("accepted", accepted).apply {
            if (message != null) put("message", message)
        }

    private fun writeJson(output: OutputStream, value: JSONObject) {
        output.write(value.toString().toByteArray(Charsets.UTF_8))
        output.write('\n'.code)
        output.flush()
    }

    private fun readJson(input: InputStream): JSONObject {
        val buffer = ByteArrayOutputStream()
        while (true) {
            val next = input.read()
            if (next < 0) throw TransferException("The peer closed the connection.")
            if (next == '\n'.code) break
            if (buffer.size() >= MAX_HEADER_BYTES) {
                throw TransferException("The peer sent an oversized protocol message.")
            }
            buffer.write(next)
        }
        return JSONObject(buffer.toString(Charsets.UTF_8.name()))
    }

    private fun safeFileName(name: String): String {
        val cleaned = name
            .replace(Regex("[\\\\/:*?\"<>|\\p{Cntrl}]"), "_")
            .trim()
            .trim('.')
            .take(180)
        if (cleaned.isBlank() || cleaned == "." || cleaned == "..") {
            throw TransferException("A file has an invalid name.")
        }
        return cleaned
    }

    private fun newPairCode(): String =
        (100000 + SecureRandom().nextInt(900000)).toString()

    private fun supportedTlsProtocols(available: Array<String>): Array<String> {
        val supported = available.filter { it == "TLSv1.3" || it == "TLSv1.2" }.toTypedArray()
        if (supported.isEmpty()) throw TransferException("This device does not support a compatible TLS version.")
        return supported
    }

    private fun sha256(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).toHex()

    private fun ByteArray.toHex(): String = joinToString("") { "%02x".format(it) }

    private fun Socket.closeQuietly() {
        try {
            close()
        } catch (_: Exception) {
            Unit
        }
    }

    private data class TransferDevice(
        val deviceId: String,
        val name: String,
        val address: String,
        val port: Int,
        val fingerprint: String
    ) {
        fun toJs() = JSObject().apply {
            put("deviceId", deviceId)
            put("name", name)
            put("address", address)
            put("port", port)
            put("fingerprint", fingerprint)
        }
    }

    private data class SourceFile(
        val id: String,
        val name: String,
        val mimeType: String,
        val sizeBytes: Long,
        val uri: android.net.Uri
    )

    private data class TransferFile(
        val id: String,
        val name: String,
        val mimeType: String,
        val sizeBytes: Long,
        val sha256: String,
        val uri: android.net.Uri?
    )

    private data class PreparedReceiveFile(
        val file: TransferFile,
        val temporaryUri: Uri
    )

    private data class PreparedReceiveFiles(
        val treeUri: Uri,
        val files: List<PreparedReceiveFile>
    )

    private data class IncomingRequest(
        val id: String,
        val senderName: String,
        val files: List<TransferFile>,
        val totalBytes: Long,
        val decision: CountDownLatch = CountDownLatch(1),
        @Volatile var accepted: Boolean = false
    )

    private class TransferException(message: String) : Exception(message)

    companion object {
        const val SERVICE_TYPE = "_mediadock-transfer._tcp."
        private const val PREFERENCES_NAME = "mediadock-transfer"
        private const val KEY_DEVICE_ID = "deviceId"
        private const val KEY_HISTORY = "history"
        private const val KEY_RECEIVE_TREE_URI = "receiveTreeUri"
        private const val KEY_RECEIVE_FOLDER_NAME = "receiveFolderName"
        private const val KEY_FILE_PREFIX = "file:"
        private const val ANDROID_KEY_STORE = "AndroidKeyStore"
        private const val CERTIFICATE_ALIAS = "mediadock-transfer-tls-ec-v2"
        private const val PROTOCOL_VERSION = 1
        private const val MAX_FILES = 100
        private const val HISTORY_LIMIT = 100
        private const val MAX_HEADER_BYTES = 1024 * 1024
        private const val BUFFER_SIZE = 64 * 1024
        private const val CONNECT_TIMEOUT_MS = 15_000
        private const val HANDSHAKE_TIMEOUT_MS = 15_000
        private const val SOCKET_TIMEOUT_MS = 120_000
        private const val APPROVAL_TIMEOUT_MS = 120_000L
        private const val PAIR_CODE_LIFETIME_MS = 10 * 60 * 1000L
        private const val AUTH_WINDOW_MS = 60_000L
        private const val MAX_PAIR_ATTEMPTS = 5
        private const val PROGRESS_INTERVAL_MS = 250L
        private const val NOTIFICATION_UPDATE_INTERVAL_MS = 1_000L
        private val ACTIVE_HISTORY_STATUSES = setOf(
            "preparing",
            "connecting",
            "transferring",
            "waiting"
        )

        @Volatile private var instance: MediaDockTransferEngine? = null

        fun get(context: Context): MediaDockTransferEngine =
            instance ?: synchronized(this) {
                instance ?: MediaDockTransferEngine(context).also { instance = it }
            }
    }
}
