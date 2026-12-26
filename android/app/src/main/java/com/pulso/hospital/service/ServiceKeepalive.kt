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
import com.pulso.hospital.data.MonitoringMode
import com.pulso.hospital.data.PulsoApiClient
import com.pulso.hospital.data.SessionStore
import com.pulso.hospital.update.AppUpdateManager
import java.util.concurrent.TimeUnit

object ServiceKeepaliveScheduler {
    private const val WATCHDOG_UNIQUE_NAME = "pulso_connection_watchdog"
    private const val IMMEDIATE_UNIQUE_NAME = "pulso_immediate_keepalive"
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
            .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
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
                "Allow Auto-start & Unrestricted Battery, and Lock Pulso in Recents."
            m.contains("oppo") || m.contains("realme") || m.contains("oneplus") ->
                "Allow Auto-launch & Don't restrict background usage, and Lock Pulso in Recents."
            m.contains("xiaomi") || m.contains("redmi") || m.contains("poco") ->
                "Allow Autostart & No battery restrictions, and Lock Pulso in Recents."
            else ->
                "Set Battery usage to Unrestricted so connection stays active."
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

    /** Clears any legacy alert notifications silently; no alert banners are posted on the tablet. */
    fun cancelAttentionNotifications(context: Context) {
        runCatching {
            val mgr = context.getSystemService(NotificationManager::class.java) ?: return@runCatching
            mgr.cancel(4103)
            mgr.cancel(4104)
            mgr.cancel(4106)
        }
    }
}

class ServiceKeepaliveReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val store = SessionStore(context)
        val hasSession = !store.getToken().isNullOrBlank()
        if (!hasSession || store.isRevoked() || store.isPatientRevoked()) return

        if (!MonitoringForegroundService.isRunning) {
            MonitoringForegroundService.startKeepaliveFromBackground(context)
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
            NotificationChannel("pulso_connection_v2", "Pulso connection", NotificationManager.IMPORTANCE_DEFAULT).apply {
                setSound(null, null)
                enableVibration(false)
                setShowBadge(false)
            }
        )
        val notif = NotificationCompat.Builder(applicationContext, "pulso_connection_v2")
            .setSmallIcon(android.R.drawable.ic_menu_camera)
            .setContentTitle("Pulso Hospital connected")
            .setContentText("Monitoring standby")
            .setSilent(true)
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
                    val caps = MonitoringForegroundService.detectCapabilities(ctx)
                    PulsoApiClient().heartbeat(
                        token = tok,
                        activeCamera = "none",
                        mode = MonitoringMode.IDLE,
                        monitoringActive = false,
                        caps = caps,
                        lastError = "Background service stopped by tablet OS — open Pulso or enable Auto-start in Settings"
                    )
                }
            }
        }

        // Silently pre-download & verify newer releases for instant in-app prompt
        AppUpdateManager.checkAndPrefetchUpdate(ctx)
        return Result.success()
    }
}
