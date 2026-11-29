package dev.mamatracker.app.core

class FakeClocks(var wall: Long = 1_800_000_000_000L, var elapsedNs: Long = 5_000_000_000_000L) : Clocks {
    override fun wallMs() = wall
    override fun elapsedNanos() = elapsedNs
    fun advance(ms: Long) {
        wall += ms
        elapsedNs += ms * 1_000_000L
    }
}
