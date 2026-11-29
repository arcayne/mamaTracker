package dev.mamatracker.app.core

/**
 * The two clocks. Wall time can be wrong or jump; elapsed time is monotonic since boot and is
 * what every deadline and every location age uses (spec 5.2, 5.3).
 */
interface Clocks {
    fun wallMs(): Long
    fun elapsedNanos(): Long
    fun elapsedMs(): Long = elapsedNanos() / 1_000_000L
}
