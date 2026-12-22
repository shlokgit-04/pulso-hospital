package com.pulso.hospital

import android.Manifest
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.os.IBinder
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.view.PreviewView
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.core.content.ContextCompat
import com.pulso.hospital.data.AppUpdateInfo
import com.pulso.hospital.data.MonitoringMode
import com.pulso.hospital.data.PatientProfile
import com.pulso.hospital.data.PulsoApiClient
import com.pulso.hospital.service.MonitoringForegroundService
import com.pulso.hospital.ui.BloodPressureScreen
import com.pulso.hospital.ui.HeartbeatScreen
import com.pulso.hospital.ui.HomeScreen
import com.pulso.hospital.ui.MoodScreen
import com.pulso.hospital.ui.PatientAuthScreen
import com.pulso.hospital.ui.theme.PulsoTheme
import com.pulso.hospital.update.AppUpdateManager
import kotlinx.coroutines.launch

private enum class Screen { HOME, HEARTBEAT, BP, MOOD }

class MainActivity : ComponentActivity() {
    private var boundService: MonitoringForegroundService? = null
    private var isBound = false
    private var pendingPreview: PreviewView? = null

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
                var updateProgress by remember { mutableStateOf<Int?>(null) }

                val permissionLauncher = rememberLauncherForActivityResult(
                    ActivityResultContracts.RequestMultiplePermissions()
                ) { grants ->
                    val camGranted = grants[Manifest.permission.CAMERA] == true || hasCameraPermission()
                    if (camGranted) pendingMode?.let { startMonitoringAndBind(it) }
                    pendingMode = null
                }

                fun ensurePermissionsAndStart(mode: MonitoringMode) {
                    val needed = mutableListOf<String>()
                    if (!hasCameraPermission()) needed.add(Manifest.permission.CAMERA)
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                        ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
                    ) needed.add(Manifest.permission.POST_NOTIFICATIONS)
                    if (needed.isEmpty()) startMonitoringAndBind(mode)
                    else { pendingMode = mode; permissionLauncher.launch(needed.toTypedArray()) }
                }

                LaunchedEffect(patient?.id) {
                    if (patient != null) {
                        availableUpdate = AppUpdateManager.checkForUpdate()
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

                if (patient == null) {
                    PatientAuthScreen(
                        loading = authLoading,
                        errorMessage = authError,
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
                        onRegister = { fullName, age, gender, username, pw ->
                            authLoading = true; authError = null
                            scope.launch {
                                val caps = MonitoringForegroundService.detectCapabilities(this@MainActivity)
                                api.register(fullName, age, gender, username, pw, store.getOrCreateDeviceKey(), caps)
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
                            availableUpdate = availableUpdate,
                            updateProgress = updateProgress,
                            onInstallUpdate = {
                                val upd = availableUpdate ?: return@HomeScreen
                                updateProgress = 0
                                scope.launch {
                                    AppUpdateManager.downloadAndVerify(this@MainActivity, upd) { pct -> updateProgress = pct }
                                        .onSuccess { file -> AppUpdateManager.launchSystemInstaller(this@MainActivity, file) }
                                    updateProgress = null
                                }
                            },
                            onCheckUpdates = {
                                scope.launch { availableUpdate = AppUpdateManager.checkForUpdate() }
                            },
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

    private fun startMonitoringAndBind(mode: MonitoringMode) {
        MonitoringForegroundService.startMode(this, mode)
        if (!isBound) {
            bindService(Intent(this, MonitoringForegroundService::class.java), conn, Context.BIND_AUTO_CREATE)
            isBound = true
        }
    }

    override fun onStop() {
        // Detach UI Preview cleanly; MonitoringForegroundService keeps running independently!
        boundService?.attachPreviewSurface(null)
        super.onStop()
    }

    override fun onDestroy() {
        if (isBound) { runCatching { unbindService(conn) }; isBound = false }
        super.onDestroy()
    }
}
