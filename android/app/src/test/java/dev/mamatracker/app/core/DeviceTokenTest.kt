package dev.mamatracker.app.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class DeviceTokenTest {
    @Test
    fun normalizesLikeTheServer() {
        assertEquals("ABCDEFGHJKLMNPQRST23", DeviceToken.normalize(" abcd efgh\tjklm npqr st23 "))
    }

    @Test
    fun plausibleMeansTwentyCharactersOfTheAlphabet() {
        assertTrue(DeviceToken.isPlausible("ABCDEFGHJKLMNPQRST23"))
        assertFalse(DeviceToken.isPlausible("ABCDEFGHJKLMNPQRST2")) // 19
        assertFalse(DeviceToken.isPlausible("ABCDEFGHJKLMNPQRST2O")) // O is not in the alphabet
        assertFalse(DeviceToken.isPlausible("ABCDEFGHJKLMNPQRST21")) // nor is 1
    }
}
