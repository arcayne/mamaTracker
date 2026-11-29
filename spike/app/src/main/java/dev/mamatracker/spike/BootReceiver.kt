package dev.mamatracker.spike

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** On BOOT_COMPLETED (and after an app update): logs it and starts the service. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        SpikeLog.event(context, "BOOT", "received action=${intent.action}")
        SpikeService.start(context, SpikeService.ACTION_START, "boot")
    }
}
