package dev.mamatracker.app.core

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import java.io.IOException

data class HttpReply(val code: Int, val body: String)

/** POSTs one JSON body to `ingest`. Throws [IOException] when no answer arrives. */
interface Transport {
    suspend fun post(body: String): HttpReply
}

interface UploaderEnv {
    fun hasToken(): Boolean
    fun status(mode: Mode, rejectedCount: Int): StatusDto
    suspend fun fcmToken(): String?
    /** `LocationService` is running, so live mode can run its 60-second loop (see [reportedMode]). */
    fun serviceRunning(): Boolean
}

/** Kept across restarts by the caller (preferences). */
interface UploadCounters {
    var rejectedCount: Int
    var tokenRejected: Boolean
    var lastOkWallMs: Long
}

enum class CycleResult { DONE, NO_TOKEN, UNAUTHORIZED, FAILED }

/**
 * The mode the phone reports, in its status and on each fix. LIVE only while the service runs, since
 * only the service runs live mode's 60-second loop: a phone reporting live while it checks in every
 * 15 minutes would raise the server's 5-minute `silent` alert (spec 6.2). The mode controller still
 * holds LIVE, so live mode starts as soon as the service does.
 */
fun reportedMode(mode: Mode, serviceRunning: Boolean): Mode = if (serviceRunning) mode else Mode.NORMAL

/**
 * One upload cycle at a time (spec 5.4): a priority request with the unconfirmed events, then the
 * backlog in batches of 200, then a heartbeat if nothing else was sent.
 *
 * The cycles run one after another in [scope], which lives as long as the process, never in a
 * caller's coroutine. [run] asks for the next cycle that starts after the call and waits for it:
 * requests made while a cycle is in progress share that next cycle. A caller that is cancelled or
 * gives up stops only its own wait, so no request is lost with it.
 *
 * A cycle starts no new backlog request once it has run for [Config.CYCLE_NEW_REQUEST_MS], so it
 * ends within that plus [Config.REQUEST_MAX_MS] (the priority request and its minimal resend, both
 * sent at once, take no longer than that either). A caller waits at most for the cycle in progress and
 * then its own, which [Config.UPLOAD_WAKE_LOCK_MS] covers; the rest of a backlog goes next cycle.
 * Only a newly queued event (an SOS press) cuts the backlog short sooner, so that frequent
 * ordinary requests cannot starve it.
 *
 * Curation (docs/curation/contract.md) rides on the first request of a cycle that is not the
 * priority request, once per cycle. It is asked for only after the priority request has been
 * answered, the cycle waits [Config.CURATION_BLOCK_MS] for it at most, and no exception from it
 * and nothing it returns can fail the cycle.
 *
 * While [switchOff] is set, every status says that the phone is switching off (low-battery design 5.4).
 */
