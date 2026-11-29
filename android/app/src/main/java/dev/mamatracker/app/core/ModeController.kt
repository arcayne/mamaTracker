package dev.mamatracker.app.core

import java.util.concurrent.CopyOnWriteArrayList

enum class Mode(val wire: String) { NORMAL("normal"), LIVE("live") }

/**
 * The phone's single source of truth for the ping rate (spec 5.3).
 *
 * Rule 1, the local SOS hold: while an SOS event is unconfirmed and its latest press is less than
 * two hours old, the mode is LIVE with no deadline and server instructions are ignored.
 * Rule 2: otherwise the latest server instruction applies, held as a monotonic deadline.
 * Rule 3: when that deadline passes, the mode is NORMAL without any network.
 *
 * For a press made in this process, the hold counts from the press on the monotonic clock, so a
 * wall clock correction neither ends it early nor stretches it. Nothing here is saved to disk:
 * after a restart the caller passes the latest stored press time to [setUnconfirmed], and the
 * hold counts from that wall-clock time, so it covers only what is left of its two hours.
 */
class ModeController(private val clocks: Clocks) {
    private var liveDeadlineElapsedMs: Long? = null
    private var latestUnconfirmedPressWallMs: Long? = null
    /** When the latest press in this process happened, on the monotonic clock. */
    private var holdAnchorElapsedMs: Long? = null
    /** The value of [latestUnconfirmedPressWallMs] that [holdAnchorElapsedMs] belongs to. */
    private var holdAnchorPressWallMs: Long? = null
    private val listeners = CopyOnWriteArrayList<() -> Unit>()

    fun addListener(listener: () -> Unit) {
        listeners += listener
    }

    fun removeListener(listener: () -> Unit) {
        listeners -= listener
    }

    @Synchronized
    fun effective(): Mode {
        if (holdActive()) return Mode.LIVE
        val deadline = liveDeadlineElapsedMs ?: return Mode.NORMAL
        if (clocks.elapsedMs() < deadline) return Mode.LIVE
        liveDeadlineElapsedMs = null
        return Mode.NORMAL
    }

    /**
     * Two hours from the latest press on the monotonic clock when the press was made in this process.
     * Otherwise (after a restart) from the stored wall-clock press time: a wall clock set back makes
     * the press look in the future, and that still counts, within two hours.
     */
    @Synchronized
    fun holdActive(): Boolean {
        val press = latestUnconfirmedPressWallMs ?: return false
        val anchor = holdAnchorElapsedMs
        if (anchor != null && holdAnchorPressWallMs == press) return clocks.elapsedMs() - anchor < Config.SOS_HOLD_MAX_MS
        val since = clocks.wallMs() - press
        return since > -Config.SOS_HOLD_MAX_MS && since < Config.SOS_HOLD_MAX_MS
    }

    @Synchronized
    fun hasUnconfirmed(): Boolean = latestUnconfirmedPressWallMs != null

    /** Milliseconds left of a server live session, or null when there is none. */
    @Synchronized
    fun liveRemainingMs(): Long? {
        val deadline = liveDeadlineElapsedMs ?: return null
        return (deadline - clocks.elapsedMs()).takeIf { it > 0 }
    }

    /** She completed a press. A deadline from before the press is dropped: after an unconfirmed hold the mode is NORMAL. */
    fun onSosPressed(pressWallMs: Long) {
        synchronized(this) {
            latestUnconfirmedPressWallMs = maxOf(pressWallMs, latestUnconfirmedPressWallMs ?: Long.MIN_VALUE)
            // Set on every press, even when an older but larger wall value was kept above, so the hold
            // runs two hours from the latest real press.
            holdAnchorElapsedMs = clocks.elapsedMs()
            holdAnchorPressWallMs = latestUnconfirmedPressWallMs
            liveDeadlineElapsedMs = null
        }
        notifyListeners()
    }

    /** The latest press among the events still queued, or null when the queue holds none. */
    fun setUnconfirmed(latestPressWallMs: Long?) {
        val changed = synchronized(this) {
            val was = latestUnconfirmedPressWallMs
            latestUnconfirmedPressWallMs = latestPressWallMs
            if (latestPressWallMs != holdAnchorPressWallMs) { // confirmed, or another press is now the latest
                holdAnchorElapsedMs = null
                holdAnchorPressWallMs = null
            }
            was != latestPressWallMs
        }
        if (changed) notifyListeners()
    }

    /** `mode` and `live_remaining_s` from an `ingest` response. Ignored while a hold is in force. */
    fun onServerMode(mode: String, liveRemainingS: Long) {
        synchronized(this) {
            if (holdActive()) return
            liveDeadlineElapsedMs =
                if (mode == Mode.LIVE.wire && liveRemainingS > 0) clocks.elapsedMs() + liveRemainingS * 1000L else null
        }
        notifyListeners()
    }

    private fun notifyListeners() {
        for (l in listeners) l()
    }
}
