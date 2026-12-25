package dev.mamatracker.app

import android.content.Context
import android.os.SystemClock
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import dev.mamatracker.app.core.Config
import dev.mamatracker.app.core.WatchdogAction
import dev.mamatracker.app.core.WatchdogPlan
import dev.mamatracker.app.core.isOverdueNow
import dev.mamatracker.app.platform.bootCount
import java.util.concurrent.TimeUnit

/** Every 15 minutes (spec 5.1, `Watchdog`). The decision is [WatchdogPlan], tested on the JVM. */
class WatchdogWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val g = App.graph(applicationContext)
        // Read at every run: a battery that has become low makes a tick overdue sooner (low-battery design 5.2).
        val overdue = isOverdueNow(g.prefs.tickStamp, SystemClock.elapsedRealtime(), bootCount(applicationContext)) {
            g.status.batteryBand()
        }
        var action = WatchdogPlan.decide(
            hasToken = g.status.hasToken(),
            locationUsable = g.status.locationUsable(),
            serviceRunning = LocationService.running,
            overdue = overdue,
        )
        // A start from a worker is allowed only while battery optimisation is off (row 4).
        if (action == WatchdogAction.START_SERVICE && !LocationService.send(applicationContext, LocationService.ACTION_START)) {
            action = WatchdogPlan.afterRefusedStart(overdue)
        }
        // Whatever the service does not do is done here, so status always reaches the server.
        when (action) {
            WatchdogAction.NOTHING, WatchdogAction.START_SERVICE -> Unit
            WatchdogAction.TICK -> g.ticks.tick() // re-arms the hourly alarm, which may start the service
            WatchdogAction.UPLOAD -> g.uploader.run()
        }
        return Result.success()
    }

    companion object {
        fun schedule(context: Context) {
            WorkManager.getInstance(context).enqueueUniquePeriodicWork(
                "watchdog",
                ExistingPeriodicWorkPolicy.KEEP,
                PeriodicWorkRequestBuilder<WatchdogWorker>(Config.WATCHDOG_INTERVAL_MIN, TimeUnit.MINUTES).build(),
            )
        }
    }
}
