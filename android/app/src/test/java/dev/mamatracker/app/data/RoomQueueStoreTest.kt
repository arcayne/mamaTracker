package dev.mamatracker.app.data

import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import dev.mamatracker.app.core.Config
import dev.mamatracker.app.core.QueuedEvent
import dev.mamatracker.app.core.QueuedFix
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config as RoboConfig

@RunWith(AndroidJUnit4::class)
@RoboConfig(sdk = [34])
class RoomQueueStoreTest {
    private val db = Room.inMemoryDatabaseBuilder(ApplicationProvider.getApplicationContext<Context>(), QueueDatabase::class.java)
        .allowMainThreadQueries()
        .build()
    private val store = RoomQueueStore(db.dao())
    private val now = 1_800_000_000_000L

    private fun fix(id: String, recordedAt: Long) =
        QueuedFix(id, recordedAt, recordedAt - 1000, 41.0, 2.0, 12.5, "fused", true, 80, false, "normal")

    @After
    fun close() = db.close()

    @Test
    fun fixesComeBackOldestFirstAndInBatches() = runTest {
        store.addFix(fix("c", now - 1))
        store.addFix(fix("a", now - 3))
        store.addFix(fix("b", now - 2))
        assertEquals(listOf("a", "b"), store.oldestFixes(2).map { it.id })
        assertEquals(fix("a", now - 3), store.oldestFixes(1).single()) // every field survives the round trip
        store.deleteFixes(listOf("a", "b"))
        assertEquals(listOf("c"), store.oldestFixes(10).map { it.id })
    }

    @Test
    fun nullFieldsSurviveTheRoundTrip() = runTest {
        val bare = QueuedFix("n", now, now - 1000, 41.0, 2.0, null, null, false, null, null, "normal")
        store.addFix(bare)
        assertEquals(bare, store.oldestFixes(1).single())
        val ev = QueuedEvent("x", now) // an SOS pressed before any fix: no location at all
        store.addEvent(ev)
        assertEquals(ev, store.events().single())
    }

    @Test
    fun aRepeatedIdIsIgnored() = runTest {
        store.addFix(fix("a", now))
        store.addFix(fix("a", now - 5))
        assertEquals(now, store.oldestFixes(10).single().recordedAtWallMs)
    }

    @Test
    fun fixesOlderThanThirtyDaysAreDropped() = runTest {
        store.addFix(fix("old", now - Config.FIX_RETENTION_MS - 1))
        store.addFix(fix("kept", now - Config.FIX_RETENTION_MS))
        store.dropExpired(now)
        assertEquals(listOf("kept"), store.oldestFixes(10).map { it.id })
    }

    @Test
    fun anEventLeavesOnlyByConfirmationOrTwentyFourHoursAfterAnAcceptedPress() = runTest {
        val old = now - Config.SOS_ACCEPTED_KEEP_MS - 1
        store.addEvent(QueuedEvent("never-accepted", old))
        store.addEvent(QueuedEvent("accepted-old", old))
        store.addEvent(QueuedEvent("accepted-new", now - 1000, 41.0, 2.0, 10.0, now - 2000))
        store.markEventsAccepted(listOf("accepted-old", "accepted-new"))
        store.dropExpired(now)
        assertEquals(listOf("never-accepted", "accepted-new"), store.events().map { it.id })
        assertTrue(store.events().last().accepted)
        assertEquals(41.0, store.events().last().lat!!, 0.0)

        store.deleteEvents(listOf("accepted-new"))
        assertEquals(old, store.latestEventPressWallMs())
        store.deleteEvents(listOf("never-accepted"))
        assertNull(store.latestEventPressWallMs())
    }
}
