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
 * Device restart recovery receiver.
 *
 * NOTE: On Android 14/15/16, starting a `camera` foreground service directly from BOOT_COMPLETED
 * is restricted by the OS unless the tablet is configured as a Device Owner / Kiosk app.
 * We respect Android security restrictions by posting a clear high-priority resume notification
 * that immediately restarts the last authorized monitoring session on tap.
 */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED &&
            intent.action != Intent.ACTION_LOCKED_BOOT_COMPLETED
        ) return

        val store = SessionStore(context)
        val hasSession = !store.getToken().isNullOrBlank()
        val lastMode = store.getLastMonitoringMode()
        if (!hasSession || store.isRevoked() || lastMode == MonitoringMode.IDLE) return

        val mgr = context.getSystemService(NotificationManager::class.java)
        mgr.createNotificationChannel(
            NotificationChannel("pulso_recovery", "Monitoring recovery", NotificationManager.IMPORTANCE_HIGH)
        )
        val resumeIntent = PendingIntent.getActivity(
            context, 99,
            Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
                putExtra("resume_mode", lastMode.apiValue)
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val notification = NotificationCompat.Builder(context, "pulso_recovery")
            .setSmallIcon(android.R.drawable.ic_menu_camera)
            .setContentTitle("Pulso Hospital restarted")
            .setContentText("Tap to resume authorized ${lastMode.label.lowercase()}.")
            .setAutoCancel(true)
            .setContentIntent(resumeIntent)
            .build()
        mgr.notify(4103, notification)
    }
}
