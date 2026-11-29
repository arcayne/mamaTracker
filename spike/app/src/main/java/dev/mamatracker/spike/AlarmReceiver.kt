package dev.mamatracker.spike

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.SystemClock

/** Arms the exact alarm. When it fires: logs how late it was, re-arms it, hands a tick to the service. */
class AlarmReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val dueEr = intent.getLongExtra(EXTRA_DUE_ER, -1L)
        val lateMs = if (dueEr >= 0) SystemClock.elapsedRealtime() - dueEr else -1L
        SpikeLog.event(context, "ALARM", "fired late_ms=$lateMs")
        arm(context)
        SpikeService.start(context, SpikeService.ACTION_TICK, "alarm")
    }

    companion object {
        private const val EXTRA_DUE_ER = "due_er"
        private const val PREFS = "spike"
        private const val KEY_INTERVAL_MIN = "interval_min"
        private const val KEY_DUE_ER = "due_er"

        fun intervalMin(context: Context): Int =
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getInt(KEY_INTERVAL_MIN, 60)

        fun setIntervalMin(context: Context, minutes: Int) {
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putInt(KEY_INTERVAL_MIN, minutes).apply()
        }

        /**
         * Arms the alarm [intervalMin] minutes from now. With [keepPending] (a restart of the service by the
         * system after its process was killed) it keeps the time of the alarm that is still pending instead,
         * so a restart does not push the hourly chain back and hide a late or missing alarm.
         */
        fun arm(context: Context, keepPending: Boolean = false) {
            val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            val minutes = intervalMin(context)
            val now = SystemClock.elapsedRealtime()
            val stored = prefs.getLong(KEY_DUE_ER, -1L)
            val kept = keepPending && stored > now
            val dueEr = if (kept) stored else now + minutes * 60_000L
            prefs.edit().putLong(KEY_DUE_ER, dueEr).apply()
            val pending = PendingIntent.getBroadcast(
                context, 0,
                Intent(context, AlarmReceiver::class.java).putExtra(EXTRA_DUE_ER, dueEr),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            try {
                context.getSystemService(AlarmManager::class.java)
                    .setExactAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, dueEr, pending)
                SpikeLog.event(context, "ALARM", "armed interval_min=$minutes due_er=$dueEr" + if (kept) " kept=true" else "")
            } catch (e: SecurityException) {
                SpikeLog.event(context, "ALARM", "arm_failed ${e.javaClass.simpleName}: ${e.message}")
            }
        }
    }
}
