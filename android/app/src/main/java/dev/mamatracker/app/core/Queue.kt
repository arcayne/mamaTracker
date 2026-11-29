package dev.mamatracker.app.core

/** A fix waiting for the server (spec 5.2, "Fix fields"). Times are wall-clock epoch milliseconds. */
data class QueuedFix(
    val id: String,
    val recordedAtWallMs: Long,
    val locationTimeWallMs: Long,
    val lat: Double,
    val lon: Double,
    val accuracyM: Double?,
    val provider: String?,
    val fresh: Boolean,
    val batteryPct: Int?,
    val charging: Boolean?,
    val mode: String,
)

/** An SOS event not yet confirmed. `accepted` means the server has stored it. */
data class QueuedEvent(
    val id: String,
    val pressedAtWallMs: Long,
    val lat: Double? = null,
    val lon: Double? = null,
    val accuracyM: Double? = null,
    val locationTimeWallMs: Long? = null,
    val accepted: Boolean = false,
)

interface QueueStore {
    suspend fun addFix(fix: QueuedFix)
    suspend fun addEvent(event: QueuedEvent)

    /** Oldest first, by the time the fix was recorded. */
    suspend fun oldestFixes(limit: Int): List<QueuedFix>
    suspend fun deleteFixes(ids: Collection<String>)

    /** Every event still queued, oldest press first. All of them are unconfirmed. */
    suspend fun events(): List<QueuedEvent>
    suspend fun markEventsAccepted(ids: Collection<String>)

    /** Only for events the server has confirmed (spec 5.5). */
    suspend fun deleteEvents(ids: Collection<String>)

    /**
     * Drops fixes recorded more than 30 days ago, and accepted events pressed more than 24 hours ago.
     * An event the server never accepted is kept without limit.
     */
    suspend fun dropExpired(nowWallMs: Long)
    suspend fun latestEventPressWallMs(): Long?
}
