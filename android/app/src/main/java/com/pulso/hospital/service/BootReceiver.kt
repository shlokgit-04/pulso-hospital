package com.pulso.hospital.service

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.pulso.hospital.data.SessionStore

/**
 * Silent device restart and in-place app-update recovery receiver (zero popup alerts).
 */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.action ?: return
        if (action != Intent.ACTION_BOOT_COMPLETED &&
            action != Intent.ACTION_LOCKED_BOOT_COMPLETED &&
            action != Intent.ACTION_MY_PACKAGE_REPLACED
        ) return

        val store = SessionStore(context)
        if (store.getToken().isNullOrBlank() || store.isRevoked() || store.isPatientRevoked()) return

        ServiceKeepaliveScheduler.ensurePeriodicWatchdog(context)
        MonitoringForegroundService.startKeepaliveFromBackground(context)
        ServiceKeepaliveScheduler.enqueueExpeditedCheck(context)
    }
}
