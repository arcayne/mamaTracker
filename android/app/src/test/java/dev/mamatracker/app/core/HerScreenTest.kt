package dev.mamatracker.app.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class HerScreenTest {
    private val now = 1_800_000_000_000L
    private val fine = PhoneState(locationEnabled = true, permission = "always", precise = true, tokenRejected = false)

    @Test
    fun allWell() {
        assertEquals(HerStatus.ALL_WELL, HerScreen.status(now, null, fine))
    }

    @Test
    fun eachProblemAsksHerToCall() {
        for (s in listOf(
            fine.copy(locationEnabled = false),
            fine.copy(permission = "while_in_use"),
            fine.copy(permission = "denied"),
            fine.copy(precise = false),
            fine.copy(tokenRejected = true),
        )) {
            assertEquals(s.toString(), HerStatus.CALL_FAMILY, HerScreen.status(now, null, s))
        }
    }

    @Test
    fun theSosMessageWinsForThirtyMinutesAfterTheLatestPress() {
        val broken = fine.copy(locationEnabled = false)
        val press = now - 30 * Config.MINUTE_MS + 1
        assertEquals(HerStatus.SOS_SENT, HerScreen.status(now, press, broken))
        assertEquals(HerStatus.CALL_FAMILY, HerScreen.status(now + 1, press, broken))
        assertEquals(HerStatus.ALL_WELL, HerScreen.status(now + 1, press, fine))
    }

    @Test
    fun theButtonRestsForSixtySeconds() {
        assertTrue(HerScreen.sosButtonEnabled(now, null))
        assertFalse(HerScreen.sosButtonEnabled(now, now))
        assertFalse(HerScreen.sosButtonEnabled(now + 59_999, now))
        assertTrue(HerScreen.sosButtonEnabled(now + 60_000, now))
    }

    @Test
    fun aClockSetBackStillCountsTheLatestPress() {
        assertEquals(HerStatus.SOS_SENT, HerScreen.status(now, now + 10 * Config.MINUTE_MS, fine))
        assertEquals(HerStatus.ALL_WELL, HerScreen.status(now, now + 30 * Config.MINUTE_MS, fine))
        assertFalse(HerScreen.sosButtonEnabled(now, now + 30_000))
        assertTrue(HerScreen.sosButtonEnabled(now, now + 60_000))
    }
}
