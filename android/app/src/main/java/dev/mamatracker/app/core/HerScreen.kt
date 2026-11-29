package dev.mamatracker.app.core

enum class HerStatus { ALL_WELL, SOS_SENT, CALL_FAMILY }

data class PhoneState(
    val locationEnabled: Boolean,
    val permission: String,
    val precise: Boolean,
    val tokenRejected: Boolean,
)

/**
 * Her screen never reports progress or failure (spec 5.5). Only the status line text changes:
 * the one SOS message for 30 minutes after the latest press, else "please call the family"
 * when tracking cannot work, else "tracking is on".
 */
object HerScreen {
    fun status(nowWallMs: Long, latestPressWallMs: Long?, state: PhoneState): HerStatus = when {
        within(nowWallMs, latestPressWallMs, Config.SOS_MESSAGE_MS) -> HerStatus.SOS_SENT
        !state.locationEnabled || state.permission != "always" || !state.precise || state.tokenRejected -> HerStatus.CALL_FAMILY
        else -> HerStatus.ALL_WELL
    }

    fun sosButtonEnabled(nowWallMs: Long, latestPressWallMs: Long?): Boolean =
        !within(nowWallMs, latestPressWallMs, Config.SOS_REARM_MS)

    /** A wall clock set back puts the press in the future: that counts as within, for the same span. */
    private fun within(now: Long, press: Long?, span: Long): Boolean {
        if (press == null) return false
        val since = now - press
        return since > -span && since < span
    }
}
