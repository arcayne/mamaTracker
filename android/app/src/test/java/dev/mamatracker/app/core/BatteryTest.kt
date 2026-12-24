package dev.mamatracker.app.core

import org.junit.Assert.assertEquals
import org.junit.Test

/** The battery band and the pace that follows from it (low-battery design 5.1, 5.2). */
class BatteryTest {
    @Test
    fun theBandAtEveryBoundary() {
        assertEquals(BatteryBand.VERY_LOW, batteryBand(0, false))
        assertEquals(BatteryBand.VERY_LOW, batteryBand(10, false))
        assertEquals(BatteryBand.LOW, batteryBand(11, false))
        assertEquals(BatteryBand.LOW, batteryBand(20, false))
        assertEquals(BatteryBand.NORMAL, batteryBand(21, false))
        assertEquals(BatteryBand.NORMAL, batteryBand(100, false))
    }

    @Test
    fun aChargingPhoneIsNormalAtEveryLevel() {
        for (level in listOf(0, 10, 11, 20, 21, 100)) assertEquals("$level", BatteryBand.NORMAL, batteryBand(level, true))
    }

    @Test
    fun aMissingValueIsNeverReadAsLow() {
        for (charging in listOf(false, true, null)) assertEquals("$charging", BatteryBand.NORMAL, batteryBand(null, charging))
        for (level in listOf(0, 10, 11, 20, 21, 100)) assertEquals("$level", BatteryBand.NORMAL, batteryBand(level, null))
    }

    @Test
    fun theCadenceOfEachBand() {
        assertEquals(60 * Config.MINUTE_MS, cadenceMs(BatteryBand.NORMAL))
        assertEquals(15 * Config.MINUTE_MS, cadenceMs(BatteryBand.LOW))
        assertEquals(15 * Config.MINUTE_MS, cadenceMs(BatteryBand.VERY_LOW))
    }

    // The one function that AlarmReceiver and stopLive() arm by.

    @Test
    fun outsideATickTheAlarmIsArmedByTheCadenceOfTheReading() {
        assertEquals(60 * Config.MINUTE_MS, freshCadenceMs { batteryBand(80, false) })
        assertEquals(15 * Config.MINUTE_MS, freshCadenceMs { batteryBand(20, false) })
        assertEquals(15 * Config.MINUTE_MS, freshCadenceMs { batteryBand(10, false) }) // never the 5 minutes of a re-check
        assertEquals(60 * Config.MINUTE_MS, freshCadenceMs { batteryBand(10, true) })
    }

    @Test
    fun aReadingThatFailsCountsAsNormalAndNeverThrows() {
        assertEquals(60 * Config.MINUTE_MS, freshCadenceMs { throw IllegalStateException("no battery service") })
        assertEquals(BatteryBand.NORMAL, bandOrNormal { throw SecurityException("not allowed") })
        assertEquals(BatteryBand.LOW, bandOrNormal { batteryBand(15, false) })
    }
}
