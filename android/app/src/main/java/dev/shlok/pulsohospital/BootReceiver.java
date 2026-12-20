package dev.shlok.pulsohospital;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Restarts monitoring after reboot, data-sync only (camera type FGS cannot start from boot). */
public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (!Intent.ACTION_BOOT_COMPLETED.equals(intent.getAction())) return;
        if (!Prefs.autoStart(context)) return;
        if (!Prefs.hasToken(context)) return;
        Intent s = new Intent(context, MonitorService.class);
        s.putExtra(MonitorService.EXTRA_ALLOW_CAMERA, false);
        context.startForegroundService(s);
    }
}
