package com.pulso.hospital.service

import android.Manifest
import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.ComponentCallbacks2
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageFormat
import android.graphics.Rect
import android.graphics.YuvImage
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.wifi.WifiManager
import android.os.Binder
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.os.SystemClock
import android.util.Base64
import android.util.Size
import androidx.camera.core.Camera
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import androidx.lifecycle.LifecycleService
import androidx.lifecycle.lifecycleScope
import com.pulso.hospital.BuildConfig
import com.pulso.hospital.MainActivity
import com.pulso.hospital.data.BpReading
import com.pulso.hospital.data.DeviceCapabilities
import com.pulso.hospital.data.LiveMonitoringUiState
import com.pulso.hospital.data.MonitoringMode
import com.pulso.hospital.data.MoodResult
import com.pulso.hospital.data.PulsoApiClient
import com.pulso.hospital.data.RealtimeClient
import com.pulso.hospital.data.SessionStore
import com.pulso.hospital.mood.MoodClassifier
import com.pulso.hospital.ppg.PpgAnalyzer
import com.pulso.hospital.ppg.PpgMode
import com.pulso.hospital.ppg.RegionRgb
import com.pulso.hospital.ppg.RgbSample
import com.pulso.hospital.ppg.estimateOpticalBpTrend
import com.pulso.hospital.update.AppUpdateManager
import com.pulso.hospital.webrtc.WebRtcCameraEngine
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import org.webrtc.PeerConnection
import java.io.ByteArrayOutputStream
import java.util.concurrent.Executors

/**
 * Persistent hospital monitoring foreground service (v2.0).
 *
 * Strictly separates:
 * - Doctor camera observation session (`doctorCameraActive` + `doctorCameraLens`)
 * - Doctor heartbeat monitoring session (`doctorHeartbeatActive`, rear + torch)
 * - Patient self-test session (`patientSelfTestActive`, rear + torch)
 * - Patient mood expression session (`patientMoodActive`, front camera, consent-gated)
 *
 * Performance:
 * - Uses native `YUV_420_888` at 480x360 (~18–24 FPS) directly into WebRTC I420 (zero Bitmap copy!).
 * - Samples PPG RGB directly from YUV byte planes (<0.5ms/frame).
 * - Only encodes WebRTC frames when a doctor is actively watching.
 * - Fallback JPEG runs on a separate low-priority executor (~3 FPS max, 320x240, quality 48)
 *   only when a doctor is watching AND WebRTC peer isn't connected.
 * - NO audio capture, NO default video recording, NO stored facial videos.
 */
class MonitoringForegroundService : LifecycleService() {
    companion object {
        const val CHANNEL_ID = "pulso_connection_v2"
        const val LEGACY_CHANNEL_ID = "pulso_monitoring_channel"
        const val NOTIFICATION_ID = 4102
        const val ACTION_START_IDLE = "com.pulso.hospital.action.START_IDLE"
        const val ACTION_START_MODE = "com.pulso.hospital.action.START_MODE"
        const val ACTION_KEEPALIVE_RESTART = "com.pulso.hospital.action.KEEPALIVE_RESTART"
        const val ACTION_DOZE_HEARTBEAT_TICK = "com.pulso.hospital.action.DOZE_HEARTBEAT_TICK"
        const val ACTION_STOP_SELF_TEST = "com.pulso.hospital.action.STOP_SELF_TEST"
        const val ACTION_STOP_MOOD = "com.pulso.hospital.action.STOP_MOOD"
        const val ACTION_SWITCH_CAMERA = "com.pulso.hospital.action.SWITCH_CAMERA"
        const val ACTION_APP_BACKGROUNDED = "com.pulso.hospital.action.APP_BACKGROUNDED"
        const val ACTION_REVOKE = "com.pulso.hospital.action.REVOKE"
        const val EXTRA_MODE = "mode"
        const val EXTRA_CAMERA = "camera"
        private const val TORCH_THERMAL_LIMIT_SEC = 25
        private const val DOZE_HEARTBEAT_INTERVAL_MS = 180_000L

        @Volatile
        var isRunning: Boolean = false
            private set

        private val _state = MutableStateFlow(LiveMonitoringUiState())
        val state: StateFlow<LiveMonitoringUiState> = _state.asStateFlow()

        fun detectCapabilities(context: Context): DeviceCapabilities {
            val cm = context.getSystemService(Context.CAMERA_SERVICE) as CameraManager
            var front = false; var rear = false; var torch = false
            runCatching {
                for (id in cm.cameraIdList) {
                    val c = cm.getCameraCharacteristics(id)
                    when (c.get(CameraCharacteristics.LENS_FACING)) {
                        CameraCharacteristics.LENS_FACING_FRONT -> front = true
                        CameraCharacteristics.LENS_FACING_BACK -> {
                            rear = true
                            if (c.get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true) torch = true
                        }
                    }
                }
            }
            val concurrent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                runCatching { cm.concurrentCameraIds.any { it.size >= 2 } }.getOrDefault(false)
            } else false
            return DeviceCapabilities(front, rear, torch, concurrent)
        }

        fun startIdle(context: Context) {
            if (ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) return
            runCatching {
                ContextCompat.startForegroundService(
                    context,
                    Intent(context, MonitoringForegroundService::class.java).apply {
                        action = ACTION_START_IDLE
                    }
                )
            }
        }

        fun startKeepaliveFromBackground(context: Context): Boolean {
            return runCatching {
                ContextCompat.startForegroundService(
                    context,
                    Intent(context, MonitoringForegroundService::class.java).apply {
                        action = ACTION_KEEPALIVE_RESTART
                    }
                )
                true
            }.getOrDefault(false)
        }

        fun startMode(context: Context, mode: MonitoringMode) {
            ContextCompat.startForegroundService(
                context,
                Intent(context, MonitoringForegroundService::class.java).apply {
                    action = ACTION_START_MODE
                    putExtra(EXTRA_MODE, mode.apiValue)
                }
            )
        }

        fun stopSelfTest(context: Context) {
            context.startService(
                Intent(context, MonitoringForegroundService::class.java).apply {
                    action = ACTION_STOP_SELF_TEST
                }
            )
        }

        fun stopMood(context: Context) {
            context.startService(
                Intent(context, MonitoringForegroundService::class.java).apply {
                    action = ACTION_STOP_MOOD
                }
            )
        }

