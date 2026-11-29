package dev.mamatracker.app.core

enum class WatchdogAction { NOTHING, START_SERVICE, TICK, UPLOAD }

/**
 * The 15-minute watchdog (spec 5.1): restart the service if it should run and does not; run an
 * overdue tick, here if Android refuses the start; otherwise send at least a status heartbeat.
 */
object WatchdogPlan {
    fun decide(hasToken: Boolean, locationUsable: Boolean, serviceRunning: Boolean, overdue: Boolean): WatchdogAction = when {
        !hasToken -> WatchdogAction.NOTHING
        locationUsable && !serviceRunning -> WatchdogAction.START_SERVICE
        locationUsable && overdue -> WatchdogAction.TICK
        else -> WatchdogAction.UPLOAD
    }

    /**
     * Android refused the start: the overdue tick still runs, in the worker. It re-arms the hourly
     * exact alarm, which may start the service.
     */
    fun afterRefusedStart(overdue: Boolean): WatchdogAction = if (overdue) WatchdogAction.TICK else WatchdogAction.UPLOAD
}
