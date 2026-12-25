package dev.mamatracker.app.core

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The switch-off announcement (low-battery design 5.4): the marker, the flag on every status, the last request. */
class SwitchOffTest {
    private val clocks = FakeClocks()
    private val queue = MemoryQueueStore()
    private val transport = FakeTransport()
    private val counters = FakeCounters()
    private val mode = ModeController(clocks)
    private val curation = FakeCuration()
    private val scope = TestScope()
    private val marker = SwitchOffMarker(clocks)
    // The cycles and the announcement run in the test's background scope, as they run in the app's scope on the phone.
    private val uploader =
        Uploader(queue, transport, FakeEnv(), counters, mode, clocks, scope.backgroundScope, curation, marker)
    private val location = FakeLocation()
    private val phone = FakeTickEnv()
    private var ids = 0
    private val factory = FixFactory(clocks) { "id${++ids}" }
    private val now get() = clocks.wallMs()

    private fun announcement(store: QueueStore = queue, scope: CoroutineScope = this.scope.backgroundScope) =
        SwitchOffAnnouncement(marker, location, phone, factory, store, mode, uploader, transport, scope)

    /** Announces, and comes back when the receiver lets the phone go on switching off. */
    private suspend fun announce(from: SwitchOffAnnouncement = announcement()) {
        val released = CompletableDeferred<Unit>()
        from.start { released.complete(Unit) }
        released.await()
    }

    private fun sample(ageMs: Long) = LocationSample(1.0, 2.0, 20.0, "fused", clocks.elapsedNanos() - ageMs * 1_000_000L)
    private fun status(body: String) = parse(body)["status"]!!.jsonObject
    private fun flag(body: String): String? = status(body)["shutting_down"]?.jsonPrimitive?.content

    // The marker and the flag.

    @Test
    fun theMarkerLastsTwoMinutesOnTheMonotonicClock() {
        assertNull(marker.flag())
        marker.set()
        assertEquals(true, marker.flag())
        clocks.wall += 10 * Config.HOUR_MS // a wall clock jump changes nothing
        assertEquals(true, marker.flag())
        clocks.elapsedNs += (2 * Config.MINUTE_MS - 1) * 1_000_000L
        assertEquals(true, marker.flag())
        clocks.elapsedNs += 1_000_000L
        assertNull(marker.flag())
        marker.set() // announced again
        assertEquals(true, marker.flag())
    }

    @Test
    fun thePriorityRequestAndTheBacklogCarryTheFlagWhileTheMarkerIsSet() = scope.runTest {
        marker.set()
        queue.addEvent(QueuedEvent("e1", now))
        repeat(250) { queue.addFix(testFix("f%03d".format(it), now - 1000 + it)) }
        assertEquals(CycleResult.DONE, uploader.run())
        assertEquals(listOf("true", "true", "true"), transport.requests.map(::flag))
    }

    @Test
    fun aCycleThatIsRunningWhenTheMarkerIsSetCarriesTheFlagFromItsNextRequestOn() = scope.runTest {
        repeat(250) { queue.addFix(testFix("f%03d".format(it), now - 1000 + it)) }
        transport.beforeReply = { if (transport.requests.size == 1) marker.set() } // the first is already on its way
        assertEquals(CycleResult.DONE, uploader.run())
        assertEquals(listOf(null, "true"), transport.requests.map(::flag))
    }

    @Test
    fun aHeartbeatCarriesItAndSoDoesTheSameOneSentAgainWithoutItsCurationBlock() = scope.runTest {
        marker.set()
        transport.reply(400)
        assertEquals(CycleResult.DONE, uploader.run())
        assertEquals(listOf("true", "true"), transport.requests.map(::flag))
        assertEquals(listOf(true, false), transport.requests.map { parse(it).containsKey("curation") })
    }

    @Test
    fun noRequestMentionsItBeforeTheMarkerIsSetOrOnceItHasExpired() = scope.runTest {
        uploader.run()
        marker.set()
        uploader.run()
        clocks.advance(2 * Config.MINUTE_MS)
        uploader.run()
        assertEquals(listOf(false, true, false), transport.requests.map { it.contains("shutting_down") })
    }

    @Test
    fun theFallbackForAnSosIsWhatItWasWithNoStatusToFlag() = scope.runTest {
        marker.set()
        queue.addEvent(QueuedEvent("e1", now))
        transport.reply(400)
        uploader.run()
        assertEquals("""{"sent_at":"${IsoTime.format(now)}","events":[{"id":"e1","kind":"sos"}]}""", transport.requests[1])
    }

