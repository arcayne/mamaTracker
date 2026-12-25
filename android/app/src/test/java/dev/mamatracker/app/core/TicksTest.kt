package dev.mamatracker.app.core

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TicksTest {
    private val clocks = FakeClocks()
    private val queue = MemoryQueueStore()
    private val mode = ModeController(clocks)
    private var ids = 0
    private val factory = FixFactory(clocks) { "id${++ids}" }

    private val loc = FakeLocation()
    private val env = FakeTickEnv()
    private var uploads = 0
    private var uploadThrows = false
    private val runner = TickRunner(loc, env, factory, TickSchedule(), queue, mode) {
        if (uploadThrows) throw IllegalStateException("upload")
        uploads++
    }

    private fun sample(ageMs: Long, nanos: Long = clocks.elapsedNanos() - ageMs * 1_000_000L) =
        LocationSample(41.39, 2.17, 15.0, "fused", nanos)

    @Test
    fun aFreshCurrentLocationIsQueuedAndUploaded() = runTest {
        loc.current = sample(ageMs = 3_000)
        assertTrue(runner.tick())
        val fix = queue.fixes.values.single()
        assertTrue(fix.fresh)
        assertEquals(clocks.wallMs(), fix.recordedAtWallMs)
        assertEquals(clocks.wallMs() - 3_000, fix.locationTimeWallMs)
        assertEquals(77, fix.batteryPct)
        assertEquals("normal", fix.mode)
        assertEquals(1, uploads)
        assertEquals(listOf(Config.NORMAL_INTERVAL_MS), env.armed)
        assertEquals(1, env.stamps)
    }

    @Test
    fun withoutACurrentLocationTheLastKnownIsUsedWithItsMonotonicAge() = runTest {
        loc.last = sample(ageMs = 10 * Config.MINUTE_MS)
        clocks.wall += 7 * Config.HOUR_MS // a wrong wall clock does not change the age
        runner.tick()
        val fix = queue.fixes.values.single()
        assertFalse(fix.fresh)
        assertEquals(clocks.wallMs() - 10 * Config.MINUTE_MS, fix.locationTimeWallMs)
    }

    @Test
    fun aFailingCurrentRequestFallsBackToLastKnown() = runTest {
        loc.currentThrows = true
        loc.last = sample(ageMs = 1_000)
        runner.tick()
        assertEquals(1, queue.fixes.size)
    }

    @Test
    fun theSameStalePointIsNotQueuedTwice() = runTest {
        loc.last = sample(ageMs = 10 * Config.MINUTE_MS)
        runner.tick()
        clocks.advance(Config.HOUR_MS)
        runner.tick()
        assertEquals(1, queue.fixes.size)
        assertEquals(2, uploads)
    }

    @Test
    fun aTickWithNoLocationStillUploads() = runTest {
        runner.tick()
        assertTrue(queue.fixes.isEmpty())
        assertEquals(1, uploads)
        assertEquals(1, env.armed.size)
    }

    @Test
    fun aSampleFromTheFutureIsNotQueued() = runTest {
        loc.last = sample(ageMs = 0, nanos = clocks.elapsedNanos() + 60_000L * 1_000_000L)
        runner.tick()
        assertTrue(queue.fixes.isEmpty())
        assertEquals(1, uploads)
        assertEquals(1, env.armed.size)
    }

    @Test
    fun aFailedTickStillArmsAndFreesTheRunner() = runTest {
        uploadThrows = true
        assertTrue(runCatching { runner.tick() }.isFailure)
        assertEquals(1, env.armed.size)
        uploadThrows = false
        assertTrue(runner.tick())
        assertEquals(2, env.armed.size)
    }

    @Test
    fun oneTickAtATime() = runTest {
        loc.gate = CompletableDeferred()
        val first = async { runner.tick() }
        runCurrent()
        assertFalse(runner.tick())
        loc.gate!!.complete(Unit)
        assertTrue(first.await())
        assertEquals(1, uploads)
    }

    @Test
    fun oneRetryFifteenMinutesAfterATickWithNoFreshFix() = runTest {
        runner.tick() // no fix
        loc.last = null
        runner.tick() // the retry, no fix again
        runner.tick() // a new normal tick with no fix
        loc.current = sample(ageMs = 0)
        runner.tick()
        assertEquals(
            listOf(Config.RETRY_INTERVAL_MS, Config.NORMAL_INTERVAL_MS, Config.RETRY_INTERVAL_MS, Config.NORMAL_INTERVAL_MS),
            env.armed,
        )
    }

    @Test
    fun noRetryWhenLocationCannotWork() = runTest {
        env.usable = false
        runner.tick()
        assertEquals(listOf(Config.NORMAL_INTERVAL_MS), env.armed)
    }

    @Test
    fun aFixTheQueueCannotTakeStillUploadsAndRetries() = runTest {
        val broken = TickRunner(loc, env, factory, TickSchedule(), BrokenDisk(queue), mode) { uploads++ }
        loc.current = sample(ageMs = 0)
        assertTrue(broken.tick())
        assertEquals(1, uploads)
        assertTrue(queue.fixes.isEmpty())
        assertEquals(listOf(Config.RETRY_INTERVAL_MS), env.armed) // no fix was queued: try again in 15 minutes
    }

    @Test
    fun aFixIsMarkedLiveOnlyWhileTheServiceRuns() = runTest {
        mode.onServerMode("live", 1740)
        env.running = false // a tick from the watchdog, with no service to run the live loop
        loc.current = sample(ageMs = 0)
        runner.tick()
        env.running = true
        loc.current = sample(ageMs = 0, nanos = clocks.elapsedNanos() + 1)
        runner.tick()
        assertEquals(listOf("normal", "live"), queue.fixes.values.map { it.mode })
    }

    @Test
    fun overdueRule() {
        assertTrue(isOverdue(null, 1_000, 3, BatteryBand.NORMAL))
        val stamp = TickStamp(elapsedMs = 1_000, bootCount = 3)
        assertTrue(isOverdue(stamp, 2_000, 4, BatteryBand.NORMAL)) // the phone restarted
        assertFalse(isOverdue(stamp, 1_000 + Config.OVERDUE_TICK_MS, 3, BatteryBand.NORMAL))
        assertTrue(isOverdue(stamp, 1_001 + Config.OVERDUE_TICK_MS, 3, BatteryBand.NORMAL))
    }

    @Test
    fun noLocationMeansNoFix() {
        assertNull(factory.make(null, 50, true, Mode.LIVE))
    }

    // A low battery (low-battery design 5.2, 5.3).

    private val schedule = TickSchedule()

    /** The next delay, in minutes. */
    private fun next(band: BatteryBand, fresh: Boolean = true, usable: Boolean = true): Long =
        schedule.nextDelayMs(gotFreshFix = fresh, locationUsable = usable, band = band) / Config.MINUTE_MS

    @Test
    fun aLowBatteryMeansATickEveryFifteenMinutesWhateverTheFix() {
        assertEquals(15L, next(BatteryBand.LOW))
        assertEquals(15L, next(BatteryBand.LOW, fresh = false))
        assertEquals(15L, next(BatteryBand.LOW, fresh = false))
        assertEquals(15L, next(BatteryBand.LOW, fresh = false, usable = false))
    }

    @Test
    fun theFirstVeryLowTickIsFollowedByOneReCheck() {
        assertEquals(5L, next(BatteryBand.VERY_LOW))
        assertEquals(15L, next(BatteryBand.VERY_LOW))
        assertEquals(15L, next(BatteryBand.VERY_LOW, fresh = false))
    }

    @Test
    fun theReCheckDoesNotDependOnTheFix() {
        assertEquals(5L, next(BatteryBand.VERY_LOW, fresh = false, usable = false))
        assertEquals(15L, next(BatteryBand.VERY_LOW, fresh = false, usable = false))
    }

    @Test
    fun aLevelThatMovesBetweenLowAndVeryLowCausesOneReCheck() {
        assertEquals(15L, next(BatteryBand.LOW))
        assertEquals(5L, next(BatteryBand.VERY_LOW))
        assertEquals(15L, next(BatteryBand.LOW))
        assertEquals(15L, next(BatteryBand.VERY_LOW))
    }

    @Test
    fun aNormalTickMakesRoomForAnotherReCheck() {
        assertEquals(5L, next(BatteryBand.VERY_LOW))
        assertEquals(60L, next(BatteryBand.NORMAL, fresh = false)) // the very low tick counts as the retry
        assertEquals(5L, next(BatteryBand.VERY_LOW))
    }

    @Test
    fun theFirstNormalTickAfterALowOneArmsAnHourAndTheRetryIsBackAfterIt() {
        assertEquals(15L, next(BatteryBand.LOW))
        assertEquals(60L, next(BatteryBand.NORMAL, fresh = false)) // it came as soon as a retry would have
        assertEquals(15L, next(BatteryBand.NORMAL, fresh = false))
        assertEquals(60L, next(BatteryBand.NORMAL, fresh = false))
    }

    @Test
    fun armingOutsideATickUsesUpNeitherTheRetryNorTheReCheck() {
        assertEquals(15L, next(BatteryBand.NORMAL, fresh = false)) // the one retry
        assertEquals(60 * Config.MINUTE_MS, freshCadenceMs { BatteryBand.NORMAL })
        assertEquals(60L, next(BatteryBand.NORMAL, fresh = false)) // still the tick after the retry

        assertEquals(15 * Config.MINUTE_MS, freshCadenceMs { BatteryBand.VERY_LOW })
        assertEquals(5L, next(BatteryBand.VERY_LOW)) // the re-check was still to come
        assertEquals(60 * Config.MINUTE_MS, freshCadenceMs { BatteryBand.NORMAL })
        assertEquals(15L, next(BatteryBand.VERY_LOW)) // and it does not come again
    }

    @Test
    fun aLowBatteryMakesATickOverdueAfterTwentyMinutes() {
        val stamp = TickStamp(elapsedMs = 1_000, bootCount = 3)
        val at20 = 1_000 + 20 * Config.MINUTE_MS
        val at75 = 1_000 + 75 * Config.MINUTE_MS
        for (band in listOf(BatteryBand.LOW, BatteryBand.VERY_LOW)) {
            assertFalse("$band", isOverdue(stamp, at20, 3, band))
            assertTrue("$band", isOverdue(stamp, at20 + 1, 3, band))
            assertTrue("$band", isOverdue(stamp, at75, 3, band))
            assertTrue("$band", isOverdue(null, 1_000, 3, band))
            assertTrue("$band", isOverdue(stamp, 2_000, 4, band)) // the phone restarted
        }
        assertFalse(isOverdue(stamp, at20 + 1, 3, BatteryBand.NORMAL))
        assertFalse(isOverdue(stamp, at75, 3, BatteryBand.NORMAL))
        assertTrue(isOverdue(stamp, at75 + 1, 3, BatteryBand.NORMAL))
    }

    @Test
    fun theWatchdogGoesByTheBatteryAsItIsNowAndAReadingThatFailsCountsAsNormal() {
        val stamp = TickStamp(elapsedMs = 1_000, bootCount = 3)
        val now = 1_000 + 30 * Config.MINUTE_MS
        assertTrue(isOverdueNow(stamp, now, 3) { BatteryBand.LOW })
        assertFalse(isOverdueNow(stamp, now, 3) { BatteryBand.NORMAL })
        assertFalse(isOverdueNow(stamp, now, 3) { throw IllegalStateException("no battery service") })
    }

    @Test
    fun aTickArmsByTheReadingItsFixCarries() = runTest {
        val readings = ArrayDeque(listOf(15, 80)) // a gauge that jumps between two readings
        env.level = { readings.removeFirst() }
        loc.current = sample(ageMs = 0)
        assertTrue(runner.tick())
        assertEquals(15, queue.fixes.values.single().batteryPct)
        assertEquals(listOf(Config.LOW_INTERVAL_MS), env.armed)
    }

    @Test
    fun aVeryLowBatteryBringsOneReCheckThenATickEveryFifteenMinutesUntilTheLevelIsBack() = runTest {
        env.level = { 10 }
        repeat(3) { runner.tick() }
        env.onCharge = true // a charger that only makes contact reads the same: the hour must not come back on its word
        runner.tick()
        env.level = { 21 }
        runner.tick()
        assertEquals(
            listOf(
                Config.RECHECK_DELAY_MS, Config.LOW_INTERVAL_MS, Config.LOW_INTERVAL_MS, Config.LOW_INTERVAL_MS,
                Config.NORMAL_INTERVAL_MS,
            ),
            env.armed,
        )
        assertEquals(5, uploads) // the re-check is an ordinary tick
    }

    @Test
    fun theLowPaceGoesByTheLevelWhateverThePhoneSaysAboutCharging() = runTest {
        env.level = { 15 }
        env.usable = false // no retry, so the 15 minutes can only come from the battery
        loc.current = sample(ageMs = 0)
        for (onCharge in listOf(true, null)) {
            env.onCharge = onCharge
            assertTrue(runner.tick())
        }
        assertEquals(listOf(Config.LOW_INTERVAL_MS, Config.LOW_INTERVAL_MS), env.armed)
        assertEquals(true, queue.fixes.values.first().charging) // the fix still says what the phone says
    }

    @Test
    fun aFailedUploadDoesNotCostTheLowCadence() = runTest {
        env.level = { 15 }
        env.usable = false // no retry, so the 15 minutes can only come from the battery
        uploadThrows = true
        assertTrue(runCatching { runner.tick() }.isFailure)
        assertEquals(listOf(Config.LOW_INTERVAL_MS), env.armed)
    }

    @Test
    fun aBatteryThatCannotBeReadCountsAsNormalAndTheAlarmIsStillArmed() = runTest {
        env.level = { throw IllegalStateException("no battery service") }
        env.usable = false // no retry, so the 60 minutes can only come from the band
        assertTrue(runCatching { runner.tick() }.isFailure)
        assertEquals(listOf(Config.NORMAL_INTERVAL_MS), env.armed)
        env.level = { 77 }
        assertTrue(runner.tick()) // and the runner is free again
    }

    @Test
    fun aTickCutShortBeforeItsReadingStillArmsByTheBattery() = runTest {
        env.level = { 15 }
        env.usable = false
        loc.gate = CompletableDeferred()
        val cut = launch { runner.tick() } // the service is destroyed while the tick waits for a location
        runCurrent()
        cut.cancel()
        runCurrent()
        assertEquals(listOf(Config.LOW_INTERVAL_MS), env.armed)
    }
}
