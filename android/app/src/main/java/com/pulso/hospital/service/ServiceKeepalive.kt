package com.pulso.hospital.service

import android.app.ActivityManager
import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.ForegroundInfo
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.OutOfQuotaPolicy
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.pulso.hospital.MainActivity
import com.pulso.hospital.data.MonitoringMode
import com.pulso.hospital.data.PulsoApiClient
import com.pulso.hospital.data.SessionStore
import com.pulso.hospital.update.AppUpdateManager
import java.util.concurrent.TimeUnit

object ServiceKeepaliveScheduler {
    private const val WATCHDOG_UNIQUE_NAME = "pulso_connection_watchdog"
    private const val IMMEDIATE_UNIQUE_NAME = "pulso_immediate_keepalive"
    const val PAUSED_NOTIFICATION_ID = 4104
    const val WORKER_NOTIFICATION_ID = 4105

    fun scheduleImmediateRestart(context: Context, delayMs: Long = 1200L) {
        val store = SessionStore(context)
        if (store.getToken().isNullOrBlank() || store.isRevoked() || store.isPatientRevoked()) return

        runCatching {
            val am = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return@runCatching
            val intent = Intent(context, ServiceKeepaliveReceiver::class.java).apply {
                setPackage(context.packageName)
                action = "com.pulso.hospital.action.ALARM_KEEPALIVE"
            }
            val pi = PendingIntent.getBroadcast(
                context,
                4104,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            val triggerAt = SystemClock.elapsedRealtime() + delayMs
            am.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, triggerAt, pi)
        }
    }

    fun enqueueExpeditedCheck(context: Context) {
        val store = SessionStore(context)
        if (store.getToken().isNullOrBlank() || store.isRevoked() || store.isPatientRevoked()) return

        val req = OneTimeWorkRequestBuilder<PulsoKeepaliveWorker>()
            .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_FALLBACK)
            .build()
        WorkManager.getInstance(context).enqueueUniqueWork(
            IMMEDIATE_UNIQUE_NAME,
            ExistingWorkPolicy.REPLACE,
            req
        )
    }

    fun ensurePeriodicWatchdog(context: Context) {
        val store = SessionStore(context)
        if (store.getToken().isNullOrBlank() || store.isRevoked() || store.isPatientRevoked()) return

        val constraints = Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build()
        val req = PeriodicWorkRequestBuilder<PulsoKeepaliveWorker>(15, TimeUnit.MINUTES)
            .setConstraints(constraints)
            .build()
        WorkManager.getInstance(context).enqueueUniquePeriodicWork(
            WATCHDOG_UNIQUE_NAME,
            ExistingPeriodicWorkPolicy.KEEP,
            req
        )
    }

    fun cancelWatchdogs(context: Context) {
        WorkManager.getInstance(context).cancelUniqueWork(WATCHDOG_UNIQUE_NAME)
        WorkManager.getInstance(context).cancelUniqueWork(IMMEDIATE_UNIQUE_NAME)
        cancelAttentionNotifications(context)
    }

    fun isBackgroundRestricted(context: Context): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return false
        val am = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager ?: return false
        return am.isBackgroundRestricted
    }

    fun oemKeepAliveHint(): String {
        val m = Build.MANUFACTURER.lowercase()
        return when {
            m.contains("vivo") || m.contains("iqoo") ->
                "On Vivo: pull down Pulso in Recents to Lock it, and allow High Background Power Usage so closing apps never stops Pulso."
            m.contains("oppo") || m.contains("realme") || m.contains("oneplus") ->
                "On OPPO/ColorOS: Lock Pulso in Recents and allow Auto-launch + Unrestricted Battery so closing tabs never stops Pulso."
            m.contains("xiaomi") || m.contains("redmi") || m.contains("poco") ->
                "Allow Autostart, No Battery Restrictions, and Lock Pulso in Recents."
            else ->
                "Set Battery usage to Unrestricted and avoid force-stopping Pulso when switching to the hospital app."
        }
    }

    fun openOemBackgroundSettings(context: Context) {
        val m = Build.MANUFACTURER.lowercase()
        val candidates = mutableListOf<ComponentName>()
        when {
            m.contains("vivo") || m.contains("iqoo") -> {
                candidates.add(ComponentName("com.vivo.permissionmanager", "com.vivo.permissionmanager.activity.BgStartUpManagerActivity"))
                candidates.add(ComponentName("com.vivo.permissionmanager", "com.vivo.permissionmanager.activity.PurificationTabActivity"))
                candidates.add(ComponentName("com.iqoo.secure", "com.iqoo.secure.ui.phoneoptimize.AddWhiteListActivity"))
                candidates.add(ComponentName("com.iqoo.secure", "com.iqoo.secure.ui.phoneoptimize.BgStartUpManager"))
            }
            m.contains("oppo") || m.contains("realme") || m.contains("oneplus") -> {
                candidates.add(ComponentName("com.coloros.safecenter", "com.coloros.safecenter.permission.startup.StartupAppListActivity"))
                candidates.add(ComponentName("com.coloros.safecenter", "com.coloros.safecenter.startupapp.StartupAppListActivity"))
                candidates.add(ComponentName("com.oplus.battery", "com.oplus.powermanager.fuelgaue.PowerUsageModelActivity"))
                candidates.add(ComponentName("com.oppo.safe", "com.oppo.safe.permission.startup.StartupAppListActivity"))
            }
            m.contains("xiaomi") || m.contains("redmi") || m.contains("poco") -> {
                candidates.add(ComponentName("com.miui.securitycenter", "com.miui.permcenter.autostart.AutoStartManagementActivity"))
            }
        }
        for (cn in candidates) {
            val started = runCatching {
                val i = Intent().apply {
                    component = cn
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                context.startActivity(i)
                true
            }.getOrDefault(false)
            if (started) return
        }

        val batteryIntent = Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        if (runCatching { context.startActivity(batteryIntent) }.isSuccess) return

        val detailsIntent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
            data = Uri.parse("package:${context.packageName}")
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        runCatching { context.startActivity(detailsIntent) }
    }

    fun postPausedReconnectNotification(context: Context) {
        postAttentionNotification(
            context = context,
            title = "Pulso monitoring paused after closing app",
            body = "Tap to reconnect tablet monitoring, or Lock Pulso in Recents before switching apps."
        )
    }

    fun postCameraAttentionNotification(context: Context) {
        postAttentionNotification(
            context = context,
            title = "Doctor requested tablet camera",
            body = "Pulso was closed earlier — tap once to open Pulso and allow camera streaming."
        )
    }

    fun cancelAttentionNotifications(context: Context) {
        runCatching {
            context.getSystemService(NotificationManager::class.java)?.cancel(PAUSED_NOTIFICATION_ID)
        }
    }

    private fun postAttentionNotification(context: Context, title: String, body: String) {
        runCatching {
            val mgr = context.getSystemService(NotificationManager::class.java) ?: return
            mgr.createNotificationChannel(
                NotificationChannel("pulso_recovery", "Monitoring alerts", NotificationManager.IMPORTANCE_HIGH)
            )
            val openIntent = PendingIntent.getActivity(
                context,
                PAUSED_NOTIFICATION_ID,
                Intent(context, MainActivity::class.java).apply {
                    flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
                },
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            val notif = NotificationCompat.Builder(context, "pulso_recovery")
                .setSmallIcon(android.R.drawable.ic_menu_camera)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(NotificationCompat.BigTextStyle().bigText(body))
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setAutoCancel(true)
                .setContentIntent(openIntent)
                .build()
            mgr.notify(PAUSED_NOTIFICATION_ID, notif)
        }
    }
}

class ServiceKeepaliveReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val store = SessionStore(context)
        val hasSession = !store.getToken().isNullOrBlank()
        if (!hasSession || store.isRevoked() || store.isPatientRevoked()) return

        if (!MonitoringForegroundService.isRunning) {
            val started = MonitoringForegroundService.startKeepaliveFromBackground(context)
            if (!started) {
                ServiceKeepaliveScheduler.postPausedReconnectNotification(context)
            }
        }
        ServiceKeepaliveScheduler.enqueueExpeditedCheck(context)
    }
}