        fun revoke(context: Context) {
            context.startService(
                Intent(context, MonitoringForegroundService::class.java).apply {
                    action = ACTION_REVOKE
                }
            )
        }
    }

    inner class LocalBinder : Binder() {
        fun service(): MonitoringForegroundService = this@MonitoringForegroundService
    }

    private val binder = LocalBinder()
    private val analysisExecutor = Executors.newSingleThreadExecutor()
    private val jpegExecutor = Executors.newSingleThreadExecutor()
    private val api = PulsoApiClient()
    private val analyzer = PpgAnalyzer(PpgMode.FINGERTIP)
    private lateinit var store: SessionStore
    private var moodClassifier: MoodClassifier? = null
    private var webrtc: WebRtcCameraEngine? = null
    private var realtime: RealtimeClient? = null
    private var cameraProvider: ProcessCameraProvider? = null
    private var activeCameraObj: Camera? = null
    private var previewUseCase: Preview? = null
    private var analysisUseCase: ImageAnalysis? = null
    private var surfaceProvider: Preview.SurfaceProvider? = null
    private var lastIceServers: List<PeerConnection.IceServer> = emptyList()
    private var wakeLock: PowerManager.WakeLock? = null
    private var wifiLock: WifiManager.WifiLock? = null
    private var connectivityMgr: ConnectivityManager? = null
    private var networkCallback: ConnectivityManager.NetworkCallback? = null
    private var dozeTickReceiver: BroadcastReceiver? = null
    private var heartbeatJob: Job? = null
    private var torchTimerJob: Job? = null
    private var cameraWatchdogJob: Job? = null
    private var capabilities = DeviceCapabilities()

    // Independent session states (critical separation!)
    @Volatile private var foregroundEligibleForCamera = false
    @Volatile private var firstFrameReceivedForBind = false
    @Volatile private var doctorCameraActive = false
    @Volatile private var doctorCameraLens = "front"
    @Volatile private var doctorHeartbeatActive = false
    @Volatile private var patientSelfTestActive = false
    @Volatile private var patientBpActive = false
    @Volatile private var patientMoodActive = false
    @Volatile private var doctorWatchers = 0

    private var boundLens: String = "none"
    private var boundTorch: Boolean = false
    private var pendingWatchId: String? = null
    private var lastUploadMs = 0L
    private var lastBpUploadMs = 0L
    private var lastMoodRunMs = 0L
    private var lastMoodUploadMs = 0L
    private var lastJpegMs = 0L
    private var lastUpdatePrefetchMs = 0L
    private var jpegBusy = false
    private var torchStartMs = 0L
    private var streamFramesInWindow = 0
    private var streamWindowStartMs = 0L

    override fun onCreate() {
        super.onCreate()
        isRunning = true
        store = SessionStore(this)
        capabilities = detectCapabilities(this)
        _state.update { it.copy(capabilities = capabilities, torchSupported = capabilities.hasTorch) }
        createNotificationChannel()
        acquireWakeLock()
        acquireWifiLock()
        registerNetworkCallback()
        registerDozeTickReceiver()
        scheduleNextDozeTick()
        ServiceKeepaliveScheduler.cancelAttentionNotifications(this)
        ServiceKeepaliveScheduler.ensurePeriodicWatchdog(this)

        realtime = RealtimeClient(
            onConnectionChange = { connected ->
                _state.update { it.copy(wsConnected = connected) }
                if (connected) sendWsState("heartbeat")
            },
            onCommand = { msg -> handleRemoteCommand(msg) }
        )

        webrtc = WebRtcCameraEngine(
            context = this,
            sendSignal = { sig -> realtime?.send(sig) },
            onPeerConnectedChange = { connected ->
                _state.update { it.copy(webrtcConnected = connected) }
            }
        )

        store.getToken()?.let { realtime?.connect(it) }
        startHeartbeatLoop()
    }

    override fun onBind(intent: Intent): IBinder {
        super.onBind(intent)
        return binder
    }

    fun attachPreviewSurface(provider: Preview.SurfaceProvider?) {
        surfaceProvider = provider
        previewUseCase?.setSurfaceProvider(provider)
    }

    fun handleUserLeftApp() {
        torchTimerJob?.cancel()
        torchStartMs = 0L
        runCatching { activeCameraObj?.cameraControl?.enableTorch(false) }
        boundTorch = false
        patientSelfTestActive = false
        patientBpActive = false
        patientMoodActive = false
        doctorHeartbeatActive = false
        _state.update { it.copy(torchActive = false, torchThermalPaused = false) }
        reconcileCameraAndSessions()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        super.onStartCommand(intent, flags, startId)
        val act = intent?.action
        if (act == ACTION_START_IDLE || act == ACTION_START_MODE || act == ACTION_SWITCH_CAMERA) {
            foregroundEligibleForCamera = true
        } else if (act == null || act == ACTION_KEEPALIVE_RESTART) {
            foregroundEligibleForCamera = false
        }
        ensureForeground("Pulso monitoring ready")
        ServiceKeepaliveScheduler.cancelAttentionNotifications(this)

        when (act) {
            ACTION_REVOKE -> {
                performRevoke(notifyServer = true, byPatient = true)
                return START_NOT_STICKY
            }
            ACTION_APP_BACKGROUNDED -> {
                handleUserLeftApp()
            }
            ACTION_KEEPALIVE_RESTART -> {
                store.getToken()?.let { tok ->
                    if (realtime?.isConnected() != true) realtime?.connect(tok)
                }
                reconcileCameraAndSessions()
            }
            ACTION_STOP_SELF_TEST -> {
                patientSelfTestActive = false
                patientBpActive = false
                reconcileCameraAndSessions()
            }
            ACTION_STOP_MOOD -> {
                patientMoodActive = false
                reconcileCameraAndSessions()
            }
            ACTION_SWITCH_CAMERA -> {
                doctorCameraLens = if (intent.getStringExtra(EXTRA_CAMERA) == "front") "front" else "rear"
                reconcileCameraAndSessions()
            }
            ACTION_START_IDLE -> {
                _state.update { it.copy(cameraError = null) }
                store.getToken()?.let { tok ->
                    if (realtime?.isConnected() != true) realtime?.connect(tok)
                }
                ServiceKeepaliveScheduler.ensurePeriodicWatchdog(this)
                reconcileCameraAndSessions()
            }
            ACTION_START_MODE -> {
                val raw = intent.getStringExtra(EXTRA_MODE) ?: MonitoringMode.HEARTBEAT.apiValue
                val nextMode = MonitoringMode.entries.firstOrNull { it.apiValue == raw } ?: MonitoringMode.HEARTBEAT
                store.setRevoked(false)
                store.setPatientRevoked(false)
                store.setLastMonitoringMode(nextMode)
                ServiceKeepaliveScheduler.ensurePeriodicWatchdog(this)
                when (nextMode) {
                    MonitoringMode.HEARTBEAT -> {
                        patientSelfTestActive = true
                        patientMoodActive = false
                        analyzer.reset()
                    }
                    MonitoringMode.BP -> {
                        patientBpActive = true
                        patientSelfTestActive = true
                        patientMoodActive = false
                        analyzer.reset()
                    }
                    MonitoringMode.MOOD -> {
                        patientMoodActive = true
                    }
                    MonitoringMode.CAMERA_ONLY -> {
                        doctorCameraActive = true
                    }
                    MonitoringMode.IDLE -> {}
                }
                store.getToken()?.let { tok ->
                    realtime?.connect(tok)
                    lifecycleScope.launch { api.heartbeat(tok, desiredLens().first, nextMode, true, capabilities, resume = true) }
                }
                reconcileCameraAndSessions()
            }
            else -> store.getToken()?.let { realtime?.connect(it) }
        }
        return START_STICKY
    }

    private fun ppgActive(): Boolean = doctorHeartbeatActive || patientSelfTestActive

    /** Returns Pair(desiredLens, desiredTorch) plus conflict note if any. */
    private fun desiredLens(): Triple<String, Boolean, String?> {
        if (store.isRevoked()) return Triple("none", false, "Monitoring revoked")
        if (ppgActive()) {
            val note = if (doctorCameraActive && doctorCameraLens == "front") {
                "Switched to rear camera + flashlight for fingertip PPG measurement"
            } else null
            return Triple("rear", true, note)
        }
        if (patientMoodActive) {
            return Triple("front", false, null)
        }
        if (doctorCameraActive) {
            return Triple(doctorCameraLens, false, null)
        }
        return Triple("none", false, null)
    }

    private fun reconcileCameraAndSessions() {
        val (lens, wantTorch, note) = desiredLens()
        val effectiveMode = when {
            patientBpActive -> MonitoringMode.BP
            ppgActive() -> MonitoringMode.HEARTBEAT
            patientMoodActive -> MonitoringMode.MOOD
            doctorCameraActive -> MonitoringMode.CAMERA_ONLY
            else -> MonitoringMode.IDLE
        }

        if (!patientMoodActive) {
            moodClassifier?.close()
            moodClassifier = null
        }

        if (!ppgActive()) {
            analyzer.reset()
            torchTimerJob?.cancel()
            torchStartMs = 0L
        }

        _state.update {
            it.copy(
                mode = effectiveMode,
                doctorCameraActive = doctorCameraActive,
                doctorHeartbeatActive = doctorHeartbeatActive,
                patientSelfTestActive = patientSelfTestActive,
                patientMoodActive = patientMoodActive,
                doctorWatching = doctorWatchers > 0 || doctorCameraActive,
                resourceNote = note,
                monitoringRevoked = store.isRevoked(),
                bpm = if (ppgActive()) it.bpm else null,
                waveform = if (ppgActive()) it.waveform else emptyList(),
                signalQuality = if (ppgActive()) it.signalQuality else 0,
                torchThermalPaused = if (wantTorch) it.torchThermalPaused else false
            )
        }

        ensureForeground(
            when {
                doctorCameraActive && ppgActive() -> "Camera + Heartbeat monitoring active"
                ppgActive() -> "Heartbeat PPG measurement active"
                patientMoodActive -> "Expression screening active"
                doctorCameraActive -> "Authorized doctor camera active"
                else -> "Pulso ready for doctor connection"
            }
        )

        if (lens == "none") {
            unbindCamera()
            sendWsState("session_state")
            return
        }

        // Fast-path: same lens already bound — toggle torch only (zero camera restart!)
        if (lens == boundLens && activeCameraObj != null) {
            applyTorch(wantTorch)
            sendWsState("session_state")
            sendCameraState(lens, true, _state.value.torchActive)
            return
        }

        if (lens == "front" && !capabilities.hasFrontCamera) {
            reportCameraError("front", "Front camera is unavailable on this tablet")
            return
        }
        if (lens == "rear" && !capabilities.hasRearCamera) {
            reportCameraError("rear", "Rear camera is unavailable on this tablet")
            return
        }

        analyzer.setMode(if (lens == "front") PpgMode.FACE else PpgMode.FINGERTIP)
        bindCamera(lens, wantTorch)
    }

    private fun applyTorch(enable: Boolean) {
        val cam = activeCameraObj ?: return
        val hasFlash = cam.cameraInfo.hasFlashUnit()
        val shouldEnable = enable && hasFlash && boundLens == "rear" && !_state.value.torchThermalPaused
        runCatching {
            cam.cameraControl.enableTorch(shouldEnable)
            if (shouldEnable && !_state.value.torchActive) {
                torchStartMs = SystemClock.elapsedRealtime()
                startTorchThermalWatcher()
            } else if (!shouldEnable) {
                torchTimerJob?.cancel()
            }
            boundTorch = shouldEnable
            _state.update { it.copy(torchActive = shouldEnable, torchSupported = hasFlash) }
        }
    }

    private fun bindCamera(lens: String, enableTorch: Boolean) {
        val future = ProcessCameraProvider.getInstance(this)
        future.addListener({
            runCatching {
                val provider = future.get()
                cameraProvider = provider
                provider.unbindAll()

                val selector = if (lens == "front") CameraSelector.DEFAULT_FRONT_CAMERA else CameraSelector.DEFAULT_BACK_CAMERA
                val preview = Preview.Builder().build().also { it.setSurfaceProvider(surfaceProvider) }
                previewUseCase = preview

                val resSelector = ResolutionSelector.Builder()
                    .setResolutionStrategy(
                        ResolutionStrategy(Size(640, 480), ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER)
                    )
                    .build()

                val analysis = ImageAnalysis.Builder()
                    .setResolutionSelector(resSelector)
                    .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                    .setOutputImageFormat(ImageAnalysis.OUTPUT_IMAGE_FORMAT_YUV_420_888)
                    .build()
                analysis.setAnalyzer(analysisExecutor) { proxy -> processYuvFrame(proxy) }
                analysisUseCase = analysis

                val camera = provider.bindToLifecycle(this, selector, preview, analysis)
                activeCameraObj = camera
                boundLens = lens
                firstFrameReceivedForBind = false
                startCameraBackgroundWatchdog()

                val hasFlash = camera.cameraInfo.hasFlashUnit()
                var torchOk = false
                if (enableTorch && hasFlash && lens == "rear") {
                    runCatching {
                        camera.cameraControl.enableTorch(true)
                        torchOk = true
                        torchStartMs = SystemClock.elapsedRealtime()
                        startTorchThermalWatcher()
                    }
                } else {
                    torchTimerJob?.cancel()
                    runCatching { camera.cameraControl.enableTorch(false) }
                }
                boundTorch = torchOk

                _state.update {
                    it.copy(
                        activeCamera = lens,
                        cameraStreaming = true,
                        cameraError = null,
                        torchSupported = hasFlash,
                        torchActive = torchOk
                    )
                }
                sendCameraState(lens, true, torchOk)
                sendWsState("session_state")

                pendingWatchId?.let { wid ->
                    pendingWatchId = null
                    webrtc?.startOffer(wid, lastIceServers)
                }
            }.onFailure { err ->
                cameraWatchdogJob?.cancel()
                val msg = if (!foregroundEligibleForCamera || err is SecurityException) {
                    doctorCameraActive = false
                    "Pulso was closed on tablet — open Pulso once on the tablet to grant camera access."
                } else {
                    "Camera error: ${err.message ?: "unavailable"}"
                }
                reportCameraError(lens, msg)
            }
        }, ContextCompat.getMainExecutor(this))
    }

    private fun startCameraBackgroundWatchdog() {
        cameraWatchdogJob?.cancel()
        if (foregroundEligibleForCamera) return
        cameraWatchdogJob = lifecycleScope.launch {
            delay(3500L)
            if (isActive && boundLens != "none" && !firstFrameReceivedForBind) {
                doctorCameraActive = false
                unbindCamera()
                reportCameraError(
                    doctorCameraLens,
                    "Android blocked background camera after Pulso was closed — open Pulso once on the tablet to resume."
                )
            }
        }
    }

    private fun reportCameraError(requested: String, message: String) {
        _state.update { it.copy(cameraError = message, cameraStreaming = false) }
        realtime?.send(JSONObject().put("type", "camera_error").put("requested_camera", requested).put("error", message))
    }

    private fun startTorchThermalWatcher() {
        torchTimerJob?.cancel()
        torchTimerJob = lifecycleScope.launch {
            while (isActive && _state.value.torchActive) {
                val elapsed = ((SystemClock.elapsedRealtime() - torchStartMs) / 1000L).toInt()
                _state.update { it.copy(torchElapsedSeconds = elapsed) }
                if (elapsed >= TORCH_THERMAL_LIMIT_SEC) {
                    runCatching { activeCameraObj?.cameraControl?.enableTorch(false) }
                    boundTorch = false
                    _state.update {
                        it.copy(
                            torchActive = false,
                            torchThermalPaused = true,
                            warningMessage = "Flashlight paused at 25s for thermal safety. Wait briefly before restarting PPG."
                        )
                    }
                    sendCameraState(boundLens, true, false)
                    break
                }
                delay(1000L)
            }
        }
    }

    private fun unbindCamera() {
        cameraWatchdogJob?.cancel()
        torchTimerJob?.cancel()
        torchStartMs = 0L
        runCatching { activeCameraObj?.cameraControl?.enableTorch(false) }
        runCatching { analysisUseCase?.clearAnalyzer() }
        runCatching { previewUseCase?.setSurfaceProvider(null) }
        runCatching { cameraProvider?.unbindAll() }
        moodClassifier?.close()
        moodClassifier = null
        analysisUseCase = null
        previewUseCase = null
        activeCameraObj = null
        boundLens = "none"
        boundTorch = false
        _state.update { it.copy(activeCamera = "none", cameraStreaming = false, torchActive = false, streamFps = 0.0) }
        sendCameraState("none", false, false)
    }

    private fun processYuvFrame(image: ImageProxy) {
        try {
            if (!firstFrameReceivedForBind) {
                firstFrameReceivedForBind = true
                cameraWatchdogJob?.cancel()
            }
            val rot = image.imageInfo.rotationDegrees
            val nowMs = SystemClock.elapsedRealtime()
            val wallNow = System.currentTimeMillis()
            val someoneWatching = doctorWatchers > 0 || doctorCameraActive || webrtc?.hasActivePeer() == true

            // 1. Direct zero-Bitmap YUV -> WebRTC I420 (only when a doctor is actually watching!)
            if (someoneWatching && webrtc?.hasActivePeer() == true) {
                webrtc?.pushYuvFrame(image, rot)
                if (streamWindowStartMs == 0L) streamWindowStartMs = nowMs
                streamFramesInWindow++
                if (nowMs - streamWindowStartMs >= 2000L) {
                    val fps = (streamFramesInWindow * 1000.0) / (nowMs - streamWindowStartMs)
                    streamFramesInWindow = 0
                    streamWindowStartMs = nowMs
                    _state.update { it.copy(streamFps = fps) }
                }
            }

            // 2. Fallback low-res JPEG (~3 FPS max, offloaded to separate executor!) only when WebRTC isn't connected
            if (someoneWatching && webrtc?.isPeerConnected() != true && !jpegBusy && wallNow - lastJpegMs >= 320L) {
                val nv21 = yuv420ToNv21(image)
                val w = image.width
                val h = image.height
                val cam = if (boundLens == "front") "front" else "rear"
                lastJpegMs = wallNow
                jpegBusy = true
                jpegExecutor.execute {
                    try {
                        sendFallbackJpegFromNv21(nv21, w, h, cam)
                    } finally {
                        jpegBusy = false
                    }
                }
            }

            // 3. Fast direct YUV -> RGB sampling for original Pulso PPG (zero Bitmap allocation!)
            if (ppgActive()) {
                val sample = extractRgbFromYuv(image, nowMs.toDouble(), isFace = (boundLens == "front"))
                val metrics = analyzer.pushSample(sample)
                val warning = when (metrics.warningKey) {
                    "warn_no_contact" -> "Cover both rear camera lens and flashlight gently with your fingertip."
                    "warn_clipped" -> "Light clipped — ease fingertip pressure slightly."
                    "warn_motion" -> "Hold hand steady to stabilize pulse signal."
                    "warn_low_light" -> "Move to brighter, steady lighting."
                    else -> null
                }
                val opticalBp = if (metrics.bpm != null && metrics.signalQuality >= 40) {
                    estimateOpticalBpTrend(
                        bpm = metrics.bpm,
                        hrvRmssd = metrics.hrvRmssd,
                        stressIndex = metrics.stressIndex,
                        perfusionIndex = metrics.perfusionIndex,
                        age = store.getPatient()?.age
                    )?.let {
                        BpReading(it.systolic, it.diastolic, Math.round(metrics.bpm).toInt(), metrics.signalQuality, it.source, true, wallNow)
                    }
                } else null

                _state.update {
                    it.copy(
                        ppgState = metrics.state.apiValue,
                        bpm = metrics.bpm,
                        signalQuality = metrics.signalQuality,
                        hrvRmssd = metrics.hrvRmssd,
                        hrvSdnn = metrics.hrvSdnn,
                        respiratoryRate = metrics.respiratoryRate,
                        perfusionIndex = metrics.perfusionIndex,
                        stressIndex = metrics.stressIndex,
                        rhythmRegularity = metrics.rhythmRegularity,
                        detectedPulses = metrics.detectedPulses,
                        dominantChannel = metrics.dominantChannel,
                        fps = metrics.fps,
                        waveform = metrics.filteredWaveform,
                        warningMessage = if (it.torchThermalPaused) it.warningMessage else warning,
                        latestBp = opticalBp ?: it.latestBp
                    )
                }

                if (metrics.bpm != null && metrics.signalQuality >= 25 && wallNow - lastUploadMs >= 1200L) {
                    lastUploadMs = wallNow
                    pushReading(metrics.bpm, metrics.signalQuality, metrics.hrvRmssd, metrics.hrvSdnn,
                        metrics.respiratoryRate, metrics.perfusionIndex, metrics.stressIndex,
                        metrics.rhythmRegularity, metrics.dominantChannel, metrics.state.apiValue,
                        metrics.filteredWaveform)
                }
                if (patientBpActive && opticalBp != null && wallNow - lastBpUploadMs >= 8000L) {
                    lastBpUploadMs = wallNow
                    pushBp(opticalBp)
                }
            }

            // 4. On-device ML Kit expression screening (~1.4 Hz max, zero video saved)
            if (patientMoodActive && boundLens == "front" && wallNow - lastMoodRunMs >= 700L) {
                val patient = store.getPatient()
                if (patient != null && (!patient.isMinor || store.hasMoodConsent())) {
                    lastMoodRunMs = wallNow
                    val nv21 = yuv420ToNv21(image)
                    val yuvImg = YuvImage(nv21, ImageFormat.NV21, image.width, image.height, null)
                    val out = ByteArrayOutputStream()
                    yuvImg.compressToJpeg(Rect(0, 0, image.width, image.height), 70, out)
                    val bytes = out.toByteArray()
                    val bmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
                    if (bmp != null) {
                        val classifier = moodClassifier ?: MoodClassifier().also { moodClassifier = it }
                        classifier.classifyAsync(bmp, rot) { result ->
                            bmp.recycle()
                            if (result == null) {
                                _state.update { it.copy(faceDetected = false) }
                            } else {
                                _state.update { it.copy(faceDetected = true, latestMood = result) }
                                if (wallNow - lastMoodUploadMs >= 2500L) {
                                    lastMoodUploadMs = wallNow
                                    pushMood(result)
                                }
                            }
                        }
                    }
                }
            }
        } catch (_: Exception) {
            // drop bad frame cleanly without crashing service
        } finally {
            image.close()
        }
    }

    private fun extractRgbFromYuv(image: ImageProxy, timeMs: Double, isFace: Boolean): RgbSample {
        val vw = image.width
        val vh = image.height
        if (!isFace) {
            val pw = (vw * 0.36).toInt().coerceAtLeast(16)
            val ph = (vh * 0.36).toInt().coerceAtLeast(16)
            val patch = sampleYuvPatch(image, (vw - pw) / 2, (vh - ph) / 2, pw, ph)
            return RgbSample(timeMs, patch.r, patch.g, patch.b, patch.clippedDarkPct, patch.clippedBrightPct)
        }
        val rois = listOf(
            sampleYuvPatch(image, (vw * 0.42).toInt(), (vh * 0.22).toInt(), (vw * 0.16).toInt(), (vh * 0.12).toInt()),
            sampleYuvPatch(image, (vw * 0.31).toInt(), (vh * 0.50).toInt(), (vw * 0.14).toInt(), (vh * 0.12).toInt()),
            sampleYuvPatch(image, (vw * 0.55).toInt(), (vh * 0.50).toInt(), (vw * 0.14).toInt(), (vh * 0.12).toInt())
        )
        return RgbSample(
            timeMs = timeMs,
            r = rois.map { it.r }.average(),
            g = rois.map { it.g }.average(),
            b = rois.map { it.b }.average(),
            clippedDarkPct = rois.map { it.clippedDarkPct }.average(),
            clippedBrightPct = rois.map { it.clippedBrightPct }.average(),
            regions = rois
        )
    }

    private fun sampleYuvPatch(image: ImageProxy, sx: Int, sy: Int, w: Int, h: Int): RegionRgb {
        val yPlane = image.planes[0]
        val uPlane = image.planes[1]
        val vPlane = image.planes[2]
        val yBuf = yPlane.buffer; val uBuf = uPlane.buffer; val vBuf = vPlane.buffer
        val safeX = sx.coerceIn(0, image.width - 1)
        val safeY = sy.coerceIn(0, image.height - 1)
        val safeW = w.coerceIn(1, image.width - safeX)
        val safeH = h.coerceIn(1, image.height - safeY)
        val stepX = (safeW / 20).coerceAtLeast(1)
        val stepY = (safeH / 20).coerceAtLeast(1)
        var rSum = 0.0; var gSum = 0.0; var bSum = 0.0
        var dark = 0; var bright = 0; var count = 0
        var yPos = safeY
        while (yPos < safeY + safeH) {
            var xPos = safeX
            while (xPos < safeX + safeW) {
                val yIdx = yPos * yPlane.rowStride + xPos * yPlane.pixelStride
                val uvIdxU = (yPos shr 1) * uPlane.rowStride + (xPos shr 1) * uPlane.pixelStride
                val uvIdxV = (yPos shr 1) * vPlane.rowStride + (xPos shr 1) * vPlane.pixelStride
                if (yIdx < yBuf.capacity() && uvIdxU < uBuf.capacity() && uvIdxV < vBuf.capacity()) {
                    val yVal = (yBuf.get(yIdx).toInt() and 0xFF) - 16
                    val uVal = (uBuf.get(uvIdxU).toInt() and 0xFF) - 128
                    val vVal = (vBuf.get(uvIdxV).toInt() and 0xFF) - 128
                    val yC = if (yVal < 0) 0 else yVal
                    val r = ((298 * yC + 409 * vVal + 128) shr 8).coerceIn(0, 255)
                    val g = ((298 * yC - 100 * uVal - 208 * vVal + 128) shr 8).coerceIn(0, 255)
                    val b = ((298 * yC + 516 * uVal + 128) shr 8).coerceIn(0, 255)
                    rSum += r; gSum += g; bSum += b
                    if (r <= 4 && g <= 4 && b <= 4) dark++
                    if (r >= 252 && g >= 252 && b >= 252) bright++
                    count++
                }
                xPos += stepX
            }
            yPos += stepY
        }
        val d = count.coerceAtLeast(1).toDouble()
        return RegionRgb(rSum / d, gSum / d, bSum / d, dark / d, bright / d)
    }

    private fun yuv420ToNv21(image: ImageProxy): ByteArray {
        val w = image.width
        val h = image.height
        val nv21 = ByteArray(w * h * 3 / 2)
        val yPlane = image.planes[0]; val uPlane = image.planes[1]; val vPlane = image.planes[2]
        val yBuf = yPlane.buffer; val uBuf = uPlane.buffer; val vBuf = vPlane.buffer
        var pos = 0
        for (r in 0 until h) {
            val rowOff = r * yPlane.rowStride
            for (c in 0 until w) nv21[pos++] = yBuf.get((rowOff + c * yPlane.pixelStride).coerceAtMost(yBuf.capacity() - 1))
        }
        val halfW = w shr 1; val halfH = h shr 1
        for (r in 0 until halfH) {
            val vOff = r * vPlane.rowStride; val uOff = r * uPlane.rowStride
            for (c in 0 until halfW) {
                nv21[pos++] = vBuf.get((vOff + c * vPlane.pixelStride).coerceAtMost(vBuf.capacity() - 1))
                nv21[pos++] = uBuf.get((uOff + c * uPlane.pixelStride).coerceAtMost(uBuf.capacity() - 1))
            }
        }
        return nv21
    }

    private fun sendFallbackJpegFromNv21(nv21: ByteArray, w: Int, h: Int, camera: String) {
        val yuv = YuvImage(nv21, ImageFormat.NV21, w, h, null)
        val fullOut = ByteArrayOutputStream()
        yuv.compressToJpeg(Rect(0, 0, w, h), 55, fullOut)
        val raw = fullOut.toByteArray()
        val bmp = BitmapFactory.decodeByteArray(raw, 0, raw.size) ?: return
        val scaled = if (bmp.width > 480) {
            val th = (bmp.height * 480 / bmp.width).coerceAtLeast(1)
            Bitmap.createScaledBitmap(bmp, 480, th, true).also { bmp.recycle() }
        } else bmp
        val out = ByteArrayOutputStream()
        scaled.compress(Bitmap.CompressFormat.JPEG, 60, out)
        scaled.recycle()
        val b64 = Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
        if (b64.length < 250_000) {
            realtime?.send(JSONObject().put("type", "frame").put("camera", camera).put("jpeg_b64", b64))
        }
    }

    private fun pushReading(
        bpm: Double, sqi: Int, rmssd: Double?, sdnn: Double?, resp: Double?,
        pi: Double?, stress: Int?, reg: Double?, channel: String?, state: String, waveform: List<Float>
    ) {
        val wfJson = JSONArray()
        waveform.takeLast(180).forEach { wfJson.put(it.toDouble()) }
        val modeLabel = if (boundLens == "front") "face" else "fingertip"
        val msg = JSONObject()
            .put("type", "reading").put("mode", modeLabel).put("bpm", bpm)
            .put("signal_quality", sqi).put("state", state).put("waveform_snapshot", wfJson)
        if (rmssd != null) msg.put("hrv_rmssd", rmssd)
        if (resp != null) msg.put("respiratory_rate", resp)
        if (pi != null) msg.put("perfusion_index", pi)
        if (channel != null) msg.put("dominant_channel", channel)
        realtime?.send(msg)
        store.getToken()?.let { tok ->
            lifecycleScope.launch {
                api.sendReading(tok, modeLabel, bpm, sqi, rmssd, sdnn, resp, pi, stress, reg, channel, state, waveform)
            }
        }
    }

    fun pushBp(reading: BpReading) {
        _state.update { it.copy(latestBp = reading) }
        realtime?.send(
            JSONObject().put("type", "bp").put("systolic", reading.systolic).put("diastolic", reading.diastolic)
                .put("source", reading.source).put("is_experimental", reading.isExperimental)
                .apply { if (reading.pulse != null) put("pulse", reading.pulse) }
        )
        store.getToken()?.let { tok -> lifecycleScope.launch { api.sendBp(tok, reading) } }
    }

    private fun pushMood(result: MoodResult) {
        realtime?.send(
            JSONObject().put("type", "mood").put("category", result.category.apiValue)
                .put("confidence", result.confidence.toDouble())
                .put("guardian_consent_verified", store.hasMoodConsent())
                .put("is_experimental", true)
        )
        store.getToken()?.let { tok -> lifecycleScope.launch { api.sendMood(tok, result) } }
    }

    private fun sendCameraState(camera: String, streaming: Boolean, torchActive: Boolean) {
        realtime?.send(
            JSONObject()
                .put("type", "camera_state")
                .put("camera", camera)
                .put("streaming", streaming)
                .put("torch_active", torchActive)
                .put("doctor_camera_active", doctorCameraActive)
                .put("doctor_heartbeat_active", doctorHeartbeatActive)
                .put("patient_selftest_active", patientSelfTestActive)
                .put("resource_note", _state.value.resourceNote ?: JSONObject.NULL)
        )
    }

    private fun sendWsState(type: String) {
        realtime?.send(
            JSONObject()
                .put("type", type)
                .put("active_camera", boundLens)
                .put("monitoring_mode", _state.value.mode.apiValue)
                .put("monitoring_active", _state.value.cameraStreaming)
                .put("doctor_camera_active", doctorCameraActive)
                .put("doctor_heartbeat_active", doctorHeartbeatActive)
                .put("patient_selftest_active", patientSelfTestActive)
                .put("app_version", BuildConfig.VERSION_NAME)
                .put("has_front_camera", capabilities.hasFrontCamera)
                .put("has_rear_camera", capabilities.hasRearCamera)
                .put("has_torch", capabilities.hasTorch)
                .put("concurrent_cameras", capabilities.concurrentCameras)
                .put("resource_note", _state.value.resourceNote ?: JSONObject.NULL)
        )
    }

    private fun parseIceServers(arr: JSONArray?): List<PeerConnection.IceServer> {
        arr ?: return emptyList()
        val out = ArrayList<PeerConnection.IceServer>()
        for (i in 0 until arr.length()) {
            val obj = arr.optJSONObject(i) ?: continue
            val urlsList = ArrayList<String>()
            val uArr = obj.optJSONArray("urls")
            if (uArr != null) {
                for (j in 0 until uArr.length()) {
                    val u = uArr.optString(j)
                    if (u.isNotBlank()) urlsList.add(u)
                }
            } else {
                val single = obj.optString("urls").ifBlank { obj.optString("url") }
                if (single.isNotBlank()) urlsList.add(single)
            }
            if (urlsList.isEmpty()) continue
            val b = PeerConnection.IceServer.builder(urlsList)
            val user = obj.optString("username")
            val cred = obj.optString("credential")
            if (user.isNotBlank()) b.setUsername(user)
            if (cred.isNotBlank()) b.setPassword(cred)
            out.add(b.createIceServer())
        }
        return out
    }

    private fun handleRemoteCommand(msg: JSONObject) {
        val watchers = msg.optInt("watchers", -1)
        if (watchers >= 0) doctorWatchers = watchers

        when (msg.optString("type")) {
            "hello" -> {
                doctorWatchers = msg.optInt("watchers", 0)
                sendWsState("session_state")
            }
            "watcher_count" -> {
                doctorWatchers = msg.optInt("count", 0)
                _state.update { it.copy(doctorWatching = doctorWatchers > 0 || doctorCameraActive) }
                // Keep camera & stream active until doctor explicitly turns Camera OFF
                if (doctorWatchers == 0 && !doctorCameraActive) webrtc?.closePeer()
            }
            "camera_on" -> {
                if (store.isRevoked()) {
                    reportCameraError(doctorCameraLens, "Monitoring is revoked on this tablet")
                    return
                }
                val incomingIce = parseIceServers(msg.optJSONArray("ice_servers"))
                if (incomingIce.isNotEmpty()) lastIceServers = incomingIce
                val wid = msg.optString("watch_id").takeIf { it.isNotBlank() }
                val targetCam = msg.optString("camera").takeIf { it == "front" || it == "rear" }
                val lensChanging = targetCam != null && targetCam != boundLens && boundLens != "none"
                doctorCameraActive = true
                doctorWatchers = maxOf(1, doctorWatchers)
                if (targetCam != null) doctorCameraLens = targetCam
                if (wid != null) {
                    if (boundLens != "none" && activeCameraObj != null && !lensChanging) {
                        if (webrtc?.hasActivePeer() != true) {
                            webrtc?.startOffer(wid, lastIceServers)
                        }
                    } else {
                        pendingWatchId = wid
                    }
                }
                reconcileCameraAndSessions()
            }
            "camera_off" -> {
                doctorCameraActive = false
                doctorWatchers = 0
                pendingWatchId = null
                webrtc?.closePeer()
                reconcileCameraAndSessions()
            }
            "camera_switch" -> {
                val cam = if (msg.optString("camera") == "front") "front" else "rear"
                doctorCameraLens = cam
                doctorCameraActive = true
                if (ppgActive() && cam == "front") {
                    _state.update { it.copy(resourceNote = "Heartbeat PPG is using rear camera + flashlight; stop heartbeat first to view front camera") }
                    sendWsState("session_state")
                    return
                }
                val wid = msg.optString("watch_id").takeIf { it.isNotBlank() }
                if (wid != null && webrtc?.hasActivePeer() != true) pendingWatchId = wid
                reconcileCameraAndSessions()
            }
            "heartbeat_start" -> {
                if (store.isRevoked()) {
                    reportCameraError("rear", "Monitoring is revoked on this tablet")
                    return
                }
                doctorHeartbeatActive = true
                analyzer.reset()
                reconcileCameraAndSessions()
            }
            "heartbeat_stop" -> {
                doctorHeartbeatActive = false
                reconcileCameraAndSessions()
            }
            "webrtc_watch" -> {
                val wid = msg.optString("watch_id")
                if (wid.isBlank() || store.isRevoked()) return
                val incomingIce = parseIceServers(msg.optJSONArray("ice_servers"))
                if (incomingIce.isNotEmpty()) lastIceServers = incomingIce
                doctorWatchers = maxOf(1, doctorWatchers)
                doctorCameraActive = true
                if (boundLens != "none" && activeCameraObj != null) {
                    webrtc?.startOffer(wid, lastIceServers)
                } else {
                    pendingWatchId = wid
                    reconcileCameraAndSessions()
                }
            }
            "webrtc_answer" -> {
                val wid = msg.optString("watch_id")
                val sdp = msg.optJSONObject("sdp")?.optString("sdp")
                if (!sdp.isNullOrBlank()) webrtc?.applyAnswer(wid, sdp)
            }
            "webrtc_ice" -> {
                val wid = msg.optString("watch_id")
                msg.optJSONObject("candidate")?.let { webrtc?.addRemoteIce(wid, it) }
            }
            "webrtc_close" -> {
                pendingWatchId = null
                webrtc?.closePeer()
            }
            "request_status" -> sendWsState("session_state")
            "restore_monitoring" -> {
                if (!store.isPatientRevoked()) {
                    store.setRevoked(false)
                    _state.update { it.copy(monitoringRevoked = false, cameraError = null, statusMessage = "Pulso ready for doctor connection") }
                    sendWsState("session_state")
                }
            }
            "revoke_monitoring" -> performRevoke(notifyServer = false, byPatient = false)
        }
    }

    private fun performRevoke(notifyServer: Boolean, byPatient: Boolean = true) {
        store.setRevoked(true)
        if (byPatient) store.setPatientRevoked(true)
        store.setLastMonitoringMode(MonitoringMode.IDLE)
        doctorCameraActive = false
        doctorHeartbeatActive = false
        patientSelfTestActive = false
        patientBpActive = false
        patientMoodActive = false
        pendingWatchId = null
        webrtc?.closePeer()
        unbindCamera()
        _state.update {
            it.copy(
                mode = MonitoringMode.IDLE,
                monitoringRevoked = true,
                doctorCameraActive = false,
                doctorHeartbeatActive = false,
                patientSelfTestActive = false,
                patientMoodActive = false,
                cameraStreaming = false,
                torchActive = false,
                bpm = null,
                waveform = emptyList(),
                statusMessage = "Monitoring revoked"
            )
        }
        if (byPatient) {
            cancelDozeTick()
            ServiceKeepaliveScheduler.cancelWatchdogs(applicationContext)
            realtime?.send(JSONObject().put("type", "revoked"))
            if (notifyServer) {
                store.getToken()?.let { tok -> lifecycleScope.launch { api.revokeMonitoring(tok) } }
            }
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
        } else {
            ensureForeground("Monitoring paused by doctor (camera OFF)")
            sendWsState("session_state")
        }
    }

    private fun startHeartbeatLoop() {
        heartbeatJob?.cancel()
        heartbeatJob = lifecycleScope.launch(Dispatchers.IO) {
            while (isActive) {
                runKeepalivePulse()
                delay(15_000L)
            }
        }
    }

    private suspend fun runKeepalivePulse() {
        if (wakeLock?.isHeld != true) acquireWakeLock()
        val tok = store.getToken()
        if (!tok.isNullOrBlank()) {
            realtime?.ensureAliveAndPing()
            api.heartbeat(
                tok,
                boundLens,
                _state.value.mode,
                _state.value.cameraStreaming,
                capabilities,
                lastError = _state.value.cameraError
            )
        }
        sendWsState("heartbeat")

        val nowMs = SystemClock.elapsedRealtime()
        if (nowMs - lastUpdatePrefetchMs >= 10 * 60_000L) {
            lastUpdatePrefetchMs = nowMs
            AppUpdateManager.checkAndPrefetchUpdate(applicationContext)?.let { (upd, _) ->
                _state.update { it.copy(readyUpdateVersion = upd.versionName) }
            }
        }
    }

    private fun createNotificationChannel() {
        val mgr = getSystemService(NotificationManager::class.java)
        runCatching { mgr.deleteNotificationChannel(LEGACY_CHANNEL_ID) }
        mgr.createNotificationChannel(
            NotificationChannel(CHANNEL_ID, "Pulso connection", NotificationManager.IMPORTANCE_DEFAULT).apply {
                description = "Silent connection indicator for hospital monitoring"
                setSound(null, null)
                enableVibration(false)
                setShowBadge(false)
            }
        )
    }

    private fun ensureForeground(text: String) {
        val openIntent = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val revokeIntent = PendingIntent.getService(
            this, 1,
            Intent(this, MonitoringForegroundService::class.java).apply { action = ACTION_REVOKE },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val notification: Notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_menu_camera)
            .setContentTitle("Pulso Hospital monitoring active")
            .setContentText(text)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setContentIntent(openIntent)
            .addAction(0, "Revoke", revokeIntent)
            .build()
        runCatching {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                val hasCam = ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
                val fgsTypes = if (foregroundEligibleForCamera && hasCam) {
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA or
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING or
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
                } else {
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING or
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
                }
                startForeground(NOTIFICATION_ID, notification, fgsTypes)
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val hasCam = ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
                if (foregroundEligibleForCamera && hasCam) {
                    startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA)
                } else {
                    startForeground(NOTIFICATION_ID, notification)
                }
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
        }
    }

    private fun registerDozeTickReceiver() {
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                if (store.isRevoked() || store.isPatientRevoked() || store.getToken().isNullOrBlank()) return
                scheduleNextDozeTick()
                lifecycleScope.launch(Dispatchers.IO) { runKeepalivePulse() }
            }
        }
        dozeTickReceiver = receiver
        ContextCompat.registerReceiver(
            this,
            receiver,
            IntentFilter(ACTION_DOZE_HEARTBEAT_TICK),
            ContextCompat.RECEIVER_NOT_EXPORTED
        )
    }

    private fun dozeTickPendingIntent(): PendingIntent =
        PendingIntent.getBroadcast(
            this,
            4109,
            Intent(ACTION_DOZE_HEARTBEAT_TICK).setPackage(packageName),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

    private fun scheduleNextDozeTick() {
        if (store.isRevoked() || store.isPatientRevoked() || store.getToken().isNullOrBlank()) return
        runCatching {
            val am = getSystemService(ALARM_SERVICE) as? AlarmManager ?: return@runCatching
            am.setAndAllowWhileIdle(
                AlarmManager.ELAPSED_REALTIME_WAKEUP,
                SystemClock.elapsedRealtime() + DOZE_HEARTBEAT_INTERVAL_MS,
                dozeTickPendingIntent()
            )
        }
    }

    private fun cancelDozeTick() {
        runCatching {
            val am = getSystemService(ALARM_SERVICE) as? AlarmManager ?: return@runCatching
            am.cancel(dozeTickPendingIntent())
        }
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        handleUserLeftApp()
        // Re-assert foreground continuity and schedule immediate recovery if OEM task clearer kills process
        ensureForeground("Pulso staying connected in background")
        ServiceKeepaliveScheduler.scheduleImmediateRestart(applicationContext, 1200L)
        ServiceKeepaliveScheduler.enqueueExpeditedCheck(applicationContext)
        super.onTaskRemoved(rootIntent)
    }

    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        if (level >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_MODERATE && !patientMoodActive) {
            moodClassifier?.close()
            moodClassifier = null
        }
    }

    private fun acquireWakeLock() {
        val pm = getSystemService(POWER_SERVICE) as PowerManager
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "pulso:monitoring").apply {
            setReferenceCounted(false)
            acquire(6 * 60 * 60 * 1000L)
        }
    }

    private fun acquireWifiLock() {
        runCatching {
            val wm = applicationContext.getSystemService(WIFI_SERVICE) as? WifiManager ?: return
            val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                WifiManager.WIFI_MODE_FULL_LOW_LATENCY
            } else {
                @Suppress("DEPRECATION")
                WifiManager.WIFI_MODE_FULL_HIGH_PERF
            }
            wifiLock = wm.createWifiLock(mode, "pulso:wifi").apply {
                setReferenceCounted(false)
                acquire()
            }
        }
    }

    private fun registerNetworkCallback() {
        runCatching {
            val cm = getSystemService(CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
            connectivityMgr = cm
            val cb = object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    realtime?.reconnectNowIfDisconnected()
                }
            }
            networkCallback = cb
            cm.registerDefaultNetworkCallback(cb)
        }
    }

    override fun onDestroy() {
        isRunning = false
        heartbeatJob?.cancel()
        cameraWatchdogJob?.cancel()
        torchTimerJob?.cancel()
        cancelDozeTick()
        runCatching { dozeTickReceiver?.let { unregisterReceiver(it) } }
        runCatching { networkCallback?.let { connectivityMgr?.unregisterNetworkCallback(it) } }
        unbindCamera()
        webrtc?.release()
        moodClassifier?.close()
        moodClassifier = null
        realtime?.disconnect()
        analysisExecutor.shutdown()
        jpegExecutor.shutdown()
        runCatching { if (wifiLock?.isHeld == true) wifiLock?.release() }
        runCatching { if (wakeLock?.isHeld == true) wakeLock?.release() }
        if (!store.isRevoked() && !store.isPatientRevoked() && !store.getToken().isNullOrBlank()) {
            ServiceKeepaliveScheduler.scheduleImmediateRestart(applicationContext, 1500L)
            ServiceKeepaliveScheduler.enqueueExpeditedCheck(applicationContext)
        }
        super.onDestroy()
    }
}
