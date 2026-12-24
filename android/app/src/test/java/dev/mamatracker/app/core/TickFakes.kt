package dev.mamatracker.app.core

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.delay

class FakeLocation : LocationSource {
    var current: LocationSample? = null
    var last: LocationSample? = null
    var currentThrows = false
    var lastThrows = false
    var gate: CompletableDeferred<Unit>? = null
    /** How long the last-known location takes to come. */
    var lastTakesMs = 0L
    var currentAsked = 0

    override suspend fun current(timeoutMs: Long): LocationSample? {
        currentAsked++
        gate?.await()
        if (currentThrows) throw IllegalStateException("no provider")
        return current
    }

    override suspend fun lastKnown(): LocationSample? {
        delay(lastTakesMs)
        if (lastThrows) throw IllegalStateException("no provider")
        return last
    }
}

class FakeTickEnv : TickEnv {
    val armed = mutableListOf<Long>()
    var stamps = 0
    var usable = true
    var running = true
    /** Asked at each reading, so a test can give another answer the second time, or throw. */
    var level: () -> Int? = { 77 }
    var onCharge: Boolean? = false

    override fun batteryPct() = level()
    override fun charging() = onCharge
    override fun locationUsable() = usable
    override fun armAlarm(delayMs: Long) { armed += delayMs }
    override fun stampTick() { stamps++ }
    override fun serviceRunning() = running
}
