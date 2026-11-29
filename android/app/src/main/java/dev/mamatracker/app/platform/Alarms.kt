package dev.mamatracker.app.platform

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.SystemClock
import dev.mamatracker.app.LocationService
import dev.mamatracker.app.core.Config

/**
 * The hourly exact alarm (spec 5.2), as the spike ran it. Used only for intervals of 15 minutes
 * or more: on her phone OxygenOS moves exact alarms onto a 5-minute grid (docs/device-notes.md).
 */
object Alarms {
    fun arm(context: Context, delayMs: Long) {
        val due = SystemClock.elapsedRealtime() + delayMs
        try {
            context.getSystemService(AlarmManager::class.java)
                .setExactAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, due, pending(context))
        } catch (e: SecurityException) {
            // Exact alarms not allowed: the watchdog runs an overdue tick instead.
        }
    }

    private fun pending(context: Context): PendingIntent = PendingIntent.getBroadcast(
        context, 0, Intent(context, AlarmReceiver::class.java),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
}

class AlarmReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        // Re-arm first, as the spike did: if the start below is refused, the chain still goes on.
        // The tick re-arms over this one at its end (15 or 60 minutes).
        Alarms.arm(context, Config.NORMAL_INTERVAL_MS)
        LocationService.send(context, LocationService.ACTION_TICK)
    }
}
