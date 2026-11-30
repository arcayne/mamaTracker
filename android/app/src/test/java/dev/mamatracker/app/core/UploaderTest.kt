package dev.mamatracker.app.core

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class UploaderTest {
    private val clocks = FakeClocks()
    private val queue = MemoryQueueStore()
    private val transport = FakeTransport()
    private val env = FakeEnv()
    private val counters = FakeCounters()
    private val mode = ModeController(clocks)
    private val scope = TestScope()
    // The cycles run in the test's background scope, as they run in the app's scope on the phone.
    private val uploader = Uploader(queue, transport, env, counters, mode, clocks, scope.backgroundScope)
    private val now get() = clocks.wallMs()

    @Test
    fun aHeartbeatWhenNothingIsQueued() = scope.runTest {
        assertEquals(CycleResult.DONE, uploader.run())
        val body = parse(transport.requests.single())
        assertTrue(body.containsKey("status"))
        assertEquals("push-token", body["fcm_token"]!!.jsonPrimitive.content)
        assertEquals(emptyList<String>(), idsIn(transport.requests.single(), "events"))
        assertEquals(emptyList<String>(), idsIn(transport.requests.single(), "fixes"))
        assertEquals(now, counters.lastOkWallMs)
    }

    @Test
    fun noTokenMeansNoRequest() = scope.runTest {
        env.token = false
        assertEquals(CycleResult.NO_TOKEN, uploader.run())
        assertTrue(transport.requests.isEmpty())
    }

    @Test
    fun eventsGoFirstAloneThenTheBacklog() = scope.runTest {
        queue.addFix(testFix("f1", now - 10))
        queue.addEvent(QueuedEvent("e1", now - 5))
        uploader.run()
        assertEquals(2, transport.requests.size)
        assertEquals(listOf("e1"), idsIn(transport.requests[0], "events"))
        assertEquals(emptyList<String>(), idsIn(transport.requests[0], "fixes"))
        assertEquals(emptyList<String>(), idsIn(transport.requests[1], "events"))
        assertEquals(listOf("f1"), idsIn(transport.requests[1], "fixes"))
    }

    @Test
    fun theSosRequestWaitsForNoPushTokenAndTheBacklogCarriesIt() = scope.runTest {
        queue.addFix(testFix("f1", now - 10))
        queue.addEvent(QueuedEvent("e1", now - 5))
        uploader.run()
        assertFalse(parse(transport.requests[0]).containsKey("fcm_token")) // the server keeps the token it has
        assertEquals("push-token", parse(transport.requests[1])["fcm_token"]!!.jsonPrimitive.content)
    }

    @Test
    fun noPriorityRequestWithoutEvents() = scope.runTest {
        queue.addFix(testFix("f1", now))
        uploader.run()
        assertEquals(listOf("f1"), idsIn(transport.requests.single(), "fixes"))
    }

    @Test
    fun theBacklogGoesOldestFirstInBatchesOf200() = scope.runTest {
        repeat(250) { queue.addFix(testFix("f%03d".format(it), now - 1000 + it)) }
        uploader.run()
        assertEquals(2, transport.requests.size)
        assertEquals(200, idsIn(transport.requests[0], "fixes").size)
        assertEquals("f000", idsIn(transport.requests[0], "fixes").first())
        assertEquals(50, idsIn(transport.requests[1], "fixes").size)
        assertTrue(queue.fixes.isEmpty())
    }

    @Test
    fun acceptedAndRejectedFixesLeaveAndRejectedOnesAreCounted() = scope.runTest {
        queue.addFix(testFix("a", now - 2))
        queue.addFix(testFix("b", now - 1))
        transport.reply(200, okBody(accepted = listOf("a"), rejected = listOf("b")))
        uploader.run()
        assertTrue(queue.fixes.isEmpty())
        assertEquals(1, counters.rejectedCount)
        uploader.run()
        assertEquals("1", parse(transport.requests.last())["status"]!!.jsonObject["rejected_count"]!!.jsonPrimitive.content)
    }

    @Test
    fun anAcceptedEventStaysUntilNotified() = scope.runTest {
        queue.addEvent(QueuedEvent("e1", now))
        transport.reply(200, okBody(accepted = listOf("e1")))
        uploader.run()
        assertTrue(queue.events.getValue("e1").accepted)
        transport.reply(200, okBody(accepted = listOf("e1"), notified = listOf("e1")))
        uploader.run()
        assertEquals(listOf("e1"), idsIn(transport.requests.last(), "events")) // sent again until notified
        assertTrue(queue.events.isEmpty())
    }

    @Test
    fun unauthorizedStopsKeepsTheQueueAndAlaterSuccessClearsIt() = scope.runTest {
        queue.addFix(testFix("f1", now))
        transport.reply(401)
        assertEquals(CycleResult.UNAUTHORIZED, uploader.run())
        assertTrue(counters.tokenRejected)
        assertEquals(1, queue.fixes.size)
        assertEquals(1, transport.requests.size)
        uploader.run()
        assertFalse(counters.tokenRejected)
        assertTrue(queue.fixes.isEmpty())
    }

    @Test
    fun aMalformedBacklogBatchIsDroppedAndCountedAndLaterBatchesContinue() = scope.runTest {
        repeat(250) { queue.addFix(testFix("f%03d".format(it), now - 1000 + it)) }
        transport.reply(400)
        assertEquals(CycleResult.DONE, uploader.run())
        assertEquals(200, counters.rejectedCount)
        assertTrue(queue.fixes.isEmpty())
        assertEquals(2, transport.requests.size)
    }

    @Test
    fun aRefusedPriorityRequestIsResentInTheMinimalForm() = scope.runTest {
        queue.addEvent(QueuedEvent("e1", now, 41.0, 2.0, 10.0, now))
        transport.reply(400)
        uploader.run()
        assertEquals(
            """{"sent_at":"${IsoTime.format(now)}","events":[{"id":"e1","kind":"sos"}]}""",
            transport.requests[1],
        )
        assertTrue(queue.events.getValue("e1").accepted)
    }

    @Test
    fun aServerErrorOrNoNetworkStopsAndKeepsEverything() = scope.runTest {
        queue.addEvent(QueuedEvent("e1", now))
        queue.addFix(testFix("f1", now))
        transport.reply(500)
        assertEquals(CycleResult.FAILED, uploader.run())
        transport.networkDown()
        assertEquals(CycleResult.FAILED, uploader.run())
        transport.reply(200, "not json")
        assertEquals(CycleResult.FAILED, uploader.run())
        assertEquals(3, transport.requests.size)
        assertEquals(1, queue.events.size)
        assertEquals(1, queue.fixes.size)
    }

    @Test
    fun aServerErrorOrNoNetworkOnALaterBacklogBatchStopsAndKeepsThatBatch() = scope.runTest {
        val rest = (200 until 250).map { "f%03d".format(it) }
        val failures = listOf({ transport.reply(500) }, { transport.networkDown() }, { transport.reply(200, "not json") })
        for (fail in failures) {
            queue.fixes.clear()
            transport.requests.clear()
            repeat(250) { queue.addFix(testFix("f%03d".format(it), now - 1000 + it)) }
            transport.replyWith { b -> HttpReply(200, okBody(accepted = idsIn(b, "fixes"))) } // the first batch goes
            fail()
            assertEquals(CycleResult.FAILED, uploader.run())
            assertEquals(rest, queue.fixes.keys.toList()) // the failed batch is kept whole
            assertEquals(0, counters.rejectedCount)
            assertEquals(2, transport.requests.size)
            assertEquals(rest, idsIn(transport.requests[1], "fixes")) // the failure came on a backlog batch
            assertEquals(emptyList<String>(), idsIn(transport.requests[1], "events"))
        }
    }

    @Test
    fun aServerErrorOrNoNetworkOnTheFirstBacklogBatchKeepsTheWholeQueue() = scope.runTest {
        repeat(250) { queue.addFix(testFix("f%03d".format(it), now - 1000 + it)) }
        val all = queue.fixes.keys.toList()
        transport.reply(500)
        assertEquals(CycleResult.FAILED, uploader.run())
        transport.networkDown()
        assertEquals(CycleResult.FAILED, uploader.run())
        transport.reply(200, "not json")
        assertEquals(CycleResult.FAILED, uploader.run())
        assertEquals(all, queue.fixes.keys.toList())
        assertEquals(0, counters.rejectedCount)
        assertEquals(3, transport.requests.size)
    }

    private fun statusMode(body: String) = parse(body)["status"]!!.jsonObject["mode"]!!.jsonPrimitive.content

    @Test
    fun liveIsReportedOnlyWhileTheServiceRuns() = scope.runTest {
        env.running = false // the permission is lost: no 60-second loop can run
        transport.reply(200, okBody(mode = "live", remaining = 1740))
        transport.reply(200, okBody(mode = "live", remaining = 1680))
        uploader.run()
        uploader.run()
        assertEquals(Mode.LIVE, mode.effective()) // kept, so it applies once the service starts
        assertEquals("normal", statusMode(transport.requests[1]))
        env.running = true
        uploader.run()
        assertEquals("live", statusMode(transport.requests[2]))
    }

    @Test
    fun anSosHoldIsNotReportedAsLiveWhileTheServiceCannotRun() = scope.runTest {
        env.running = false
        queue.addEvent(QueuedEvent("e1", now))
        mode.onSosPressed(now)
        transport.reply(200, okBody(accepted = listOf("e1")))
        uploader.run()
        assertTrue(mode.holdActive())
        assertEquals("normal", statusMode(transport.requests[0]))
    }

    @Test
    fun anSosTheDiskCannotTakeIsStillSentAndHeldUntilNotified() = scope.runTest {
        val disk = BrokenDisk()
        val store = FallbackQueueStore(disk)
        val up = Uploader(store, transport, env, counters, mode, clocks, scope.backgroundScope)
        store.addEvent(QueuedEvent("e1", now))
        mode.onSosPressed(now)
        transport.reply(500)
        assertEquals(CycleResult.FAILED, up.run())
        assertTrue(mode.holdActive()) // the cycle did not release the hold
        transport.reply(200, okBody(accepted = listOf("e1")))
        assertEquals(CycleResult.DONE, up.run())
        assertTrue(mode.holdActive())
        transport.reply(200, okBody(accepted = listOf("e1"), notified = listOf("e1")))
        assertEquals(CycleResult.DONE, up.run())
        assertFalse(mode.holdActive())
        assertTrue(store.events().isEmpty())
        assertEquals((0..2).map { listOf("e1") }, transport.requests.take(3).map { idsIn(it, "events") })
    }

    @Test
    fun theServerModeIsApplied() = scope.runTest {
        transport.reply(200, okBody(mode = "live", remaining = 1740))
        uploader.run()
        assertEquals(Mode.LIVE, mode.effective())
    }

    @Test
    fun confirmationReleasesTheHoldBeforeTheModeIsApplied() = scope.runTest {
        queue.addEvent(QueuedEvent("e1", now))
        mode.onSosPressed(now)
        // The server set live mode when it accepted the SOS: once confirmed, the phone stays live (spec 5.3).
        transport.reply(200, okBody(accepted = listOf("e1"), notified = listOf("e1"), mode = "live", remaining = 1740))
        uploader.run()
        assertFalse(mode.holdActive())
        assertEquals(Mode.LIVE, mode.effective()) // the server's instruction applied, not ignored under the hold
        assertEquals(1_740_000L, mode.liveRemainingMs())
    }

    @Test
    fun overlappingRunsBecomeOneMoreCycle() = scope.runTest {
        val gate = CompletableDeferred<Unit>()
        transport.beforeReply = { if (transport.requests.size == 1) gate.await() }
        val first = async { uploader.run() }
        runCurrent()
        val second = async { uploader.run() }
        val third = async { uploader.run() }
        runCurrent()
        assertEquals(1, transport.requests.size) // they wait for the cycle in progress to end
        gate.complete(Unit)
        assertEquals(CycleResult.DONE, first.await())
        assertEquals(CycleResult.DONE, second.await())
        assertEquals(CycleResult.DONE, third.await())
        assertEquals(2, transport.requests.size)
    }

    @Test
    fun aRequestIsStillSentWhenTheCallerWhoseCycleIsRunningIsCancelled() = scope.runTest {
        val gate = CompletableDeferred<Unit>()
        transport.beforeReply = { if (transport.requests.size == 1) gate.await() }
        val first = launch { uploader.run() } // a check-in push, cut off by its 18-second timeout
        runCurrent()
        queue.addEvent(QueuedEvent("e1", now)) // she presses SOS meanwhile
        val second = async { uploader.run() }
        runCurrent()
        first.cancel()
        gate.complete(Unit)
        second.await()
        assertEquals(2, transport.requests.size)
        assertEquals(listOf("e1"), idsIn(transport.requests[1], "events"))
    }

    @Test
    fun aRequestIsStillSentWhenTheCycleBeforeItThrows() = scope.runTest {
        val gate = CompletableDeferred<Unit>()
        transport.beforeReply = {
            if (transport.requests.size == 1) {
                gate.await()
                throw IllegalStateException("a bug below the transport")
            }
        }
        val first = async { runCatching { uploader.run() } }
        runCurrent()
        queue.addEvent(QueuedEvent("e1", now))
        val second = async { uploader.run() }
        runCurrent()
        gate.complete(Unit)
        assertTrue(first.await().exceptionOrNull() is IllegalStateException) // the caller still sees it
        second.await()
        assertEquals(2, transport.requests.size)
        assertEquals(listOf("e1"), idsIn(transport.requests[1], "events"))
        assertEquals(CycleResult.DONE, uploader.run()) // and the uploader still works afterwards
    }

    @Test
    fun anOrdinaryRunDuringASlowPriorityRequestDoesNotHoldBackTheBacklog() = scope.runTest {
        queue.addEvent(QueuedEvent("e1", now))
        queue.addFix(testFix("f1", now))
        transport.replyWith { HttpReply(200, okBody(accepted = listOf("e1"))) } // accepted, not notified
        var later: Deferred<CycleResult>? = null
        transport.beforeReply = {
            if (transport.requests.size == 1) later = async(start = CoroutineStart.UNDISPATCHED) { uploader.run() }
        }
        assertEquals(CycleResult.DONE, uploader.run())
        assertEquals(CycleResult.DONE, later!!.await())
        assertEquals(listOf("e1"), idsIn(transport.requests[0], "events"))
        assertEquals(listOf("f1"), idsIn(transport.requests[1], "fixes")) // before the second priority request
        assertEquals(listOf("e1"), idsIn(transport.requests[2], "events"))
        assertEquals(3, transport.requests.size)
        assertTrue(queue.fixes.isEmpty())
    }

    @Test
    fun anSosPressedDuringTheBacklogGoesBeforeTheRestOfIt() = scope.runTest {
        repeat(450) { queue.addFix(testFix("f%03d".format(it), now - 1000 + it)) }
        var sos: Deferred<CycleResult>? = null
        transport.beforeReply = {
            if (transport.requests.size == 1) {
                queue.addEvent(QueuedEvent("e1", now))
                sos = async(start = CoroutineStart.UNDISPATCHED) { uploader.run() }
            }
        }
        assertEquals(CycleResult.DONE, uploader.run())
        assertEquals(CycleResult.DONE, sos!!.await())
        assertEquals(4, transport.requests.size)
        assertEquals(200, idsIn(transport.requests[0], "fixes").size)
        assertEquals(listOf("e1"), idsIn(transport.requests[1], "events"))
        assertEquals(emptyList<String>(), idsIn(transport.requests[1], "fixes"))
        assertEquals(200, idsIn(transport.requests[2], "fixes").size)
        assertEquals(50, idsIn(transport.requests[3], "fixes").size)
        assertTrue(queue.fixes.isEmpty())
    }

    @Test
    fun aSlowCycleStartsNoNewRequestAfterAMinuteAndTheRestGoesNextCycle() = scope.runTest {
        repeat(450) { queue.addFix(testFix("f%03d".format(it), now - 1000 + it)) }
        transport.beforeReply = { if (transport.requests.size == 1) clocks.advance(Config.CYCLE_NEW_REQUEST_MS) }
        assertEquals(CycleResult.DONE, uploader.run())
        assertEquals(1, transport.requests.size)
        assertEquals(250, queue.fixes.size)
        assertEquals(CycleResult.DONE, uploader.run())
        assertEquals(3, transport.requests.size)
        assertTrue(queue.fixes.isEmpty())
    }

    @Test
    fun theUploadWakeLockCoversATicksLocationAndTwoCycles() {
        val longestCycle = Config.CYCLE_NEW_REQUEST_MS + Config.REQUEST_MAX_MS
        assertTrue(Config.UPLOAD_WAKE_LOCK_MS >= Config.FIX_TIMEOUT_MS + 2 * longestCycle)
    }

    // Curation (docs/curation/contract.md)

    private val curation = FakeCuration()
    private val withCuration = Uploader(queue, transport, env, counters, mode, clocks, scope.backgroundScope, curation)
    private fun okWithCuration(body: String, curationJson: String) =
        HttpReply(200, okBody(accepted = idsIn(body, "fixes")).dropLast(1) + ""","curation":$curationJson}""")
    private fun hasCuration(i: Int) = parse(transport.requests[i]).containsKey("curation")

    @Test
    fun aHeartbeatCarriesTheCurationBlockAndTheAnswerIsHandedOver() = scope.runTest {
        transport.replyWith { okWithCuration(it, """{"clearing":true,"marks":{"com.example.chat":"may_notify"}}""") }
        assertEquals(CycleResult.DONE, withCuration.run())
        assertEquals("true", parse(transport.requests.single())["curation"]!!.jsonObject["dnd_on"]!!.jsonPrimitive.content)
        assertEquals(
            listOf(curation.block to CurationAnswerDto(true, mapOf("com.example.chat" to "may_notify"))),
            curation.answers,
        )
    }

    @Test
    fun anAnswerWithoutCurationIsHandedOverAsNone() = scope.runTest {
        withCuration.run()
        assertEquals(listOf<Pair<CurationDto, CurationAnswerDto?>>(curation.block to null), curation.answers)
    }

    @Test
    fun onlyTheFirstBacklogRequestOfACycleCarriesTheBlock() = scope.runTest {
        repeat(250) { queue.addFix(testFix("f%03d".format(it), now - 1000 + it)) }
        withCuration.run()
        assertEquals(2, transport.requests.size)
        assertTrue(hasCuration(0))
        assertFalse(hasCuration(1))
        assertEquals(1, curation.asked)
    }

    @Test
    fun theSosRequestNeverCarriesCurationAndIsAnsweredBeforeCurationIsAsked() = scope.runTest {
        queue.addFix(testFix("f1", now - 10))
        queue.addEvent(QueuedEvent("e1", now - 5))
        var requestsWhenAsked = -1
        curation.beforeBlock = { requestsWhenAsked = transport.requests.size }
        withCuration.run()
        assertFalse(hasCuration(0))
        assertEquals(listOf("e1"), idsIn(transport.requests[0], "events"))
        assertTrue(hasCuration(1))
        assertEquals(1, requestsWhenAsked)
    }

    @Test
    fun anSosWithNothingElseToSendAsksForNoCuration() = scope.runTest {
        queue.addEvent(QueuedEvent("e1", now - 5))
        withCuration.run()
        assertEquals(1, transport.requests.size)
        assertEquals(0, curation.asked)
    }

    @Test
    fun aBlockThatCannotBeBuiltCostsNothing() = scope.runTest {
        curation.failing = IllegalStateException("no package manager")
        queue.addFix(testFix("f1", now))
        assertEquals(CycleResult.DONE, withCuration.run())
        assertFalse(hasCuration(0))
        assertTrue(queue.oldestFixes(10).isEmpty())
        assertTrue(curation.answers.isEmpty())
        // Its kind only: the message may hold something read from the phone.
        assertEquals(listOf("report not built: IllegalStateException"), curation.problems)
    }

    @Test
    fun aProblemThatCannotBeNotedCostsNothingEither() = scope.runTest {
        curation.failing = IllegalStateException("no package manager")
        curation.failingProblem = IllegalStateException("disk full")
        queue.addFix(testFix("f1", now))
        assertEquals(CycleResult.DONE, withCuration.run())
        assertTrue(queue.oldestFixes(10).isEmpty())
    }

    @Test
    fun aCycleWithoutACurationProblemNotesNone() = scope.runTest {
        queue.addFix(testFix("f1", now))
        assertEquals(CycleResult.DONE, withCuration.run())
        assertTrue(curation.problems.isEmpty())
    }

    @Test
    fun aBlockThatTakesTooLongIsLeftOut() = scope.runTest {
        curation.beforeBlock = { kotlinx.coroutines.delay(Config.CURATION_BLOCK_MS + 1) }
        queue.addFix(testFix("f1", now))
        assertEquals(CycleResult.DONE, withCuration.run())
        assertFalse(hasCuration(0))
        assertTrue(queue.oldestFixes(10).isEmpty())
        assertEquals(listOf("report not built in time"), curation.problems)
    }

    @Test
    fun anAnswerThatCannotBeAppliedCostsNothing() = scope.runTest {
        curation.failingAnswer = IllegalStateException("disk full")
        queue.addFix(testFix("f1", now))
        assertEquals(CycleResult.DONE, withCuration.run())
        assertTrue(queue.oldestFixes(10).isEmpty())
        assertEquals(now, counters.lastOkWallMs)
        assertEquals(listOf("answer not applied: IllegalStateException"), curation.problems)
    }

    @Test
    fun aFlawedCurationAnswerStillAppliesTheRestOfTheAnswer() = scope.runTest {
        queue.addFix(testFix("f1", now))
        transport.replyWith { okWithCuration(it, """{"clearing":"yes"}""") }
        assertEquals(CycleResult.DONE, withCuration.run())
        assertTrue(queue.oldestFixes(10).isEmpty())
        assertEquals(listOf<Pair<CurationDto, CurationAnswerDto?>>(curation.block to null), curation.answers)
    }

    @Test
    fun aRequestRefusedWithItsBlockGoesAgainWithoutItBeforeTheFixesAreGivenUp() = scope.runTest {
        queue.addFix(testFix("f1", now))
        transport.reply(400)
        assertEquals(CycleResult.DONE, withCuration.run())
        assertEquals(2, transport.requests.size)
        assertTrue(hasCuration(0))
        assertFalse(hasCuration(1))
        assertEquals(listOf("f1"), idsIn(transport.requests[1], "fixes"))
        assertTrue(queue.oldestFixes(10).isEmpty())
        assertEquals(0, counters.rejectedCount)
        assertTrue(curation.answers.isEmpty()) // the answer is to the request that carried no block
    }

    @Test
    fun aBatchRefusedWithAndWithoutItsBlockIsDroppedAndCountedAsBefore() = scope.runTest {
        queue.addFix(testFix("f1", now))
        transport.reply(400)
        transport.reply(400)
        assertEquals(CycleResult.DONE, withCuration.run())
        assertTrue(queue.oldestFixes(10).isEmpty())
        assertEquals(1, counters.rejectedCount)
    }

    @Test
    fun aHeartbeatRefusedWithItsBlockGoesAgainWithoutIt() = scope.runTest {
        transport.reply(400)
        assertEquals(CycleResult.DONE, withCuration.run())
        assertEquals(2, transport.requests.size)
        assertFalse(hasCuration(1))
        assertEquals(now, counters.lastOkWallMs)
    }
}
