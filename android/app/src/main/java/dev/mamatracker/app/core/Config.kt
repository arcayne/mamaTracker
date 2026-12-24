package dev.mamatracker.app.core

/** The phone's defaults (spec section 3). The backend has its own copy in `_shared/constants.ts`. */
object Config {
    const val MINUTE_MS = 60_000L
    const val HOUR_MS = 60 * MINUTE_MS

    const val NORMAL_INTERVAL_MS = 60 * MINUTE_MS
    const val RETRY_INTERVAL_MS = 15 * MINUTE_MS
    const val LIVE_INTERVAL_MS = 1 * MINUTE_MS
    const val OVERDUE_TICK_MS = 75 * MINUTE_MS
    const val WATCHDOG_INTERVAL_MIN = 15L

    const val FIX_TIMEOUT_MS = 30_000L
    const val TICK_WAKE_LOCK_MS = 45_000L
    /**
     * A tick plus its upload, released as soon as done: 30 s of location, then a wait of at most two
     * upload cycles (the one in progress, then the caller's own) of up to 2 minutes each. That is
     * 4.5 minutes; the rest covers the push-token lookup (at most 10 s, cached after the first).
     */
    const val UPLOAD_WAKE_LOCK_MS = 5 * MINUTE_MS
    const val FRESH_MAX_AGE_MS = 2 * MINUTE_MS

    const val SOS_HOLD_PRESS_MS = 1_500L
    const val SOS_REARM_MS = 60_000L
    const val SOS_MESSAGE_MS = 30 * MINUTE_MS
    const val SOS_HOLD_MAX_MS = 2 * HOUR_MS
    const val SOS_RETRY_MS = 30_000L
    const val SOS_ACCEPTED_KEEP_MS = 24 * HOUR_MS

    const val HTTP_TIMEOUT_MS = 30_000
    /** The longest one request can take: the connect timeout, then the read timeout. */
    const val REQUEST_MAX_MS = 2L * HTTP_TIMEOUT_MS
    /** An upload cycle starts no new request after this, so it ends within this plus [REQUEST_MAX_MS]. */
    const val CYCLE_NEW_REQUEST_MS = 1 * MINUTE_MS
    const val FIXES_PER_REQUEST = 200
    const val FIX_RETENTION_MS = 30 * 24 * HOUR_MS

    const val ADMIN_HOLD_MS = 5_000L

    // Low battery (low-battery design 3, in docs/superpowers/specs/2026-12-24-low-battery-design.md). The backend
    // keeps the thresholds of its alert in SQL. The 10% is in both places, and nothing breaks if the two drift.
    /** At this level or below, and not charging: a tick every [LOW_INTERVAL_MS]. */
    const val LOW_BATTERY_PCT = 20
    const val LOW_INTERVAL_MS = 15 * MINUTE_MS
    const val LOW_OVERDUE_TICK_MS = 20 * MINUTE_MS
    /** At this level or below, and not charging: one re-check, [RECHECK_DELAY_MS] after the tick that read it. */
    const val VERY_LOW_BATTERY_PCT = 10
    const val RECHECK_DELAY_MS = 5 * MINUTE_MS

    // The switch-off announcement (low-battery design 3, 5.4).
    /** How long every status carries the flag after Android has announced that the phone is switching off. */
    const val SWITCH_OFF_MARKER_MS = 2 * MINUTE_MS
    /** The power-off waits this long at most for the last request, the time for the location included. */
    const val SWITCH_OFF_WAIT_MS = 5_000L
    const val SWITCH_OFF_LOCATION_MS = 1_000L
    /** Only a backstop: the lock is released when the wait ends. */
    const val SWITCH_OFF_WAKE_LOCK_MS = 10_000L
    /**
     * The highest an ordinary app can ask for. Android calls receivers of a higher priority first and waits
     * for them, so a slow one in another app could use up the time (low-battery design 5.4).
     */
    const val SWITCH_OFF_PRIORITY = 999

    // Curation (docs/curation/contract.md).
    /** The installed apps are looked at no more often than this, unless an app has just been installed. */
    const val APPS_CHECK_MS = 15 * MINUTE_MS
    /** A list of apps whose request never came back goes again with the next check-in, this many times. */
    const val APPS_QUICK_RETRIES = 3
    /** An unchanged list of apps is sent again after this: the contract asks for one a day. */
    const val APPS_RESEND_MS = 20 * HOUR_MS
    /** The server ignores a longer list (`MAX_APPS` in `_shared/constants.ts`). */
    const val MAX_APPS = 2000
    /** Access granted but the listener not bound: said to be unknown for this long, then reported as lost. */
    const val LISTENER_GRACE_MS = 10 * MINUTE_MS
    /** Between asking for Do Not Disturb back and reading whether it came back. */
    const val DND_SETTLE_MS = 500L
    /** Reading the names of the apps for a list may take this long. The rest go without a name. */
    const val LABELS_BUDGET_MS = 2_000L
    /**
     * The check-in waits this long for the curation block, then goes without it. It bounds the
     * waiting only: the reads inside cannot be interrupted, which is why [LABELS_BUDGET_MS] exists.
     */
    const val CURATION_BLOCK_MS = 5_000L
}
