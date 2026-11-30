package dev.mamatracker.app.core

const val MARK_MAY_NOTIFY = "may_notify"
const val MARK_SILENT = "silent"

/**
 * What the listener passes on about one notification. Never its title or its text: those stay
 * in the listener and out of `core/` (curation contract: notification content stays on the phone).
 */
data class PostedNotification(
    val pkg: String,
    val ongoing: Boolean,
    val groupSummary: Boolean,
    /** Android lets a listener clear it. */
    val clearable: Boolean,
    /** The same notification was already showing: this post changes it. */
    val update: Boolean,
    val onlyAlertOnce: Boolean,
)

/** The clearing switch and the marks, as the server last answered them. */
data class ClearingRules(val clearing: Boolean = false, val marks: Map<String, String> = emptyMap())

object NotificationRules {
    /**
     * Whether a post counts towards the app's daily total: each time the app asks for attention.
     * Left out: an ongoing notification (a download, a call in progress, a music player), the
     * summary line of a group (its members are counted), and a silent change to a notification
     * that is already showing.
     */
    fun counts(n: PostedNotification): Boolean = !n.ongoing && !n.groupSummary && !(n.update && n.onlyAlertOnce)

    /**
     * Whether to clear it (curation contract, "What the phone gets back", rules 1 and 2).
     * [system] is null when the phone cannot say where the app came from: such an app is left
     * alone unless it is marked silent. A mark this version does not know is read as "leave alone".
     */
    fun clears(n: PostedNotification, rules: ClearingRules, system: Boolean?, self: String): Boolean {
        if (!rules.clearing || !n.clearable || n.pkg == self) return false
        return when (rules.marks[n.pkg]) {
            MARK_SILENT -> true
            null -> system == false
            else -> false
        }
    }
}
