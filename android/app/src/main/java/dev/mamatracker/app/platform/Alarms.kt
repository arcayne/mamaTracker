package dev.mamatracker.app.platform

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.SystemClock
import dev.mamatracker.app.App
import dev.mamatracker.app.LocationService
import dev.mamatracker.app.core.freshCadenceMs

/**
 * The hourly exact alarm (spec 5.2), as the spike ran it. Used only for intervals of 15 minutes
 * or more: on her phone OxygenOS moves exact alarms onto a 5-minute grid (docs/device-notes.md).
 *
 * The one exception is the 5-minute re-check of a very low battery (low-battery design 5.3). It is
 * safe on that grid because nothing depends on when it comes: it only brings the server a second
 * reading sooner, and if it comes too early to count as one, the next 15-minute tick does instead.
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
        // The tick re-arms over this one at its end (5, 15 or 60 minutes). The app's objects are
        // reached inside the reading, so that nothing about them can keep the alarm from being armed.
        Alarms.arm(context, freshCadenceMs { App.graph(context).status.batteryBand() })
        LocationService.send(context, LocationService.ACTION_TICK)
    }
}
