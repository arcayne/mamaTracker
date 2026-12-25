package dev.mamatracker.app.core

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import java.io.IOException

// The switch-off announcement, stage 3 of the low-battery design. It can be taken out without touching the
// other stages: this file, the SWITCH_OFF_ values in Config, `shutting_down` in Wire, the `switchOff`
// parameter of Uploader, `newest` in FixFactory, its lines in Graph and the receiver in LocationService,
// with their tests.

/**
 * Android has announced that the phone is switching off (low-battery design 5.4). For the next two
 * minutes every status carries the flag, whichever caller builds it. Kept on the monotonic clock and in
 * memory only, never stored, so that nothing announces a switch-off after the next start.
 */
class SwitchOffMarker(private val clocks: Clocks) {
    @Volatile
    private var setAtMs: Long? = null

    fun set() {
        setAtMs = clocks.elapsedMs()
    }

    /** What a status carries as `shutting_down`: true while the marker is set, otherwise null, never false. */
    fun flag(): Boolean? {
        val since = setAtMs ?: return null
        return if (clocks.elapsedMs() - since < Config.SWITCH_OFF_MARKER_MS) true else null
    }
}

/**
 * One last request as the phone switches off (low-battery design 5.4). It is not an upload cycle, which
 * may wait for a push token and for the curation block and may send several requests: none of that fits
 * in the seconds there are. It waits for no cycle, and no cycle waits for it.
 *
 * It does nothing with the answer and takes nothing out of the queue. Only an upload cycle does that, so
 * an SOS stays queued until the server confirms it. What is still queued goes again after the next start,
 * and the ids make that harmless.
 */
class SwitchOffAnnouncement(
    private val marker: SwitchOffMarker,
    private val location: LocationSource,
    private val env: TickEnv,
    private val factory: FixFactory,
    private val queue: QueueStore,
    private val mode: ModeController,
    private val uploader: Uploader,
    private val transport: Transport,
    private val scope: CoroutineScope,
) {
    /**
     * Returns at once. [release] runs once, on every path: when the request has ended, and
     * [Config.SWITCH_OFF_WAIT_MS] after this call at the latest. Only the wait ends then: the request runs
     * on in [scope], which lives as long as the process, as the upload cycles do.
     */
    fun start(release: () -> Unit) {
        marker.set() // first, so that a status built from here on carries the flag, whoever builds it
        val request = scope.launch { send() }
        scope.launch { withTimeoutOrNull(Config.SWITCH_OFF_WAIT_MS) { request.join() } }
            .invokeOnCompletion { release() }
    }

    /** Shaped like the priority request of a cycle, plus one fix: no push token, no curation block, no backlog. */
    private suspend fun send() {
        // With no new fix, the newest one the app has made, since its own upload may have failed. It is
        // not queued a second time, and sending a fix the server already has is harmless.
        val fix = lastFix() ?: factory.newest
        val events = attempt { queue.events() }.orEmpty() // the flag goes even if the queue cannot be read
        try {
            transport.post(uploader.full(events, listOfNotNull(fix), token = null))
        } catch (e: IOException) {
            // Not announced. The `silent` alert covers it, as it does today.
        }
    }

    /**
     * The last-known location with its true age, queued like the fix of a tick. Never waits for a new one.
     * Null when it gives no new fix.
     */
    private suspend fun lastFix(): QueuedFix? {
        val sample = attempt { withTimeoutOrNull(Config.SWITCH_OFF_LOCATION_MS) { location.lastKnown() } }
        val fix = attempt {
            factory.make(sample, env.batteryPct(), env.charging(), reportedMode(mode.effective(), env.serviceRunning()))
        } ?: return null
        attempt { queue.addFix(fix) } // a fix the queue refuses (a full disk) still goes with this request
        return fix
    }
}
