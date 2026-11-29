package dev.mamatracker.app

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import dev.mamatracker.app.core.Config
import dev.mamatracker.app.platform.Alarms

/** `BOOT_COMPLETED` (after the first unlock when a screen lock is set) and app updates (spec 5.1). */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (App.graph(context).tokens.get() != null && !LocationService.send(context, LocationService.ACTION_START)) {
            // Refused (no "always" location, for example). No alarm survives a reboot, so start the hourly
            // chain here: each alarm re-arms the next and tries the start again.
            Alarms.arm(context, Config.NORMAL_INTERVAL_MS)
        }
    }
}