    // The announcement: what it sends.

    @Test
    fun itSendsTheFlaggedStatusEveryQueuedEventAndTheLastKnownLocation() = scope.runTest {
        queue.addFix(testFix("backlog", now - Config.HOUR_MS))
        queue.addEvent(QueuedEvent("e1", now - 2, accepted = true)) // stored by the server, not yet confirmed
        queue.addEvent(QueuedEvent("e2", now - 1))
        mode.onServerMode("live", 1740)
        phone.level = { 3 }
        location.last = sample(ageMs = 10 * Config.MINUTE_MS)
        announce()

        val body = transport.requests.single()
        assertEquals("true", flag(body))
        assertEquals(listOf("e1", "e2"), idsIn(body, "events"))
        val fix = parse(body)["fixes"]!!.jsonArray.single().jsonObject // the backlog stays behind
        assertEquals("id1", fix["id"]!!.jsonPrimitive.content)
        assertEquals("false", fix["fresh"]!!.jsonPrimitive.content) // with its true age, as from a tick
        assertEquals(IsoTime.format(now - 10 * Config.MINUTE_MS), fix["location_time"]!!.jsonPrimitive.content)
        assertEquals("3", fix["battery_pct"]!!.jsonPrimitive.content)
        assertEquals("live", fix["mode"]!!.jsonPrimitive.content)
        // The shape of the priority request: no push token and no curation block, nor any wait for them.
        assertEquals(setOf("sent_at", "status", "events", "fixes"), parse(body).keys)
        assertEquals(0, curation.asked)
        assertEquals(0, location.currentAsked) // never a new location
    }

    @Test
    fun aFixMadeThisWayIsQueuedAndGoesAgainWithTheFirstCycleAfterTheNextStart() = scope.runTest {
        location.last = sample(ageMs = 0)
        announce() // the server takes the fix, and its answer is not looked at
        assertEquals(listOf("id1"), queue.fixes.keys.toList())
        assertTrue(queue.fixes.getValue("id1").fresh)

        val afterRestart = Uploader(
            queue, transport, FakeEnv(), counters, ModeController(clocks), clocks, scope.backgroundScope,
            switchOff = SwitchOffMarker(clocks),
        )
        afterRestart.run()
        assertEquals(listOf("id1"), idsIn(transport.requests[1], "fixes"))
        assertFalse(transport.requests[1].contains("shutting_down")) // nothing is announced after the next start
        assertTrue(queue.fixes.isEmpty())
    }

    @Test
    fun aSampleThatWasAlreadyQueuedIsNotQueuedAgain() = scope.runTest {
        location.last = sample(ageMs = 10 * Config.MINUTE_MS)
        queue.addFix(factory.make(location.last, 50, false, Mode.NORMAL)!!) // by the last tick, whose upload failed
        announce()
        assertEquals(1, queue.fixes.size)
        assertEquals(listOf("id1"), idsIn(transport.requests.single(), "fixes")) // but its fix still goes
        assertEquals("true", flag(transport.requests.single()))
    }

    @Test
    fun aFixTheServerAlreadyHasGoesAgainAndTheQueueStaysEmpty() = scope.runTest {
        location.last = sample(ageMs = 10 * Config.MINUTE_MS)
        queue.addFix(factory.make(location.last, 50, false, Mode.NORMAL)!!) // by the last tick
        uploader.run()
        assertTrue(queue.fixes.isEmpty()) // its cycle delivered it
        announce()
        assertEquals(listOf("id1"), idsIn(transport.requests[1], "fixes"))
        assertTrue(queue.fixes.isEmpty())
    }

    @Test
    fun whenNoLocationComesInTimeTheNewestFixTheAppHasMadeGoesWithoutTheBacklog() = scope.runTest {
        for (minutesAgo in listOf(30, 15)) { // by the last two ticks
            queue.addFix(factory.make(sample(ageMs = minutesAgo * Config.MINUTE_MS), 50, false, Mode.NORMAL)!!)
        }
        location.lastTakesMs = 60_000
        announce()
        assertEquals(listOf("id2"), idsIn(transport.requests.single(), "fixes"))
        assertEquals(listOf("id1", "id2"), queue.fixes.keys.toList())
    }

    @Test
    fun aLocationNewerThanTheLastTicksGoesInItsPlace() = scope.runTest {
        queue.addFix(factory.make(sample(ageMs = 15 * Config.MINUTE_MS), 50, false, Mode.NORMAL)!!) // by the last tick
        location.last = sample(ageMs = 0)
        announce()
        assertEquals(listOf("id2"), idsIn(transport.requests.single(), "fixes"))
        assertEquals(listOf("id1", "id2"), queue.fixes.keys.toList())
    }

