package dev.mamatracker.spike

import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.BatteryManager
import android.os.Build
import android.os.PowerManager
import android.os.SystemClock
import android.util.Log
import java.io.File
import java.time.OffsetDateTime
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit

/** Append-only evidence log. One line per event, fields separated by " | ". */
object SpikeLog {
    private val lock = Any()

    fun file(context: Context): File = File(context.filesDir, "spike-log.txt")

    fun event(context: Context, tag: String, message: String) {
        val app = context.applicationContext
        val wall = OffsetDateTime.now().truncatedTo(ChronoUnit.MILLIS).format(DateTimeFormatter.ISO_OFFSET_DATE_TIME)
        val line = "$wall | er=${SystemClock.elapsedRealtime()} | $tag | $message | ${deviceState(app)}"
        synchronized(lock) { file(app).appendText(line + "\n") }
        // The push token stays out of logcat: logcat and bug reports are easy to print or share by accident.
        if (tag != "FCM_TOKEN") Log.i("MTSpike", line)
    }

    /** The newest lines, newest first, for the screen. The file itself stays in time order. */
    fun newestFirst(context: Context, maxLines: Int): String = synchronized(lock) {
        val f = file(context)
        if (!f.exists()) "" else f.readLines().takeLast(maxLines).reversed().joinToString("\n")
    }

    private fun deviceState(app: Context): String {
        val pm = app.getSystemService(PowerManager::class.java)
        val light = if (Build.VERSION.SDK_INT >= 33) pm.isDeviceLightIdleMode.toString() else "n/a"
        val battery = app.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        val level = battery?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
        val scale = battery?.getIntExtra(BatteryManager.EXTRA_SCALE, 100) ?: 100
        val percent = if (level >= 0 && scale > 0) level * 100 / scale else -1
        val plugged = (battery?.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) ?: 0) != 0
        val screen = if (pm.isInteractive) "on" else "off"
        return "idle=${pm.isDeviceIdleMode} light=$light save=${pm.isPowerSaveMode} scr=$screen batt=$percent chg=$plugged"
    }
}