class Uploader(
    private val queue: QueueStore,
    private val transport: Transport,
    private val env: UploaderEnv,
    private val counters: UploadCounters,
    private val mode: ModeController,
    private val clocks: Clocks,
    private val scope: CoroutineScope,
    private val curation: CurationPort? = null,
    private val switchOff: SwitchOffMarker? = null,
) {
    private val lock = Any()
    /** Callers waiting for the next cycle, which has not started yet. */
    private var next: CompletableDeferred<CycleResult>? = null
    /** Callers waiting for the cycle in progress. */
    private var current: CompletableDeferred<CycleResult>? = null
    private var working = false

    /** Exceptions other than [IOException] reach the caller as before; the next cycle still runs. */
    suspend fun run(): CycleResult {
        var start = false
        val served = synchronized(lock) {
            if (!working) {
                working = true
                start = true
            }
            next ?: CompletableDeferred<CycleResult>().also { next = it }
        }
        if (start) startCycles()
        return served.await()
    }

    private fun startCycles() {
        val job = scope.launch {
            while (true) {
                // Taking the waiters and deciding to stop happen under the lock that run() takes too,
                // so a caller either joins this loop or starts a new one.
                val served = synchronized(lock) {
                    val d = next
                    next = null
                    current = d
                    if (d == null) working = false
                    d
                } ?: return@launch
                val result = try {
                    cycle()
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    served.completeExceptionally(e)
                    null
                }
                if (result != null) served.complete(result)
            }
        }
        // Only when the scope itself ends: release the callers, since nothing will serve them.
        job.invokeOnCompletion { cause ->
            if (cause == null) return@invokeOnCompletion
            val waiting = synchronized(lock) {
                working = false
                listOfNotNull(current, next).also {
                    current = null
                    next = null
                }
            }
            waiting.forEach { it.cancel(CancellationException("the upload scope ended", cause)) }
        }
    }

    private fun requested(): Boolean = synchronized(lock) { next != null }

    private suspend fun cycle(): CycleResult {
        if (!env.hasToken()) return CycleResult.NO_TOKEN
        val startMs = clocks.elapsedMs()
        fun outOfTime() = clocks.elapsedMs() - startMs >= Config.CYCLE_NEW_REQUEST_MS
        queue.dropExpired(clocks.wallMs())
        mode.setUnconfirmed(queue.latestEventPressWallMs())
        var sent = false
        // The push token is read at most once per cycle, and never for the priority request: the lookup
        // can take up to 10 s, and the server keeps the token it has when a request carries none.
        var token: String? = null
        var tokenRead = false
        suspend fun token(): String? {
            if (!tokenRead) {
                token = env.fcmToken()
                tokenRead = true
            }
            return token
        }
        // One curation block per cycle, built when the first request that can carry it is about to go.
        var blockAsked = false
        suspend fun block(): CurationDto? {
            if (blockAsked || curation == null) return null
            blockAsked = true
            return guarded("report not built") {
                withTimeoutOrNull(Config.CURATION_BLOCK_MS) { curation.block() }
                    ?: null.also { noteProblem("report not built in time") }
            }
        }

        // 1. Priority request: the events alone, so an SOS never waits behind a backlog.
        val events = queue.events()
        val sentEventIds = events.map { it.id }.toSet()
        if (events.isNotEmpty()) {
            val ids = events.map { it.id }.toSet()
            val reply = post(full(events, emptyList(), null)) ?: return CycleResult.FAILED
            when (reply.code) {
                200 -> applyOk(reply, ids, emptySet()) ?: return CycleResult.FAILED
                400 -> {
                    val minimal = Wire.encode(MinimalRequest(IsoTime.format(clocks.wallMs()), events.map { MinimalEventDto(it.id) }))
                    val retry = post(minimal) ?: return CycleResult.FAILED
                    when (retry.code) {
                        200 -> applyOk(retry, ids, emptySet()) ?: return CycleResult.FAILED
                        401 -> return unauthorized()
                        else -> return CycleResult.FAILED
                    }
                }
                401 -> return unauthorized()
                else -> return CycleResult.FAILED
            }
            sent = true
        }

        // 2. Backlog, oldest first. An event queued since the priority request (an SOS press) ends this
        // cycle, so that the next one starts again at the priority request instead of waiting behind
        // the backlog. Other run requests wait for the end of the cycle: an unconfirmed SOS is sent
        // again at the start of every cycle, and the server can take up to 20 s to answer it, so
        // restarting on any request could keep the live fixes from ever going.
        while (true) {
            if (requested() && queue.events().any { it.id !in sentEventIds }) return CycleResult.DONE
            if (sent && outOfTime()) break // the rest goes next cycle, while its callers still hold their wake locks
            val batch = queue.oldestFixes(Config.FIXES_PER_REQUEST)
            if (batch.isEmpty()) break
            val ids = batch.map { it.id }.toSet()
            val (reply, block) = postWithCuration(emptyList(), batch, token(), block()) ?: return CycleResult.FAILED
            sent = true
            when (reply.code) {
                200 -> {
                    val removed = applyOk(reply, emptySet(), ids, block) ?: return CycleResult.FAILED
                    if (removed == 0) break // the server kept them back; they go again next cycle
                }
                400 -> { // a malformed envelope is a bug: drop this batch, count it, go on
                    queue.deleteFixes(ids)
                    counters.rejectedCount += ids.size
                }
                401 -> return unauthorized()
                else -> return CycleResult.FAILED
            }
        }

        // 3. Heartbeat.
        if (!sent) {
            val (reply, block) = postWithCuration(emptyList(), emptyList(), token(), block()) ?: return CycleResult.FAILED
            when (reply.code) {
                200 -> applyOk(reply, emptySet(), emptySet(), block) ?: return CycleResult.FAILED
                401 -> return unauthorized()
                else -> return CycleResult.FAILED
            }
        }
        return CycleResult.DONE
    }

    /**
     * Sends a full request with [block]. The server never refuses a request for its curation
     * block, but if it does refuse one that carries a block, the same request goes again without
     * it before anything is given up: tracking comes first. Returns the reply and the block it
     * answers (null when the reply is to the request without one), or null when no answer came.
     */
    private suspend fun postWithCuration(
        events: List<QueuedEvent>, fixes: List<QueuedFix>, token: String?, block: CurationDto?,
    ): Pair<HttpReply, CurationDto?>? {
        val reply = post(full(events, fixes, token, block)) ?: return null
        if (reply.code != 400 || block == null) return reply to block
        return post(full(events, fixes, token))?.let { it to null }
    }

    /** Every request with a status is built here, that of [SwitchOffAnnouncement] too, so none can miss the flag. */
    internal fun full(
        events: List<QueuedEvent>, fixes: List<QueuedFix>, token: String?, block: CurationDto? = null,
    ): String = Wire.encode(
        IngestRequest(
            sentAt = IsoTime.format(clocks.wallMs()),
            status = env.status(reportedMode(mode.effective(), env.serviceRunning()), counters.rejectedCount)
                .copy(shuttingDown = switchOff?.flag()),
            fcmToken = token,
            events = events.map {
                EventDto(
                    id = it.id, occurredAt = IsoTime.format(it.pressedAtWallMs), lat = it.lat, lon = it.lon,
                    accuracyM = it.accuracyM, locationTime = it.locationTimeWallMs?.let(IsoTime::format),
                )
            },
            fixes = fixes.map {
                FixDto(it.id, IsoTime.format(it.recordedAtWallMs), IsoTime.format(it.locationTimeWallMs), it.lat, it.lon,
                    it.accuracyM, it.provider, it.fresh, it.batteryPct, it.charging, it.mode)
            },
            curation = block,
        ),
    )

    private suspend fun post(body: String): HttpReply? =
        try {
            transport.post(body)
        } catch (e: IOException) {
            null
        }

    private fun unauthorized(): CycleResult {
        counters.tokenRejected = true
        return CycleResult.UNAUTHORIZED
    }

    /**
     * Curation work: an exception from it is dropped, so that it can never fail an upload cycle,
     * and noted for the setup checklist. Only its kind is noted: a message may carry something
     * read from the phone.
     */
    private suspend fun <T> guarded(what: String, work: suspend () -> T): T? =
        try {
            work()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            noteProblem("$what: ${e.javaClass.simpleName}")
            null
        }

    /** Noting a problem is curation work too: it must not fail the cycle either. */
    private fun noteProblem(what: String) {
        try {
            curation?.onProblem(what)
        } catch (e: Exception) {
            // Nothing more can be done about it here.
        }
    }

    /**
     * Applies a 200. Returns how many of [fixIds] left the queue, or null when the body is unreadable.
     * [block] is the curation block the request carried, if any.
     */
    private suspend fun applyOk(
        reply: HttpReply, eventIds: Set<String>, fixIds: Set<String>, block: CurationDto? = null,
    ): Int? {
        val r = Wire.decodeResponse(reply.body) ?: return null
        counters.tokenRejected = false
        counters.lastOkWallMs = clocks.wallMs()

        val accepted = r.acceptedIds.toSet()
        val rejected = r.rejectedIds.toSet()
        val done = fixIds.filter { it in accepted || it in rejected }
        queue.deleteFixes(done)
        counters.rejectedCount += fixIds.count { it in rejected && it !in accepted }

        queue.markEventsAccepted(eventIds.filter { it in accepted })
        queue.deleteEvents(eventIds.filter { it in r.notifiedEventIds })

        // Release the hold first, so that the server's instruction in this same answer applies (spec 5.3).
        mode.setUnconfirmed(queue.latestEventPressWallMs())
        mode.onServerMode(r.mode, r.liveRemainingS)
        // Last, after everything tracking needs from this answer has been applied.
        if (block != null) guarded("answer not applied") { curation?.onAnswer(block, Wire.curationAnswer(r)) }
        return done.size
    }
}
