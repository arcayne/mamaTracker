package dev.mamatracker.app.platform

import android.content.Context
import android.os.SystemClock
import android.provider.Settings
import dev.mamatracker.app.core.Clocks

object AndroidClocks : Clocks {
    override fun wallMs() = System.currentTimeMillis()
    override fun elapsedNanos() = SystemClock.elapsedRealtimeNanos()
}

fun bootCount(context: Context): Int = Settings.Global.getInt(context.contentResolver, Settings.Global.BOOT_COUNT, 0)
