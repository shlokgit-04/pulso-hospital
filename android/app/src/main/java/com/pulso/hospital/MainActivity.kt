package com.pulso.hospital

import android.Manifest
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.IBinder
import android.os.PowerManager
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.view.PreviewView
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.pulso.hospital.data.AppUpdateInfo
import com.pulso.hospital.data.MonitoringMode
import com.pulso.hospital.data.PatientProfile
import com.pulso.hospital.data.PulsoApiClient
import com.pulso.hospital.service.MonitoringForegroundService
import com.pulso.hospital.service.ServiceKeepaliveScheduler
import com.pulso.hospital.ui.BloodPressureScreen
import com.pulso.hospital.ui.HeartbeatScreen
import com.pulso.hospital.ui.HomeScreen
import com.pulso.hospital.ui.MoodScreen
import com.pulso.hospital.ui.PatientAuthScreen
import com.pulso.hospital.ui.theme.PulsoTheme
import com.pulso.hospital.update.AppUpdateManager
import kotlinx.coroutines.launch
import java.io.File

private enum class Screen { HOME, HEARTBEAT, BP, MOOD }

class MainActivity : ComponentActivity() {
    private var boundService: MonitoringForegroundService? = null
    private var isBound = false
    private var pendingPreview: PreviewView? = null
    private var autoTriggerUpdateFromIntent by mutableStateOf(false)

