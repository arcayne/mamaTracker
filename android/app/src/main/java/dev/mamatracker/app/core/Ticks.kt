package dev.mamatracker.app.core

import kotlinx.coroutines.CancellationException
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean

/** A location as the provider gave it. `elapsedNanos` is `Location.elapsedRealtimeNanos`. */
data class LocationSample(
    val lat: Double,
    val lon: Double,
    val accuracyM: Double?,
    val provider: String?,
    val elapsedNanos: Long,
)

interface LocationSource {
    /** One high-accuracy location, or null after [timeoutMs]. May throw when location cannot work. */
    suspend fun current(timeoutMs: Long): LocationSample?
    suspend fun lastKnown(): LocationSample?
}

interface TickEnv {
    fun batteryPct(): Int?
    fun charging(): Boolean?
    /** Location switched on and the permission is "always" with precise. */
    fun locationUsable(): Boolean
    fun armAlarm(delayMs: Long)
    /** Records that a tick ran now, for the overdue rule. */
    fun stampTick()
    /** `LocationService` is running, so live mode can run its 60-second loop (see [reportedMode]). */
    fun serviceRunning(): Boolean
}

/**
 * Turns a location into a queued fix (spec 5.2, "Location time"). The age comes from the
 * monotonic clock, never from `Location.getTime()`, so a stale point is never presented as new.
 */
class FixFactory(private val clocks: Clocks, private val newId: () -> String = { UUID.randomUUID().toString() }) {
    private var lastQueuedNanos: Long? = null

    @Synchronized
    fun make(sample: LocationSample?, batteryPct: Int?, charging: Boolean?, mode: Mode): QueuedFix? {
        if (sample == null || sample.elapsedNanos == lastQueuedNanos) return null
        val rawAgeMs = (clocks.elapsedNanos() - sample.elapsedNanos) / 1_000_000L
        // A sample from well in the future (from before a reboot, or a bad provider) has no known age:
        // it is not presented as current. Five seconds allow for clock jitter.
        if (rawAgeMs < -5_000L) return null
        val ageMs = rawAgeMs.coerceAtLeast(0)
        val now = clocks.wallMs()
        lastQueuedNanos = sample.elapsedNanos
        return QueuedFix(
            id = newId(), recordedAtWallMs = now, locationTimeWallMs = now - ageMs,
            lat = sample.lat, lon = sample.lon, accuracyM = sample.accuracyM, provider = sample.provider,
            fresh = ageMs <= Config.FRESH_MAX_AGE_MS, batteryPct = batteryPct, charging = charging, mode = mode.wire,
        )
    }
}

/** One 15-minute retry after a tick with no fresh fix, then back to 60 whatever happens (spec 5.2). */
class TickSchedule {
    private var lastWasRetry = false

    @Synchronized
    fun nextDelayMs(gotFreshFix: Boolean, locationUsable: Boolean): Long {
        if (!lastWasRetry && !gotFreshFix && locationUsable) {
            lastWasRetry = true
            return Config.RETRY_INTERVAL_MS
        }
        lastWasRetry = false
        return Config.NORMAL_INTERVAL_MS
    }
}

data class TickStamp(val elapsedMs: Long, val bootCount: Int)

/**
 * More than 75 minutes since the last tick (spec section 3), or no tick since this boot.
 * The 75 minutes also absorb the 5-minute alarm grid seen on her phone (docs/device-notes.md).
 */
fun isOverdue(last: TickStamp?, nowElapsedMs: Long, bootCount: Int): Boolean =
    last == null || last.bootCount != bootCount || nowElapsedMs - last.elapsedMs > Config.OVERDUE_TICK_MS

/** One tick (spec 5.2). A tick asked for while one runs is dropped. */
class TickRunner(
    private val location: LocationSource,
    private val env: TickEnv,
    private val factory: FixFactory,
    private val schedule: TickSchedule,
    private val queue: QueueStore,
    private val mode: ModeController,
    private val upload: suspend () -> Unit,
) {
    private val busy = AtomicBoolean(false)

    suspend fun tick(): Boolean {
        if (!busy.compareAndSet(false, true)) return false
        var fix: QueuedFix? = null
        try {
            env.stampTick()
            val sample = attempt { location.current(Config.FIX_TIMEOUT_MS) } ?: attempt { location.lastKnown() }
            val made = factory.make(sample, env.batteryPct(), env.charging(), reportedMode(mode.effective(), env.serviceRunning()))
            // A fix the queue refuses (a full disk) is lost, and counts as no fix; the status still goes.
            fix = made?.takeIf { attempt { queue.addFix(it) } != null }
            upload()
            return true
        } finally {
            // Armed whatever happened above, so a failure never ends the hourly chain.
            try {
                env.armAlarm(schedule.nextDelayMs(fix?.fresh == true, runCatching { env.locationUsable() }.getOrDefault(false)))
            } finally {
                busy.set(false)
            }
        }
    }

    private suspend fun <T> attempt(block: suspend () -> T?): T? =
        try {
            block()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            null
        }
}
