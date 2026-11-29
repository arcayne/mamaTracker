package dev.mamatracker.app.core

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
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

    private inner class Loc : LocationSource {
        var current: LocationSample? = null
        var last: LocationSample? = null
        var currentThrows = false
        var gate: CompletableDeferred<Unit>? = null
        override suspend fun current(timeoutMs: Long): LocationSample? {
            gate?.await()
            if (currentThrows) throw IllegalStateException("no provider")
            return current
        }
        override suspend fun lastKnown() = last
    }

    private inner class Env : TickEnv {
        val armed = mutableListOf<Long>()
        var stamps = 0
        var usable = true
        var running = true
        override fun batteryPct() = 77
        override fun charging() = false
        override fun locationUsable() = usable
        override fun armAlarm(delayMs: Long) { armed += delayMs }
        override fun stampTick() { stamps++ }
        override fun serviceRunning() = running
    }

    private val loc = Loc()
    private val env = Env()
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
        assertTrue(isOverdue(null, 1_000, 3))
        val stamp = TickStamp(elapsedMs = 1_000, bootCount = 3)
        assertTrue(isOverdue(stamp, 2_000, 4)) // the phone restarted
        assertFalse(isOverdue(stamp, 1_000 + Config.OVERDUE_TICK_MS, 3))
        assertTrue(isOverdue(stamp, 1_001 + Config.OVERDUE_TICK_MS, 3))
    }

    @Test
    fun noLocationMeansNoFix() {
        assertNull(factory.make(null, 50, true, Mode.LIVE))
    }
}