class PulsoKeepaliveWorker(
    appContext: Context,
    params: WorkerParameters
) : CoroutineWorker(appContext, params) {

    override suspend fun getForegroundInfo(): ForegroundInfo {
        val mgr = applicationContext.getSystemService(NotificationManager::class.java)
        mgr.createNotificationChannel(
            NotificationChannel("pulso_recovery", "Monitoring alerts", NotificationManager.IMPORTANCE_LOW)
        )
        val notif = NotificationCompat.Builder(applicationContext, "pulso_recovery")
            .setSmallIcon(android.R.drawable.ic_menu_camera)
            .setContentTitle("Pulso connection sync")
            .setContentText("Checking hospital connection and app updates")
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build()
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            ForegroundInfo(
                ServiceKeepaliveScheduler.WORKER_NOTIFICATION_ID,
                notif,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
            )
        } else {
            ForegroundInfo(ServiceKeepaliveScheduler.WORKER_NOTIFICATION_ID, notif)
        }
    }

    override suspend fun doWork(): Result {
        val ctx = applicationContext
        val store = SessionStore(ctx)
        val tok = store.getToken()

        if (!tok.isNullOrBlank() && !store.isRevoked() && !store.isPatientRevoked()) {
            if (!MonitoringForegroundService.isRunning) {
                val restarted = MonitoringForegroundService.startKeepaliveFromBackground(ctx)
                if (!restarted) {
                    ServiceKeepaliveScheduler.postPausedReconnectNotification(ctx)
                    val caps = MonitoringForegroundService.detectCapabilities(ctx)
                    PulsoApiClient().heartbeat(
                        token = tok,
                        activeCamera = "none",
                        mode = MonitoringMode.IDLE,
                        monitoringActive = false,
                        caps = caps,
                        lastError = "Paused after closing app in Recents — tap Pulso notification to reconnect live WebSocket"
                    )
                }
            }
        }

        // Silently pre-download & SHA-256 verify newer GitHub release APKs in background
        AppUpdateManager.checkAndPrefetchUpdate(ctx)
        return Result.success()
    }
}
