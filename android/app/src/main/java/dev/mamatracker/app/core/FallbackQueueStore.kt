package dev.mamatracker.app.core

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * The queue the app uses: the Room store, plus a fallback for an SOS press the store cannot take
 * (a full disk). Such an event is kept in memory, sent and resent like any stored one, and written
 * to the store as soon as it takes it. Until then a process death loses it.
 *
 * Housekeeping writes the store refuses (dropping expired rows, marking or deleting events) are
 * skipped, so a full disk never stops a cycle before its requests: those events stay queued and are
 * sent again, and the server takes them again by id. A fix the store refuses still throws, for the
 * caller to handle.
 */
class FallbackQueueStore(private val store: QueueStore) : QueueStore {
    private val lock = Mutex()
    private val unsaved = linkedMapOf<String, QueuedEvent>()

    override suspend fun addFix(fix: QueuedFix) = store.addFix(fix)

    override suspend fun addEvent(event: QueuedEvent) {
        if (!saved { store.addEvent(event) }) lock.withLock { unsaved.putIfAbsent(event.id, event) }
    }

    override suspend fun oldestFixes(limit: Int) = store.oldestFixes(limit)

    override suspend fun deleteFixes(ids: Collection<String>) = store.deleteFixes(ids)

    override suspend fun events(): List<QueuedEvent> {
        val kept = lock.withLock {
            for (e in unsaved.values.toList()) if (saved { store.addEvent(e) }) unsaved.remove(e.id)
            unsaved.values.toList()
        }
        val stored = store.events()
        val storedIds = stored.map { it.id }.toSet()
        return (stored + kept.filter { it.id !in storedIds }).sortedBy { it.pressedAtWallMs }
    }

    override suspend fun markEventsAccepted(ids: Collection<String>) {
        lock.withLock { ids.forEach { id -> unsaved[id]?.let { unsaved[id] = it.copy(accepted = true) } } }
        saved { store.markEventsAccepted(ids) }
    }

    override suspend fun deleteEvents(ids: Collection<String>) {
        lock.withLock { ids.forEach { unsaved.remove(it) } }
        saved { store.deleteEvents(ids) }
    }

    override suspend fun dropExpired(nowWallMs: Long) {
        lock.withLock {
            unsaved.values.removeAll { it.accepted && it.pressedAtWallMs < nowWallMs - Config.SOS_ACCEPTED_KEEP_MS }
        }
        saved { store.dropExpired(nowWallMs) }
    }

    override suspend fun latestEventPressWallMs(): Long? {
        val kept = lock.withLock { unsaved.values.maxOfOrNull { it.pressedAtWallMs } }
        return listOfNotNull(store.latestEventPressWallMs(), kept).maxOrNull()
    }

    /** False when the store refused the write. */
    private suspend fun saved(write: suspend () -> Unit): Boolean =
        try {
            write()
            true
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            false
        }
}
