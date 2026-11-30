package dev.mamatracker.app.core

import org.junit.Assert.assertEquals
import org.junit.Test
import java.time.ZoneId

class NotificationCountsTest {
    private val store = MemoryKeyValueStore()
    private val madrid = ZoneId.of("Europe/Madrid")
    private fun counts() = NotificationCounts(store) { madrid }
    /** 2026-12-01 12:00 in Madrid. */
    private val noon = 1_796_122_800_000L
    private val day = 24 * Config.HOUR_MS

    @Test
    fun totalsRunPerAppAndDay() {
        val c = counts()
        repeat(3) { c.add("com.example.chat", noon) }
        c.add("com.example.game", noon)
        assertEquals(
            listOf(CountDto("com.example.chat", "2026-12-01", 3), CountDto("com.example.game", "2026-12-01", 1)),
            c.rows(noon),
        )
    }

    @Test
    fun theDayIsThePhonesLocalDay() {
        val c = counts()
        c.add("com.example.chat", noon + 11 * Config.HOUR_MS + 30 * Config.MINUTE_MS) // 23:30 in Madrid, 22:30 UTC
        c.add("com.example.chat", noon + 12 * Config.HOUR_MS + 30 * Config.MINUTE_MS) // 00:30 in Madrid, 23:30 UTC
        assertEquals(
            listOf(CountDto("com.example.chat", "2026-12-01", 1), CountDto("com.example.chat", "2026-12-02", 1)),
            c.rows(noon + 13 * Config.HOUR_MS),
        )
    }

    @Test
    fun yesterdayIsStillSentAndTheDayBeforeIsDropped() {
        val c = counts()
        c.add("com.example.chat", noon)
        c.add("com.example.chat", noon + day)
        assertEquals(2, c.rows(noon + day).size)
        assertEquals(listOf(CountDto("com.example.chat", "2026-12-02", 1)), c.rows(noon + 2 * day))
        assertEquals(emptyList<CountDto>(), c.rows(noon + 3 * day))
    }

    @Test
    fun totalsSurviveARestart() {
        counts().add("com.example.chat", noon)
        val again = counts()
        again.add("com.example.chat", noon)
        assertEquals(listOf(CountDto("com.example.chat", "2026-12-01", 2)), again.rows(noon))
    }

    @Test
    fun anUnreadableStoreStartsAgain() {
        store.put("counts", "not json")
        val c = counts()
        c.add("com.example.chat", noon)
        assertEquals(listOf(CountDto("com.example.chat", "2026-12-01", 1)), c.rows(noon))
    }

    @Test
    fun readingTheTotalsWritesNothingWhenNoDayHasPassed() {
        val c = counts()
        c.add("com.example.chat", noon)
        val writes = store.writes
        c.rows(noon)
        assertEquals(writes, store.writes)
    }
}