    private val conn = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName?, service: IBinder?) {
            val svc = (service as? MonitoringForegroundService.LocalBinder)?.service()
            boundService = svc
            pendingPreview?.let { svc?.attachPreviewSurface(it.surfaceProvider) }
        }

        override fun onServiceDisconnected(name: ComponentName?) {
            boundService = null
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val store = (application as PulsoApp).sessionStore
        val api = PulsoApiClient()
        val resumeModeRaw = intent?.getStringExtra("resume_mode")
        if (intent?.getBooleanExtra("trigger_update", false) == true) {
            autoTriggerUpdateFromIntent = true
        }

        setContent {
            PulsoTheme {
                val scope = rememberCoroutineScope()
                val liveState by MonitoringForegroundService.state.collectAsState()
                var patient by remember { mutableStateOf<PatientProfile?>(store.getPatient()) }
                var authLoading by remember { mutableStateOf(false) }
                var authError by remember { mutableStateOf<String?>(null) }
                var screen by remember { mutableStateOf(Screen.HOME) }
                var hasMoodConsent by remember { mutableStateOf(store.hasMoodConsent()) }
                var pendingMode by remember { mutableStateOf<MonitoringMode?>(null) }
                var availableUpdate by remember { mutableStateOf<AppUpdateInfo?>(null) }
                var updateDismissedVersion by remember { mutableStateOf<String?>(null) }
                var updateProgress by remember { mutableStateOf<Int?>(null) }
                var updateError by remember { mutableStateOf<String?>(null) }
                var cachedReadyVer by remember { mutableStateOf<String?>(null) }
                var pendingApkPath by remember { mutableStateOf<String?>(null) }
                var lastUpdateCheckMs by remember { mutableStateOf(0L) }
                var cameraPermGranted by remember { mutableStateOf(hasCameraPermission()) }

                val permissionLauncher = rememberLauncherForActivityResult(
                    ActivityResultContracts.RequestMultiplePermissions()
                ) { grants ->
                    val camGranted = grants[Manifest.permission.CAMERA] == true || hasCameraPermission()
                    cameraPermGranted = camGranted
                    if (camGranted) {
                        val mode = pendingMode
                        if (mode != null) startMonitoringAndBind(mode)
                        else if (patient != null) startIdleAndBind()
                    }
                    pendingMode = null
                }

                fun ensurePermissionsAndStart(mode: MonitoringMode?) {
                    val needed = mutableListOf<String>()
                    if (!hasCameraPermission()) needed.add(Manifest.permission.CAMERA)
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                        ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
                    ) needed.add(Manifest.permission.POST_NOTIFICATIONS)
                    if (needed.isEmpty()) {
                        cameraPermGranted = true
                        if (mode != null) startMonitoringAndBind(mode) else startIdleAndBind()
                    } else {
                        pendingMode = mode
                        permissionLauncher.launch(needed.toTypedArray())
                    }
                }

                fun triggerUpdateInstall() {
                    val upd = availableUpdate ?: return
                    updateError = null
                    val cachedReady = AppUpdateManager.getCachedVerifiedApk(this@MainActivity, upd)
                    if (cachedReady != null) {
                        val launched = AppUpdateManager.launchSystemInstaller(this@MainActivity, cachedReady)
                        pendingApkPath = if (!launched) cachedReady.absolutePath else null
                        return
                    }
                    updateProgress = 0
                    scope.launch {
                        AppUpdateManager.downloadAndVerify(this@MainActivity, upd) { pct -> updateProgress = pct }
                            .onSuccess { file ->
                                val launched = AppUpdateManager.launchSystemInstaller(this@MainActivity, file)
                                pendingApkPath = if (!launched) file.absolutePath else null
                            }
                            .onFailure { err ->
                                updateError = err.message ?: "Update download failed"
                            }
                        updateProgress = null
                    }
                }

                // Auto-check GitHub Releases + pre-download silently in background on launch and resume
                val lifecycleOwner = LocalLifecycleOwner.current
                DisposableEffect(lifecycleOwner) {
                    val obs = LifecycleEventObserver { _, event ->
                        if (event == Lifecycle.Event.ON_RESUME) {
                            val pendingPath = pendingApkPath
                            if (pendingPath != null &&
                                (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || packageManager.canRequestPackageInstalls())
                            ) {
                                val f = File(pendingPath)
                                pendingApkPath = null
                                if (f.exists()) AppUpdateManager.launchSystemInstaller(this@MainActivity, f)
                            }
                            val curPatient = store.getPatient()
                            if (curPatient != null && !store.isRevoked() && hasCameraPermission()) {
                                // Refresh foreground camera-FGS eligibility cleanly whenever tablet UI returns to foreground
                                startIdleAndBind()
                            }
                            val nowMs = System.currentTimeMillis()
                            if (nowMs - lastUpdateCheckMs >= 60_000L) {
                                lastUpdateCheckMs = nowMs
                                scope.launch {
                                    val found = AppUpdateManager.checkForUpdate()
                                    availableUpdate = found
                                    if (found != null) {
                                        AppUpdateManager.checkAndPrefetchUpdate(this@MainActivity)?.let { (upd, _) ->
                                            cachedReadyVer = upd.versionName
                                        }
                                    }
                                }
                            }
                        }
                    }
                    lifecycleOwner.lifecycle.addObserver(obs)
                    onDispose { lifecycleOwner.lifecycle.removeObserver(obs) }
                }

                LaunchedEffect(patient?.id) {
                    lastUpdateCheckMs = System.currentTimeMillis()
                    val found = AppUpdateManager.checkForUpdate()
                    availableUpdate = found
                    if (found != null) {
                        AppUpdateManager.checkAndPrefetchUpdate(this@MainActivity)?.let { (upd, _) ->
                            cachedReadyVer = upd.versionName
                        }
                        if (autoTriggerUpdateFromIntent) {
                            autoTriggerUpdateFromIntent = false
                            triggerUpdateInstall()
                        }
                    }
                    if (patient != null) {
                        ServiceKeepaliveScheduler.ensurePeriodicWatchdog(this@MainActivity)
                        if (resumeModeRaw.isNullOrBlank()) ensurePermissionsAndStart(null)
                    }
                }

                LaunchedEffect(liveState.readyUpdateVersion) {
                    val readyVer = liveState.readyUpdateVersion
                    if (!readyVer.isNullOrBlank() && availableUpdate?.versionName != readyVer) {
                        availableUpdate = AppUpdateManager.checkForUpdate()
                    }
                }

                LaunchedEffect(autoTriggerUpdateFromIntent, availableUpdate?.versionName) {
                    if (autoTriggerUpdateFromIntent && availableUpdate != null) {
                        autoTriggerUpdateFromIntent = false
                        triggerUpdateInstall()
                    }
                }

                LaunchedEffect(resumeModeRaw, patient?.id) {
                    if (patient != null && !resumeModeRaw.isNullOrBlank()) {
                        val mode = MonitoringMode.entries.firstOrNull { it.apiValue == resumeModeRaw }
                        if (mode != null && mode != MonitoringMode.IDLE) {
                            screen = when (mode) {
                                MonitoringMode.HEARTBEAT -> Screen.HEARTBEAT
                                MonitoringMode.BP -> Screen.BP
                                MonitoringMode.MOOD -> Screen.MOOD
                                else -> Screen.HOME
                            }
                            ensurePermissionsAndStart(mode)
                        }
                    }
                }

                val updToShow = availableUpdate
                if (updToShow != null && updateDismissedVersion != updToShow.versionName) {
                    AlertDialog(
                        onDismissRequest = { if (updateProgress == null) updateDismissedVersion = updToShow.versionName },
                        title = { Text("Pulso update v${updToShow.versionName} available") },
                        text = {
                            Text(
                                when {
                                    updateProgress != null -> "Downloading release v${updToShow.versionName} from GitHub ($updateProgress%)..."
                                    !updateError.isNullOrBlank() -> "Update error: $updateError"
                                    pendingApkPath != null -> "Permission granted — tap Update now to install v${updToShow.versionName}."
                                    liveState.readyUpdateVersion == updToShow.versionName || cachedReadyVer == updToShow.versionName -> "Release v${updToShow.versionName} is downloaded and verified. Tap Update now for 1-tap install (login stays intact)."
                                    else -> "A newer release was published on GitHub. Your login and consent settings stay intact."
                                }
                            )
                        },
                        confirmButton = {
                            TextButton(enabled = updateProgress == null, onClick = { triggerUpdateInstall() }) {
                                Text(if (updateProgress != null) "$updateProgress%" else "Update now")
                            }
                        },
                        dismissButton = {
                            if (updateProgress == null) {
                                TextButton(onClick = { updateDismissedVersion = updToShow.versionName }) {
                                    Text("Later")
                                }
                            }
                        }
                    )
                }

                if (patient == null) {
                    PatientAuthScreen(
                        loading = authLoading,
                        errorMessage = authError,
                        availableUpdate = availableUpdate,
                        updateProgress = updateProgress,
                        onInstallUpdate = { triggerUpdateInstall() },
                        onLogin = { username, pw ->
                            authLoading = true; authError = null
                            scope.launch {
                                val caps = MonitoringForegroundService.detectCapabilities(this@MainActivity)
                                api.login(username, pw, store.getOrCreateDeviceKey(), caps)
                                    .onSuccess { res -> store.saveSession(res.token, res.patient); patient = res.patient }
                                    .onFailure { authError = it.message ?: "Sign in failed" }
                                authLoading = false
                            }
                        },
                        onRegister = { fullName, age, gender, room, username, pw ->
                            authLoading = true; authError = null
                            scope.launch {
                                val caps = MonitoringForegroundService.detectCapabilities(this@MainActivity)
                                api.register(fullName, age, gender, username, pw, store.getOrCreateDeviceKey(), caps, room)
                                    .onSuccess { res -> store.saveSession(res.token, res.patient); patient = res.patient }
                                    .onFailure { authError = it.message ?: "Registration failed" }
                                authLoading = false
                            }
                        }
                    )
                } else {
                    val p = patient!!
                    when (screen) {
                        Screen.HOME -> HomeScreen(
                            patient = p,
                            liveState = liveState,
                            cameraPermGranted = cameraPermGranted,
                            batteryOptimized = !isIgnoringBatteryOptimizations(),
                            backgroundRestricted = ServiceKeepaliveScheduler.isBackgroundRestricted(this@MainActivity),
                            oemKeepAliveHint = ServiceKeepaliveScheduler.oemKeepAliveHint(),
                            availableUpdate = availableUpdate,
                            updateProgress = updateProgress,
                            onInstallUpdate = { triggerUpdateInstall() },
                            onCheckUpdates = {
                                scope.launch {
                                    val found = AppUpdateManager.checkForUpdate()
                                    availableUpdate = found
                                    if (found != null) {
                                        updateDismissedVersion = null
                                        AppUpdateManager.checkAndPrefetchUpdate(this@MainActivity)?.let { (upd, _) ->
                                            cachedReadyVer = upd.versionName
                                        }
                                    }
                                }
                            },
                            onRequestCameraReady = { ensurePermissionsAndStart(null) },
                            onRequestBatteryExempt = { openBatteryExemption() },
                            onOpenOemKeepAlive = { ServiceKeepaliveScheduler.openOemBackgroundSettings(this@MainActivity) },
                            onOpenHeartbeat = {
                                screen = Screen.HEARTBEAT
                                ensurePermissionsAndStart(MonitoringMode.HEARTBEAT)
                            },
                            onOpenBp = {
                                screen = Screen.BP
                                ensurePermissionsAndStart(MonitoringMode.BP)
                            },
                            onOpenMood = {
                                screen = Screen.MOOD
                                if (!p.isMinor || hasMoodConsent) ensurePermissionsAndStart(MonitoringMode.MOOD)
                            },
                            onRevokeMonitoring = { MonitoringForegroundService.revoke(this@MainActivity) },
                            onSignOut = {
                                val tok = store.getToken()
                                MonitoringForegroundService.revoke(this@MainActivity)
                                scope.launch { if (!tok.isNullOrBlank()) api.logout(tok) }
                                store.clearSession()
                                hasMoodConsent = false
                                patient = null
                                screen = Screen.HOME
                            }
                        )
                        Screen.HEARTBEAT -> HeartbeatScreen(
                            liveState = liveState,
                            onAttachPreview = { pv ->
                                pendingPreview = pv
                                boundService?.attachPreviewSurface(pv.surfaceProvider)
                            },
                            onStartSelfTest = { ensurePermissionsAndStart(MonitoringMode.HEARTBEAT) },
                            onStopSelfTest = { MonitoringForegroundService.stopSelfTest(this@MainActivity) },
                            onBack = {
                                pendingPreview = null
                                boundService?.attachPreviewSurface(null)
                                screen = Screen.HOME
                            }
                        )
                        Screen.BP -> BloodPressureScreen(
                            liveState = liveState,
                            onSubmitCuffReading = { reading ->
                                if (boundService != null) boundService?.pushBp(reading)
                                else store.getToken()?.let { tok -> scope.launch { api.sendBp(tok, reading) } }
                            },
                            onBack = {
                                MonitoringForegroundService.stopSelfTest(this@MainActivity)
                                screen = Screen.HOME
                            }
                        )
                        Screen.MOOD -> MoodScreen(
                            patient = p,
                            hasMoodConsent = hasMoodConsent,
                            liveState = liveState,
                            onAttachPreview = { pv ->
                                pendingPreview = pv
                                boundService?.attachPreviewSurface(pv.surfaceProvider)
                            },
                            onGrantConsent = { name, rel ->
                                store.setMoodConsent(true)
                                hasMoodConsent = true
                                store.getToken()?.let { tok -> scope.launch { api.recordConsent(tok, "mood_detection_child", true, name, rel) } }
                                ensurePermissionsAndStart(MonitoringMode.MOOD)
                            },
                            onBack = {
                                pendingPreview = null
                                boundService?.attachPreviewSurface(null)
                                MonitoringForegroundService.stopMood(this@MainActivity)
                                screen = Screen.HOME
                            }
                        )
                    }
                }
            }
        }
    }

    private fun hasCameraPermission(): Boolean =
        ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED

    private fun startIdleAndBind() {
        MonitoringForegroundService.startIdle(this)
        if (!isBound) {
            bindService(Intent(this, MonitoringForegroundService::class.java), conn, Context.BIND_AUTO_CREATE)
            isBound = true
        }
    }

    private fun startMonitoringAndBind(mode: MonitoringMode) {
        MonitoringForegroundService.startMode(this, mode)
        if (!isBound) {
            bindService(Intent(this, MonitoringForegroundService::class.java), conn, Context.BIND_AUTO_CREATE)
            isBound = true
        }
    }

    private fun isIgnoringBatteryOptimizations(): Boolean {
        val pm = getSystemService(POWER_SERVICE) as? PowerManager ?: return true
        return pm.isIgnoringBatteryOptimizations(packageName)
    }

    private fun openBatteryExemption() {
        runCatching {
            val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                data = Uri.parse("package:$packageName")
            }
            startActivity(intent)
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (intent.getBooleanExtra("trigger_update", false)) {
            autoTriggerUpdateFromIntent = true
        }
    }

    override fun onStart() {
        super.onStart()
        val store = (application as PulsoApp).sessionStore
        if (store.getPatient() != null && !store.isRevoked() && MonitoringForegroundService.isRunning && !isBound) {
            runCatching {
                bindService(Intent(this, MonitoringForegroundService::class.java), conn, Context.BIND_AUTO_CREATE)
                isBound = true
            }
        }
    }

    override fun onStop() {
        // Detach UI Preview cleanly, turn OFF torch, and unbind UI so Activity closing never drags down ForegroundService
        boundService?.attachPreviewSurface(null)
        if (!isChangingConfigurations) {
            boundService?.handleUserLeftApp()
        }
        if (isBound) {
            runCatching { unbindService(conn) }
            isBound = false
            boundService = null
        }
        super.onStop()
    }

    override fun onDestroy() {
        if (isBound) { runCatching { unbindService(conn) }; isBound = false }
        super.onDestroy()
    }
}
