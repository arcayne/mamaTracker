package dev.mamatracker.app.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ModeControllerTest {
    private val clocks = FakeClocks()
    private val mode = ModeController(clocks)

    @Test
    fun startsInNormal() {
        assertEquals(Mode.NORMAL, mode.effective())
    }

    @Test
    fun serverLiveLastsForItsRemainingTimeOnTheMonotonicClock() {
        mode.onServerMode("live", 1740)
        assertEquals(Mode.LIVE, mode.effective())
        clocks.wall += 10 * Config.HOUR_MS // a wall clock jump changes nothing
        assertEquals(Mode.LIVE, mode.effective())
        clocks.elapsedNs += 1739_000L * 1_000_000L
        assertEquals(Mode.LIVE, mode.effective())
        clocks.elapsedNs += 1_000L * 1_000_000L
        assertEquals(Mode.NORMAL, mode.effective())
    }

    @Test
    fun serverNormalOrZeroRemainingMeansNormal() {
        mode.onServerMode("live", 1740)
        mode.onServerMode("normal", 0)
        assertEquals(Mode.NORMAL, mode.effective())
        mode.onServerMode("live", 0)
        assertEquals(Mode.NORMAL, mode.effective())
    }

    @Test
    fun sosHoldIsLiveWithNoDeadlineAndIgnoresTheServer() {
        mode.onSosPressed(clocks.wallMs())
        assertTrue(mode.holdActive())
        mode.onServerMode("normal", 0)
        mode.onServerMode("live", 3 * 3600) // a deadline that would outlast the hold
        clocks.advance(Config.HOUR_MS) // local expiry never ends a hold
        assertEquals(Mode.LIVE, mode.effective())
        clocks.advance(Config.HOUR_MS)
        assertFalse(mode.holdActive())
        assertEquals(Mode.NORMAL, mode.effective()) // after an unconfirmed hold the mode is NORMAL
        assertEquals(null, mode.liveRemainingMs())
    }

    @Test
    fun aWallClockCorrectionDuringAHoldChangesNothing() {
        mode.onSosPressed(clocks.wallMs())
        clocks.wall += 3 * Config.HOUR_MS
        assertTrue(mode.holdActive())
        clocks.wall -= 6 * Config.HOUR_MS
        assertTrue(mode.holdActive())
        clocks.elapsedNs += 2 * Config.HOUR_MS * 1_000_000L
        assertFalse(mode.holdActive())
    }

    @Test
    fun holdEndsTwoHoursAfterTheLatestPressAndThenIsNormal() {
        mode.onServerMode("live", 3 * 3600) // a deadline from before the press does not come back
        mode.onSosPressed(clocks.wallMs())
        clocks.advance(Config.HOUR_MS)
        mode.onSosPressed(clocks.wallMs())
        clocks.advance(2 * Config.HOUR_MS - 1)
        assertEquals(Mode.LIVE, mode.effective())
        clocks.advance(1)
        assertFalse(mode.holdActive())
        assertEquals(Mode.NORMAL, mode.effective())
        assertTrue(mode.hasUnconfirmed()) // the event is still queued
    }

    @Test
    fun confirmationReleasesTheHoldAndTheServerModeAppliesAgain() {
        mode.onSosPressed(clocks.wallMs())
        mode.setUnconfirmed(null)
        mode.onServerMode("live", 1740)
        assertEquals(Mode.LIVE, mode.effective())
        mode.onServerMode("normal", 0) // an admin pressed Stop
        assertEquals(Mode.NORMAL, mode.effective())
    }

    @Test
    fun afterARestartTheHoldCountsFromTheStoredPressTime() {
        val restarted = ModeController(clocks)
        restarted.setUnconfirmed(clocks.wallMs() - 90 * Config.MINUTE_MS)
        assertEquals(Mode.LIVE, restarted.effective())
        clocks.advance(30 * Config.MINUTE_MS)
        assertEquals(Mode.NORMAL, restarted.effective())

        val late = ModeController(clocks)
        late.setUnconfirmed(clocks.wallMs() - 3 * Config.HOUR_MS)
        assertEquals(Mode.NORMAL, late.effective())
    }

    @Test
    fun listenersHearEveryChange() {
        var calls = 0
        mode.addListener { calls++ }
        mode.onServerMode("live", 60)
        mode.onSosPressed(clocks.wallMs())
        mode.setUnconfirmed(null)
        assertEquals(3, calls)
    }

    @Test
    fun liveRemainingIsNullOutsideServerLive() {
        assertEquals(null, mode.liveRemainingMs())
        mode.onServerMode("live", 60)
        assertEquals(60_000L, mode.liveRemainingMs())
    }
}
