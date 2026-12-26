package com.pulso.hospital.update

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import androidx.core.app.NotificationCompat
import androidx.core.content.IntentCompat
import com.pulso.hospital.MainActivity
import java.io.File

class AppUpdateInstallReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        when (status) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                val confirmIntent = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_INTENT, Intent::class.java)
                if (confirmIntent != null) {
                    confirmIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    runCatching { context.startActivity(confirmIntent) }.onFailure {
                        postUpdatePromptNotification(context, confirmIntent)
                    }
                }
            }
            PackageInstaller.STATUS_SUCCESS -> {
                File(context.cacheDir, "updates").deleteRecursively()
                (context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager)?.cancel(4106)
            }
            else -> {
                // User aborted or system declined silent install — allow manual retry in UI cleanly
                val message = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)
                if (!message.isNullOrBlank()) {
                    AppUpdateManager.lastInstallError = message
                }
            }
        }
    }

    private fun postUpdatePromptNotification(context: Context, confirmIntent: Intent) {
        runCatching {
            val mgr = context.getSystemService(NotificationManager::class.java) ?: return
            mgr.createNotificationChannel(
                NotificationChannel("pulso_updates", "Pulso app updates", NotificationManager.IMPORTANCE_HIGH)
            )
            val pi = PendingIntent.getActivity(
                context,
                4106,
                confirmIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            val notif = NotificationCompat.Builder(context, "pulso_updates")
                .setSmallIcon(android.R.drawable.stat_sys_download_done)
                .setContentTitle("Pulso update ready to install")
                .setContentText("Tap to finish updating Pulso in place (account stays logged in).")
                .setAutoCancel(true)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setContentIntent(pi)
                .build()
            mgr.notify(4106, notif)
        }
    }
}
