package dev.mamatracker.app.core

import org.junit.Assert.assertEquals
import org.junit.Test

class WatchdogPlanTest {
    @Test
    fun decisions() {
        assertEquals(WatchdogAction.NOTHING, WatchdogPlan.decide(hasToken = false, locationUsable = true, serviceRunning = false, overdue = true))
        assertEquals(WatchdogAction.START_SERVICE, WatchdogPlan.decide(true, true, false, false))
        assertEquals(WatchdogAction.TICK, WatchdogPlan.decide(true, true, true, true))
        assertEquals(WatchdogAction.UPLOAD, WatchdogPlan.decide(true, true, true, false))
        // Without the permission the service cannot run: report status so the server sees the loss.
        assertEquals(WatchdogAction.UPLOAD, WatchdogPlan.decide(true, false, false, true))
    }

    @Test
    fun aRefusedStartStillRunsTheOverdueTickHere() {
        // The tick re-arms the hourly alarm, and the alarm may start the service.
        assertEquals(WatchdogAction.TICK, WatchdogPlan.afterRefusedStart(overdue = true))
        assertEquals(WatchdogAction.UPLOAD, WatchdogPlan.afterRefusedStart(overdue = false))
    }
}
