package com.pulso.hospital.service

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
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
import com.pulso.hospital.ppg.SignalQualityState
import com.pulso.hospital.ppg.estimateOpticalBpTrend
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
import java.io.ByteArrayOutputStream
import java.util.concurrent.Executors

class MonitoringForegroundService : LifecycleService() {
    companion object {
        const val CHANNEL_ID = "pulso_monitoring_channel"
        const val NOTIFICATION_ID = 4102
        const val ACTION_START_MODE = "com.pulso.hospital.action.START_MODE"
        const val ACTION_SWITCH_CAMERA = "com.pulso.hospital.action.SWITCH_CAMERA"
        const val ACTION_REVOKE = "com.pulso.hospital.action.REVOKE"
        const val EXTRA_MODE = "mode"
        const val EXTRA_CAMERA = "camera"
        private const val TORCH_THERMAL_LIMIT_SEC = 25

        private val _state = MutableStateFlow(LiveMonitoringUiState())
        val state: StateFlow<LiveMonitoringUiState> = _state.asStateFlow()

        fun detectCapabilities(context: Context): DeviceCapabilities {
            val cm = context.getSystemService(Context.CAMERA_SERVICE) as CameraManager
            var front = false
            var rear = false
            var torch = false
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

        fun startMode(context: Context, mode: MonitoringMode) {
            val intent = Intent(context, MonitoringForegroundService::class.java).apply {
                action = ACTION_START_MODE
                putExtra(EXTRA_MODE, mode.apiValue)
            }
            ContextCompat.startForegroundService(context, intent)
        }

        fun revoke(context: Context) {
            val intent = Intent(context, MonitoringForegroundService::class.java).apply {
                action = ACTION_REVOKE
            }
            context.startService(intent)
        }
    }

    inner class LocalBinder : Binder() {
        fun service(): MonitoringForegroundService = this@MonitoringForegroundService
    }

    private val binder = LocalBinder()
    private val analysisExecutor = Executors.newSingleThreadExecutor()
    private val api = PulsoApiClient()
    private val analyzer = PpgAnalyzer(PpgMode.FINGERTIP)
    private lateinit var store: SessionStore
    private var moodClassifier: MoodClassifier? = null
    private var webrtc: WebRtcCameraEngine? = null
    private var realtime: RealtimeClient? = null
    private var cameraProvider: ProcessCameraProvider? = null
    private var activeCameraObj: Camera? = null
    private var previewUseCase: Preview? = null
    private var surfaceProvider: Preview.SurfaceProvider? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private var heartbeatJob: Job? = null
    private var torchTimerJob: Job? = null
    private var capabilities = DeviceCapabilities()

    private var activeLens: String = "rear"
    private var activeMode: MonitoringMode = MonitoringMode.IDLE
    private var lastUploadMs = 0L
    private var lastBpUploadMs = 0L
    private var lastMoodRunMs = 0L
    private var lastMoodUploadMs = 0L
    private var lastJpegMs = 0L
    private var torchStartMs = 0L

    override fun onCreate() {
        super.onCreate()
        store = SessionStore(this)
        capabilities = detectCapabilities(this)
        _state.update { it.copy(capabilities = capabilities, torchSupported = capabilities.hasTorch) }
        createNotificationChannel()
        acquireWakeLock()

        realtime = RealtimeClient(
            onConnectionChange = { connected ->
                _state.update { it.copy(wsConnected = connected) }
                if (connected) sendWsHeartbeat()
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

        moodClassifier = MoodClassifier()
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

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        super.onStartCommand(intent, flags, startId)
        ensureForeground("Pulso monitoring ready")

        when (intent?.action) {
            ACTION_REVOKE -> {
                performRevoke(notifyServer = true)
                return START_NOT_STICKY
            }
            ACTION_SWITCH_CAMERA -> {
                val cam = intent.getStringExtra(EXTRA_CAMERA) ?: "rear"
                switchCamera(cam, fromDoctor = false)
            }
            ACTION_START_MODE -> {
                val raw = intent.getStringExtra(EXTRA_MODE) ?: MonitoringMode.HEARTBEAT.apiValue
                val nextMode = MonitoringMode.entries.firstOrNull { it.apiValue == raw } ?: MonitoringMode.HEARTBEAT
                activateMode(nextMode)
            }
            else -> {
                store.getToken()?.let { realtime?.connect(it) }
            }
        }
        return START_STICKY
    }

    private fun activateMode(mode: MonitoringMode) {
        activeMode = mode
        store.setLastMonitoringMode(mode)
        store.setRevoked(false)
        analyzer.reset()
        torchStartMs = 0L
        _state.update {
            it.copy(
                mode = mode,
                monitoringRevoked = false,
                cameraError = null,
                torchThermalPaused = false,
                torchElapsedSeconds = 0,
                bpm = null,
                waveform = emptyList(),
                signalQuality = 0,
                ppgState = "calibrating",
                statusMessage = when (mode) {
                    MonitoringMode.HEARTBEAT -> "Place fingertip gently over rear camera & flash"
                    MonitoringMode.BP -> "Hold fingertip steady for experimental optical trend"
                    MonitoringMode.MOOD -> "Center face in front camera for expression screening"
                    MonitoringMode.CAMERA_ONLY -> "Doctor camera monitoring active"
                    MonitoringMode.IDLE -> "Ready"
                }
            )
        }

        val desiredLens = when (mode) {
            MonitoringMode.MOOD -> "front"
            MonitoringMode.HEARTBEAT, MonitoringMode.BP -> "rear"
            MonitoringMode.CAMERA_ONLY -> activeLens
            MonitoringMode.IDLE -> "none"
        }

        if (desiredLens == "none") {
            unbindCamera()
            return
        }

        analyzer.setMode(if (desiredLens == "front") PpgMode.FACE else PpgMode.FINGERTIP)
        ensureForeground(
            when (mode) {
                MonitoringMode.HEARTBEAT -> "Heartbeat & camera monitoring active"
                MonitoringMode.BP -> "BP optical trend & camera monitoring active"
                MonitoringMode.MOOD -> "Expression screening & camera monitoring active"
                MonitoringMode.CAMERA_ONLY -> "Authorized camera monitoring active"
                MonitoringMode.IDLE -> "Pulso ready"
            }
        )
        bindCamera(desiredLens, enableTorch = (desiredLens == "rear" && (mode == MonitoringMode.HEARTBEAT || mode == MonitoringMode.BP)))
        store.getToken()?.let { tok ->
            realtime?.connect(tok)
            lifecycleScope.launch {
                api.heartbeat(tok, desiredLens, mode, true, capabilities, resume = true)
            }
        }
    }

    private fun switchCamera(requested: String, fromDoctor: Boolean) {
        val target = if (requested == "front") "front" else "rear"
        if (target == "front" && !capabilities.hasFrontCamera) {
            val err = "Front camera is unavailable on this tablet"
            _state.update { it.copy(cameraError = err) }
            if (fromDoctor) realtime?.send(JSONObject().put("type", "camera_error").put("requested_camera", "front").put("error", err))
            return
        }
        if (target == "rear" && !capabilities.hasRearCamera) {
            val err = "Rear camera is unavailable on this tablet"
            _state.update { it.copy(cameraError = err) }
            if (fromDoctor) realtime?.send(JSONObject().put("type", "camera_error").put("requested_camera", "rear").put("error", err))
            return
        }
        if (store.isRevoked()) {
            if (fromDoctor) realtime?.send(JSONObject().put("type", "camera_error").put("requested_camera", target).put("error", "Monitoring is revoked on this tablet"))
            return
        }
        analyzer.setMode(if (target == "front") PpgMode.FACE else PpgMode.FINGERTIP)
        bindCamera(target, enableTorch = (target == "rear" && (activeMode == MonitoringMode.HEARTBEAT || activeMode == MonitoringMode.BP)))
    }

    private fun bindCamera(lens: String, enableTorch: Boolean) {
        val future = ProcessCameraProvider.getInstance(this)
        future.addListener({
            runCatching {
                val provider = future.get()
                cameraProvider = provider
                provider.unbindAll()

                val selector = if (lens == "front") {
                    CameraSelector.DEFAULT_FRONT_CAMERA
                } else {
                    CameraSelector.DEFAULT_BACK_CAMERA
                }

                val preview = Preview.Builder().build().also {
                    it.setSurfaceProvider(surfaceProvider)
                }
                previewUseCase = preview

                val resSelector = ResolutionSelector.Builder()
                    .setResolutionStrategy(
                        ResolutionStrategy(
                            Size(640, 480),
                            ResolutionStrategy.FALLBACK_RULE_CLOSEST_LOWER_THEN_HIGHER
                        )
                    )
                    .build()

                val analysis = ImageAnalysis.Builder()
                    .setResolutionSelector(resSelector)
                    .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                    .setOutputImageFormat(ImageAnalysis.OUTPUT_IMAGE_FORMAT_RGBA_8888)
                    .build()
                analysis.setAnalyzer(analysisExecutor) { proxy -> processFrame(proxy) }

                val camera = provider.bindToLifecycle(this, selector, preview, analysis)
                activeCameraObj = camera
                activeLens = lens

                val hasFlash = camera.cameraInfo.hasFlashUnit()
                val shouldTorch = enableTorch && hasFlash && lens == "rear"
                var torchOk = false
                if (shouldTorch) {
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
            }.onFailure { err ->
                val message = "Camera error: ${err.message ?: "unavailable"}"
                _state.update { it.copy(cameraStreaming = false, cameraError = message) }
                realtime?.send(JSONObject().put("type", "camera_error").put("requested_camera", lens).put("error", message))
            }
        }, ContextCompat.getMainExecutor(this))
    }

    private fun startTorchThermalWatcher() {
        torchTimerJob?.cancel()
        torchTimerJob = lifecycleScope.launch {
            while (isActive && _state.value.torchActive) {
                val elapsed = ((SystemClock.elapsedRealtime() - torchStartMs) / 1000L).toInt()
                _state.update { it.copy(torchElapsedSeconds = elapsed) }
                if (elapsed >= TORCH_THERMAL_LIMIT_SEC) {
                    runCatching { activeCameraObj?.cameraControl?.enableTorch(false) }
                    _state.update {
                        it.copy(
                            torchActive = false,
                            torchThermalPaused = true,
                            warningMessage = "Flashlight paused at 25s for thermal safety. Let lens cool before resuming."
                        )
                    }
                    sendCameraState(activeLens, true, false)
                    break
                }
                delay(1000L)
            }
        }
    }

    private fun unbindCamera() {
        torchTimerJob?.cancel()
        runCatching { activeCameraObj?.cameraControl?.enableTorch(false) }
        runCatching { cameraProvider?.unbindAll() }
        activeCameraObj = null
        activeLens = "none"
        _state.update { it.copy(activeCamera = "none", cameraStreaming = false, torchActive = false) }
        sendCameraState("none", false, false)
    }

    private fun processFrame(image: ImageProxy) {
        try {
            val bitmap = image.toBitmap()
            val rot = image.imageInfo.rotationDegrees
            val nowMs = SystemClock.elapsedRealtime().toDouble()

            // 1. Feed native WebRTC sender (zero contention!)
            webrtc?.pushBitmapFrame(bitmap, rot)

            // 2. Fallback low-res JPEG frame (~1 FPS) only when WebRTC peer isn't connected
            val wallNow = System.currentTimeMillis()
            if (webrtc?.isPeerConnected() != true && wallNow - lastJpegMs > 1000L) {
                lastJpegMs = wallNow
                sendFallbackJpeg(bitmap)
            }

            // 3. Original Pulso optical PPG signal processing (fingertip or 3-ROI facial POS)
            if (activeMode == MonitoringMode.HEARTBEAT || activeMode == MonitoringMode.BP) {
                val sample = extractRgbSample(bitmap, nowMs, isFace = (activeLens == "front"))
                val metrics = analyzer.pushSample(sample)
                val warning = when (metrics.warningKey) {
                    "warn_no_contact" -> "Cover both the rear camera lens and flashlight gently with your fingertip."
                    "warn_clipped" -> "Light clipped — reduce fingertip pressure slightly."
                    "warn_motion" -> "Hold still to stabilize the pulse signal."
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
                        BpReading(
                            systolic = it.systolic,
                            diastolic = it.diastolic,
                            pulse = Math.round(metrics.bpm).toInt(),
                            signalQuality = metrics.signalQuality,
                            source = it.source,
                            isExperimental = true,
                            timestampMs = wallNow
                        )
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

                // Upload live readings only when genuinely measured & above contact check
                if (metrics.bpm != null && metrics.signalQuality >= 25 && wallNow - lastUploadMs >= 1600L) {
                    lastUploadMs = wallNow
                    pushReading(metrics.bpm, metrics.signalQuality, metrics.hrvRmssd, metrics.hrvSdnn,
                        metrics.respiratoryRate, metrics.perfusionIndex, metrics.stressIndex,
                        metrics.rhythmRegularity, metrics.dominantChannel, metrics.state.apiValue,
                        metrics.filteredWaveform)
                }

                if (activeMode == MonitoringMode.BP && opticalBp != null && wallNow - lastBpUploadMs >= 8000L) {
                    lastBpUploadMs = wallNow
                    pushBp(opticalBp)
                }
            }

            // 4. On-device experimental ML Kit mood/expression classification (ZERO video saved)
            if (activeMode == MonitoringMode.MOOD && activeLens == "front" && wallNow - lastMoodRunMs >= 700L) {
                val patient = store.getPatient()
                val allowed = patient != null && (!patient.isMinor || store.hasMoodConsent())
                if (allowed) {
                    lastMoodRunMs = wallNow
                    val copy = bitmap.copy(Bitmap.Config.ARGB_8888, false)
                    moodClassifier?.classifyAsync(copy, rot) { result ->
                        copy.recycle()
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
        } catch (_: Exception) {
            // drop bad frame without crashing monitoring service
        } finally {
            image.close()
        }
    }

    private fun extractRgbSample(bitmap: Bitmap, timeMs: Double, isFace: Boolean): RgbSample {
        val vw = bitmap.width
        val vh = bitmap.height
        if (!isFace) {
            val pw = (vw * 0.36).toInt().coerceAtLeast(16)
            val ph = (vh * 0.36).toInt().coerceAtLeast(16)
            val sx = ((vw - pw) / 2).coerceAtLeast(0)
            val sy = ((vh - ph) / 2).coerceAtLeast(0)
            val patch = samplePatch(bitmap, sx, sy, pw, ph)
            return RgbSample(timeMs, patch.r, patch.g, patch.b, patch.clippedDarkPct, patch.clippedBrightPct)
        }
        val rois = listOf(
            samplePatch(bitmap, (vw * 0.42).toInt(), (vh * 0.22).toInt(), (vw * 0.16).toInt(), (vh * 0.12).toInt()),
            samplePatch(bitmap, (vw * 0.31).toInt(), (vh * 0.50).toInt(), (vw * 0.14).toInt(), (vh * 0.12).toInt()),
            samplePatch(bitmap, (vw * 0.55).toInt(), (vh * 0.50).toInt(), (vw * 0.14).toInt(), (vh * 0.12).toInt())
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

    private fun samplePatch(bitmap: Bitmap, sx: Int, sy: Int, w: Int, h: Int): RegionRgb {
        val safeX = sx.coerceIn(0, (bitmap.width - 1).coerceAtLeast(0))
        val safeY = sy.coerceIn(0, (bitmap.height - 1).coerceAtLeast(0))
        val safeW = w.coerceIn(1, bitmap.width - safeX)
        val safeH = h.coerceIn(1, bitmap.height - safeY)
        val stepX = (safeW / 24).coerceAtLeast(1)
        val stepY = (safeH / 24).coerceAtLeast(1)
        var rSum = 0.0; var gSum = 0.0; var bSum = 0.0
        var dark = 0; var bright = 0; var count = 0
        var y = safeY
        while (y < safeY + safeH) {
            var x = safeX
            while (x < safeX + safeW) {
                val c = bitmap.getPixel(x, y)
                val r = (c shr 16) and 0xFF
                val g = (c shr 8) and 0xFF
                val b = c and 0xFF
                rSum += r; gSum += g; bSum += b
                if (r <= 4 && g <= 4 && b <= 4) dark++
                if (r >= 252 && g >= 252 && b >= 252) bright++
                count++
                x += stepX
            }
            y += stepY
        }
        val d = count.coerceAtLeast(1).toDouble()
        return RegionRgb(rSum / d, gSum / d, bSum / d, dark / d, bright / d)
    }

    private fun sendFallbackJpeg(bitmap: Bitmap) {
        val targetW = 360.coerceAtMost(bitmap.width)
        val targetH = ((bitmap.height.toFloat() / bitmap.width.coerceAtLeast(1)) * targetW).toInt().coerceAtLeast(1)
        val scaled = Bitmap.createScaledBitmap(bitmap, targetW, targetH, true)
        val out = ByteArrayOutputStream()
        scaled.compress(Bitmap.CompressFormat.JPEG, 55, out)
        if (scaled != bitmap) scaled.recycle()
        val b64 = Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
        if (b64.length < 480_000) {
            realtime?.send(
                JSONObject()
                    .put("type", "frame")
                    .put("camera", if (activeLens == "front") "front" else "rear")
                    .put("jpeg_b64", b64)
            )
        }
    }

    private fun pushReading(
        bpm: Double, sqi: Int, rmssd: Double?, sdnn: Double?, resp: Double?,
        pi: Double?, stress: Int?, reg: Double?, channel: String?, state: String, waveform: List<Float>
    ) {
        val wfJson = JSONArray()
        waveform.takeLast(180).forEach { wfJson.put(it.toDouble()) }
        val modeLabel = if (activeLens == "front") "face" else "fingertip"
        val msg = JSONObject()
            .put("type", "reading")
            .put("mode", modeLabel)
            .put("bpm", bpm)
            .put("signal_quality", sqi)
            .put("state", state)
            .put("waveform_snapshot", wfJson)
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
            JSONObject()
                .put("type", "bp")
                .put("systolic", reading.systolic)
                .put("diastolic", reading.diastolic)
                .put("source", reading.source)
                .put("is_experimental", reading.isExperimental)
                .apply { if (reading.pulse != null) put("pulse", reading.pulse) }
        )
        store.getToken()?.let { tok -> lifecycleScope.launch { api.sendBp(tok, reading) } }
    }

    private fun pushMood(result: MoodResult) {
        realtime?.send(
            JSONObject()
                .put("type", "mood")
                .put("category", result.category.apiValue)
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
        )
    }

    private fun sendWsHeartbeat() {
        realtime?.send(
            JSONObject()
                .put("type", "heartbeat")
                .put("active_camera", activeLens)
                .put("monitoring_mode", activeMode.apiValue)
                .put("monitoring_active", _state.value.cameraStreaming)
                .put("has_front_camera", capabilities.hasFrontCamera)
                .put("has_rear_camera", capabilities.hasRearCamera)
                .put("has_torch", capabilities.hasTorch)
                .put("concurrent_cameras", capabilities.concurrentCameras)
        )
    }

    private fun handleRemoteCommand(msg: JSONObject) {
        when (msg.optString("type")) {
            "camera_switch" -> {
                val cam = msg.optString("camera", "rear")
                switchCamera(cam, fromDoctor = true)
            }
            "webrtc_watch" -> {
                val wid = msg.optString("watch_id")
                if (wid.isNotBlank() && !store.isRevoked()) {
                    if (activeLens == "none") bindCamera(if (capabilities.hasRearCamera) "rear" else "front", false)
                    webrtc?.startOffer(wid)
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
            "webrtc_close" -> webrtc?.closePeer()
            "revoke_monitoring" -> performRevoke(notifyServer = false)
        }
    }

    private fun performRevoke(notifyServer: Boolean) {
        store.setRevoked(true)
        store.setLastMonitoringMode(MonitoringMode.IDLE)
        activeMode = MonitoringMode.IDLE
        webrtc?.closePeer()
        unbindCamera()
        _state.update {
            it.copy(
                mode = MonitoringMode.IDLE,
                monitoringRevoked = true,
                cameraStreaming = false,
                torchActive = false,
                bpm = null,
                waveform = emptyList(),
                statusMessage = "Monitoring revoked"
            )
        }
        realtime?.send(JSONObject().put("type", "revoked"))
        if (notifyServer) {
            store.getToken()?.let { tok -> lifecycleScope.launch { api.revokeMonitoring(tok) } }
        }
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun startHeartbeatLoop() {
        heartbeatJob?.cancel()
        heartbeatJob = lifecycleScope.launch(Dispatchers.IO) {
            while (isActive) {
                delay(15_000L)
                sendWsHeartbeat()
                store.getToken()?.let { tok ->
                    api.heartbeat(tok, activeLens, activeMode, _state.value.cameraStreaming, capabilities)
                }
            }
        }
    }

    private fun createNotificationChannel() {
        val mgr = getSystemService(NotificationManager::class.java)
        val channel = NotificationChannel(
            CHANNEL_ID,
            "Pulso active monitoring",
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = "Persistent indicator while camera or vital-sign monitoring is active"
        }
        mgr.createNotificationChannel(channel)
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
            .setContentIntent(openIntent)
            .addAction(0, "Revoke", revokeIntent)
            .build()

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA)
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    private fun acquireWakeLock() {
        val pm = getSystemService(POWER_SERVICE) as PowerManager
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "pulso:monitoring").apply {
            setReferenceCounted(false)
            acquire(6 * 60 * 60 * 1000L)
        }
    }

    override fun onDestroy() {
        heartbeatJob?.cancel()
        torchTimerJob?.cancel()
        unbindCamera()
        webrtc?.release()
        moodClassifier?.close()
        realtime?.disconnect()
        analysisExecutor.shutdown()
        runCatching { if (wakeLock?.isHeld == true) wakeLock?.release() }
        super.onDestroy()
    }
}
