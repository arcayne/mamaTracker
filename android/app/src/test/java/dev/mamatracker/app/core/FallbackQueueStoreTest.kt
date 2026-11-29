package dev.mamatracker.app.core

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** A store on a full disk: reads work, writes throw while [full] is true. Empty writes never reach Room. */
class BrokenDisk(val inner: MemoryQueueStore = MemoryQueueStore()) : QueueStore by inner {
    var full = true

    private fun check(ids: Collection<String> = listOf("any")) {
        if (full && ids.isNotEmpty()) throw IllegalStateException("database or disk is full")
    }

    override suspend fun addFix(fix: QueuedFix) = check().also { inner.addFix(fix) }
    override suspend fun addEvent(event: QueuedEvent) = check().also { inner.addEvent(event) }
    override suspend fun deleteFixes(ids: Collection<String>) = check(ids).also { inner.deleteFixes(ids) }
    override suspend fun markEventsAccepted(ids: Collection<String>) = check(ids).also { inner.markEventsAccepted(ids) }
    override suspend fun deleteEvents(ids: Collection<String>) = check(ids).also { inner.deleteEvents(ids) }
    override suspend fun dropExpired(nowWallMs: Long) = check().also { inner.dropExpired(nowWallMs) }
}

class FallbackQueueStoreTest {
    private val disk = BrokenDisk()
    private val store = FallbackQueueStore(disk)
    private val now = 1_800_000_000_000L

    @Test
    fun anEventTheDiskRefusesIsKeptInMemory() = runTest {
        store.addEvent(QueuedEvent("e1", now))
        assertEquals(listOf("e1"), store.events().map { it.id })
        assertEquals(now, store.latestEventPressWallMs())
        assertTrue(disk.inner.events.isEmpty())
    }

    @Test
    fun itIsWrittenToTheDiskOnceTheDiskTakesItAgain() = runTest {
        store.addEvent(QueuedEvent("e1", now))
        store.markEventsAccepted(listOf("e1"))
        disk.full = false
        assertEquals(listOf("e1"), store.events().map { it.id }) // not twice
        assertTrue(disk.inner.events.getValue("e1").accepted)
        disk.full = true
        store.deleteEvents(listOf("e1")) // the disk refuses: it stays there and is sent again
        assertEquals(listOf("e1"), store.events().map { it.id })
    }

    @Test
    fun eventsInMemoryAndOnDiskComeTogetherOldestFirst() = runTest {
        disk.full = false
        store.addEvent(QueuedEvent("e2", now))
        disk.full = true
        store.addEvent(QueuedEvent("e1", now - 10))
        store.addEvent(QueuedEvent("e3", now + 10))
        assertEquals(listOf("e1", "e2", "e3"), store.events().map { it.id })
        assertEquals(now + 10, store.latestEventPressWallMs())
    }

    @Test
    fun aConfirmedEventLeavesMemory() = runTest {
        store.addEvent(QueuedEvent("e1", now))
        store.deleteEvents(listOf("e1"))
        assertTrue(store.events().isEmpty())
        assertNull(store.latestEventPressWallMs())
    }

    @Test
    fun housekeepingTheDiskRefusesDoesNotThrow() = runTest {
        store.addEvent(QueuedEvent("old", now - Config.SOS_ACCEPTED_KEEP_MS - 1))
        store.markEventsAccepted(listOf("old"))
        store.addEvent(QueuedEvent("unaccepted", now - Config.SOS_ACCEPTED_KEEP_MS - 1))
        store.dropExpired(now)
        assertEquals(listOf("unaccepted"), store.events().map { it.id }) // the same rule as the disk's
    }

    @Test
    fun aFixTheDiskRefusesStillThrowsForTheCaller() = runTest {
        val thrown = runCatching { store.addFix(QueuedFix("f1", now, now, 41.0, 2.0, 10.0, "fused", true, 80, false, "normal")) }.exceptionOrNull()
        assertTrue(thrown is IllegalStateException)
        assertFalse(disk.inner.fixes.containsKey("f1"))
    }
}