    @Test
    fun withoutALocationOrWithOneThatFailsTheRestStillGoes() = scope.runTest {
        queue.addEvent(QueuedEvent("e1", now))
        announce()
        location.lastThrows = true
        announce()
        assertEquals(2, transport.requests.size)
        for (body in transport.requests) {
            assertEquals("true", flag(body))
            assertEquals(listOf("e1"), idsIn(body, "events"))
            assertEquals(emptyList<String>(), idsIn(body, "fixes"))
        }
        assertTrue(queue.fixes.isEmpty())
    }

    @Test
    fun aQueueThatCannotBeReadDoesNotStopTheFlag() = scope.runTest {
        val unreadable = object : QueueStore by queue {
            override suspend fun events(): List<QueuedEvent> = throw IllegalStateException("database is corrupt")
        }
        location.last = sample(ageMs = 0)
        announce(announcement(unreadable))
        assertEquals("true", flag(transport.requests.single()))
        assertEquals(emptyList<String>(), idsIn(transport.requests.single(), "events"))
        assertEquals(listOf("id1"), idsIn(transport.requests.single(), "fixes"))
    }

    @Test
    fun aFixThatCannotBeMadeDoesNotStopTheFlag() = scope.runTest {
        queue.addEvent(QueuedEvent("e1", now))
        location.last = sample(ageMs = 0)
        phone.level = { throw IllegalStateException("no battery service") } // for the fix only: the status can still be built
        announce()
        assertEquals("true", flag(transport.requests.single()))
        assertEquals(listOf("e1"), idsIn(transport.requests.single(), "events"))
        assertEquals(emptyList<String>(), idsIn(transport.requests.single(), "fixes"))
    }

    @Test
    fun withAFullDiskTheSosHeldInMemoryAndTheFixStillGo() = scope.runTest {
        val store = FallbackQueueStore(BrokenDisk())
        store.addEvent(QueuedEvent("e1", now))
        location.last = sample(ageMs = 0)
        announce(announcement(store))
        assertEquals(listOf("e1"), idsIn(transport.requests.single(), "events"))
        assertEquals(listOf("id1"), idsIn(transport.requests.single(), "fixes"))
        assertEquals(listOf("e1"), store.events().map { it.id })
    }

    // The announcement: what it leaves alone.

    @Test
    fun theAnswerChangesNothingWhateverItIs() = scope.runTest {
        queue.addEvent(QueuedEvent("e1", now))
        queue.addFix(testFix("f1", now - 1000))
        val events = queue.events.toMap()
        val fixes = queue.fixes.toMap()
        val confirmsAll = okBody(accepted = listOf("e1", "f1"), notified = listOf("e1"), mode = "live", remaining = 1740)
        val answers = listOf(
            { transport.reply(200, confirmsAll) },
            { transport.reply(200, okBody(rejected = listOf("e1", "f1"))) },
            { transport.reply(200, "not json") },
            { transport.reply(400) },
            { transport.reply(401) },
            { transport.reply(500) },
            { transport.networkDown() },
        )
        for (answer in answers) {
            answer()
            announce()
            assertEquals(events, queue.events)
            assertEquals(fixes, queue.fixes)
            assertEquals(Mode.NORMAL, mode.effective())
            assertEquals(0, counters.rejectedCount)
            assertFalse(counters.tokenRejected)
            assertEquals(0L, counters.lastOkWallMs)
        }
        assertEquals(answers.size, transport.requests.size) // one request each, whatever came back
    }

    @Test
    fun anSosLeavesTheQueueOnlyWhenAnUploadCycleHearsThatItIsConfirmed() = scope.runTest {
        queue.addEvent(QueuedEvent("e1", now))
        mode.onSosPressed(now)
        repeat(2) { transport.reply(200, okBody(accepted = listOf("e1"), notified = listOf("e1"))) }
        announce()
        assertEquals(listOf("e1"), queue.events.keys.toList())
        assertTrue(mode.holdActive())
        uploader.run()
        assertEquals(listOf("e1"), idsIn(transport.requests[1], "events"))
        assertTrue(queue.events.isEmpty())
        assertFalse(mode.holdActive())
    }

