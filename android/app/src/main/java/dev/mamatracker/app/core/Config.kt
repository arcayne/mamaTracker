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
}
