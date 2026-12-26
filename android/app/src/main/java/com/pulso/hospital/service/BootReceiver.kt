package com.pulso.hospital.service

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat
import com.pulso.hospital.MainActivity
import com.pulso.hospital.data.MonitoringMode
import com.pulso.hospital.data.SessionStore

/**
 * Device restart and in-place app-update recovery receiver.
 *
 * - On `MY_PACKAGE_REPLACED` (right after OTA update finishes), restarts standby telemetry
 *   automatically in the background without requiring manual login or app launch.
 * - On `BOOT_COMPLETED`, arms background keepalive watchdog and attempts safe standby start
 *   (or posts a high-priority tap-to-resume notification if restricted by Android 15 boot rules).
 */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.action ?: return
        if (action != Intent.ACTION_BOOT_COMPLETED &&
            action != Intent.ACTION_LOCKED_BOOT_COMPLETED &&
            action != Intent.ACTION_MY_PACKAGE_REPLACED
        ) return

        val store = SessionStore(context)
        val hasSession = !store.getToken().isNullOrBlank()
        if (!hasSession || store.isRevoked() || store.isPatientRevoked()) return

        ServiceKeepaliveScheduler.ensurePeriodicWatchdog(context)
        val restarted = MonitoringForegroundService.startKeepaliveFromBackground(context)
        if (restarted) return

        val lastMode = store.getLastMonitoringMode()
        val mgr = context.getSystemService(NotificationManager::class.java) ?: return
        mgr.createNotificationChannel(
            NotificationChannel("pulso_recovery", "Monitoring alerts", NotificationManager.IMPORTANCE_HIGH)
        )
        val resumeIntent = PendingIntent.getActivity(
            context,
            99,
            Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
                if (lastMode != MonitoringMode.IDLE) putExtra("resume_mode", lastMode.apiValue)
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val subtitle = if (action == Intent.ACTION_MY_PACKAGE_REPLACED) {
            "Pulso updated cleanly. Tap once to resume live camera readiness."
        } else {
            "Tablet restarted. Tap once to reconnect live hospital monitoring."
        }
        val notification = NotificationCompat.Builder(context, "pulso_recovery")
            .setSmallIcon(android.R.drawable.ic_menu_camera)
            .setContentTitle("Pulso Hospital ready")
            .setContentText(subtitle)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(resumeIntent)
            .build()
        mgr.notify(4103, notification)
    }
}