    @Test
    fun itDoesNotWaitForAnUploadCycleThatIsRunning() = scope.runTest {
        val gate = CompletableDeferred<Unit>()
        transport.beforeReply = { if (transport.requests.size == 1) gate.await() }
        val cycle = async { uploader.run() }
        runCurrent()
        queue.addEvent(QueuedEvent("e1", now)) // pressed since that cycle began
        announce()
        assertEquals(0L, currentTime)
        assertEquals(listOf("e1"), idsIn(transport.requests[1], "events"))
        assertFalse(cycle.isCompleted)
        gate.complete(Unit)
        assertEquals(CycleResult.DONE, cycle.await())
    }

    @Test
    fun anSosPressedMeanwhileDoesNotWaitForTheAnnouncement() = scope.runTest {
        transport.beforeReply = { if (transport.requests.size == 1) awaitCancellation() } // no answer ever comes to the first
        val waiting = launch { announce() }
        runCurrent()
        queue.addEvent(QueuedEvent("e1", now))
        transport.reply(200, okBody(accepted = listOf("e1"), notified = listOf("e1")))
        assertEquals(CycleResult.DONE, uploader.run())
        assertEquals(0L, currentTime)
        assertEquals(listOf("e1"), idsIn(transport.requests[1], "events"))
        assertTrue(queue.events.isEmpty())
        waiting.join()
        assertEquals(5_000L, currentTime)
    }

    // The announcement: its times.

    @Test
    fun aRequestBuiltWhileItStillWaitsForTheLocationCarriesTheFlagAlready() = scope.runTest {
        location.lastTakesMs = 900
        val waiting = launch { announce() }
        runCurrent()
        uploader.run()
        assertEquals(0L, currentTime)
        assertEquals("true", flag(transport.requests.single()))
        waiting.join()
        assertEquals(2, transport.requests.size)
    }

    @Test
    fun itWaitsOneSecondAtMostForTheLocation() = scope.runTest {
        location.last = sample(ageMs = 0)
        location.lastTakesMs = 60_000
        var sentAt = -1L
        transport.beforeReply = { sentAt = currentTime }
        announce()
        assertEquals(1_000L, sentAt)
        assertEquals(emptyList<String>(), idsIn(transport.requests.single(), "fixes"))
        assertTrue(queue.fixes.isEmpty())
    }

    @Test
    fun theWaitEndsWithTheAnswer() = scope.runTest {
        transport.beforeReply = { delay(300) }
        announce()
        assertEquals(300L, currentTime)
    }

    @Test
    fun theWaitEndsAtFiveSecondsAndTheRequestGoesOn() = scope.runTest {
        location.last = sample(ageMs = 0)
        var answered = false
        transport.beforeReply = {
            delay(30_000)
            answered = true
        }
        announce()
        assertEquals(5_000L, currentTime)
        assertEquals(1, transport.requests.size)
        assertFalse(answered)
        assertEquals(listOf("id1"), queue.fixes.keys.toList()) // queued before the request, so it is not lost with it
        delay(30_000) // the phone stayed on after all
        assertTrue(answered)
    }

    @Test
    fun theSecondForTheLocationIsPartOfTheFive() = scope.runTest {
        location.lastTakesMs = 60_000
        transport.beforeReply = { awaitCancellation() }
        announce()
        assertEquals(5_000L, currentTime)
        assertEquals(1, transport.requests.size)
    }

    // The receiver's wake lock and the broadcast it holds open are let go once, on every path.

    @Test
    fun theReleaseRunsOnceEvenWhenTheAnswerComesAfterIt() = scope.runTest {
        var releases = 0
        transport.beforeReply = { delay(30_000) }
        announcement().start { releases++ }
        delay(4_999)
        assertEquals(0, releases)
        delay(2)
        assertEquals(1, releases)
        delay(60_000)
        assertEquals(1, releases)
    }

    @Test
    fun anUnexpectedErrorIsReportedAndStillReleases() = scope.runTest {
        val errors = mutableListOf<Throwable>()
        val process = CoroutineScope(
            StandardTestDispatcher(testScheduler) + SupervisorJob() + CoroutineExceptionHandler { _, e -> errors += e },
        )
        transport.replyWith { throw IllegalStateException("a bug below the transport") }
        announce(announcement(scope = process))
        assertEquals(0L, currentTime)
        assertEquals(listOf("a bug below the transport"), errors.map { it.message })
    }

    @Test
    fun aScopeThatHasEndedStillReleases() = scope.runTest {
        val ended = CoroutineScope(StandardTestDispatcher(testScheduler) + SupervisorJob()).apply { cancel() }
        var releases = 0
        announcement(scope = ended).start { releases++ }
        runCurrent()
        assertEquals(1, releases)
        assertEquals(true, marker.flag())
    }
}
