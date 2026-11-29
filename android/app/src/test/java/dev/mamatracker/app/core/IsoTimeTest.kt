package dev.mamatracker.app.core

import org.junit.Assert.assertEquals
import org.junit.Test

class IsoTimeTest {
    @Test
    fun formatsUtcWithMillisAndZ() {
        assertEquals("2027-01-15T08:00:00.000Z", IsoTime.format(1_800_000_000_000L))
        assertEquals("1970-01-01T00:00:00.005Z", IsoTime.format(5L))
    }

    @Test
    fun ignoresThePhoneTimeZone() {
        val saved = java.util.TimeZone.getDefault()
        try {
            java.util.TimeZone.setDefault(java.util.TimeZone.getTimeZone("Europe/Madrid"))
            assertEquals("1970-01-01T00:00:00.005Z", IsoTime.format(5L))
        } finally {
            java.util.TimeZone.setDefault(saved)
        }
    }
}
