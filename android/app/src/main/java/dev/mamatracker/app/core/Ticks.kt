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

    /** The newest fix made since the app started, whether or not it is still queued (low-battery design 5.4). */
    @Volatile
    var newest: QueuedFix? = null
        private set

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
        ).also { newest = it }
    }
}

/**
 * One 15-minute retry after a tick with no fresh fix, then back to 60 whatever happens (spec 5.2).
 *
 * While the battery is low, 15 minutes whatever the fix, and once per run-down 5 minutes instead: the
 * re-check, which gives the server a second reading without waiting a full interval (low-battery
 * design 5.2, 5.3). Both flags are held in memory. After a restart one extra re-check may happen,
 * which is harmless.
 */
class TickSchedule {
    /** The tick that comes next is a retry, or comes as soon as one because the battery is low. */
    private var lastWasRetry = false
    /** A re-check has been made since the band was last NORMAL. */
    private var reChecked = false

    @Synchronized
    fun nextDelayMs(gotFreshFix: Boolean, locationUsable: Boolean, band: BatteryBand): Long {
        if (band != BatteryBand.NORMAL) {
            lastWasRetry = true // so the first NORMAL tick after this one arms an hour, whatever it finds
            if (band == BatteryBand.VERY_LOW && !reChecked) {
                reChecked = true
                return Config.RECHECK_DELAY_MS
            }
            return cadenceMs(band)
        }
        reChecked = false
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
 *
 * While the battery is low, more than 20 minutes (low-battery design 5.2). These do not absorb the
 * grid: the watchdog then sometimes runs a tick just before its alarm, and that tick re-arms it.
 */
fun isOverdue(last: TickStamp?, nowElapsedMs: Long, bootCount: Int, band: BatteryBand): Boolean {
    val limitMs = if (band == BatteryBand.NORMAL) Config.OVERDUE_TICK_MS else Config.LOW_OVERDUE_TICK_MS
    return last == null || last.bootCount != bootCount || nowElapsedMs - last.elapsedMs > limitMs
}

/**
 * [isOverdue] by the battery as it is now, for the watchdog, which reads it at every run (low-battery
 * design 5.2). A reading that fails counts as NORMAL and never stops the watchdog.
 */
fun isOverdueNow(last: TickStamp?, nowElapsedMs: Long, bootCount: Int, read: () -> BatteryBand): Boolean =
    isOverdue(last, nowElapsedMs, bootCount, bandOrNormal(read))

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
        var band: BatteryBand? = null
        try {
            env.stampTick()
            val sample = attempt { location.current(Config.FIX_TIMEOUT_MS) } ?: attempt { location.lastKnown() }
            // Read once: the fix and the next alarm go by the same reading.
            val level = env.batteryPct()
            val charging = env.charging()
            band = batteryBand(level, charging)
            val made = factory.make(sample, level, charging, reportedMode(mode.effective(), env.serviceRunning()))
            // A fix the queue refuses (a full disk) is lost, and counts as no fix; the status still goes.
            fix = made?.takeIf { attempt { queue.addFix(it) } != null }
            upload()
            return true
        } finally {
            // Armed whatever happened above, so a failure never ends the hourly chain. A tick cut short
            // before its reading takes one here.
            try {
                val usable = runCatching { env.locationUsable() }.getOrDefault(false)
                val used = band ?: bandOrNormal { batteryBand(env.batteryPct(), env.charging()) }
                env.armAlarm(schedule.nextDelayMs(fix?.fresh == true, usable, used))
            } finally {
                busy.set(false)
            }
        }
    }
}

/** For a step that may fail without stopping the ones after it: null when it throws. */
internal suspend fun <T> attempt(block: suspend () -> T?): T? =
    try {
        block()
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        null
    }
