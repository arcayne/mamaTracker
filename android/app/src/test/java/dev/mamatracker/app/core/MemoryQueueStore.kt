package dev.mamatracker.app.core

/** The same rules as the Room store, in memory, for tests of the classes that use a queue. */
class MemoryQueueStore : QueueStore {
    val fixes = linkedMapOf<String, QueuedFix>()
    val events = linkedMapOf<String, QueuedEvent>()

    override suspend fun addFix(fix: QueuedFix) {
        fixes.putIfAbsent(fix.id, fix)
    }

    override suspend fun addEvent(event: QueuedEvent) {
        events.putIfAbsent(event.id, event)
    }

    override suspend fun oldestFixes(limit: Int) =
        fixes.values.sortedWith(compareBy({ it.recordedAtWallMs }, { it.id })).take(limit)

    override suspend fun deleteFixes(ids: Collection<String>) {
        ids.forEach { fixes.remove(it) }
    }

    override suspend fun events() = events.values.sortedWith(compareBy({ it.pressedAtWallMs }, { it.id }))

    override suspend fun markEventsAccepted(ids: Collection<String>) {
        ids.forEach { id -> events[id]?.let { events[id] = it.copy(accepted = true) } }
    }

    override suspend fun deleteEvents(ids: Collection<String>) {
        ids.forEach { events.remove(it) }
    }

    override suspend fun dropExpired(nowWallMs: Long) {
        fixes.values.removeAll { it.recordedAtWallMs < nowWallMs - Config.FIX_RETENTION_MS }
        events.values.removeAll { it.accepted && it.pressedAtWallMs < nowWallMs - Config.SOS_ACCEPTED_KEEP_MS }
    }

    override suspend fun latestEventPressWallMs() = events.values.maxOfOrNull { it.pressedAtWallMs }
}
