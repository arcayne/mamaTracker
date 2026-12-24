package dev.mamatracker.app.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The battery band and the pace that follows from it (low-battery design 5.1, 5.2). */
class BatteryTest {
    @Test
    fun theBandAtEveryBoundary() {
        assertEquals(BatteryBand.VERY_LOW, batteryBand(0))
        assertEquals(BatteryBand.VERY_LOW, batteryBand(10))
        assertEquals(BatteryBand.LOW, batteryBand(11))
        assertEquals(BatteryBand.LOW, batteryBand(20))
        assertEquals(BatteryBand.NORMAL, batteryBand(21))
        assertEquals(BatteryBand.NORMAL, batteryBand(100))
    }

    // The band takes no charging state: a tick on a charger is paced by its level (TicksTest, AlarmReceiverTest).

    @Test
    fun aMissingLevelIsNeverReadAsLow() {
        assertEquals(BatteryBand.NORMAL, batteryBand(null))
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
        assertEquals(60 * Config.MINUTE_MS, freshCadenceMs { batteryBand(80) })
        assertEquals(15 * Config.MINUTE_MS, freshCadenceMs { batteryBand(20) })
        assertEquals(15 * Config.MINUTE_MS, freshCadenceMs { batteryBand(10) }) // never the 5 minutes of a re-check
    }

    @Test
    fun aReadingThatFailsCountsAsNormalAndNeverThrows() {
        assertEquals(60 * Config.MINUTE_MS, freshCadenceMs { throw IllegalStateException("no battery service") })
        assertEquals(BatteryBand.NORMAL, bandOrNormal { throw SecurityException("not allowed") })
        assertEquals(BatteryBand.LOW, bandOrNormal { batteryBand(15) })
    }

    // The battery's own word on charging (low-battery design 2). The numbers are Android's
    // BATTERY_STATUS_* values; a test in platform/ checks them against Android's own names.

    @Test
    fun chargingAndFullReadAsCharging() {
        assertEquals(true, chargingFromStatus(2))
        assertEquals(true, chargingFromStatus(5))
    }

    @Test
    fun dischargingAndNotChargingReadAsNotCharging() {
        assertEquals(false, chargingFromStatus(3))
        assertEquals(false, chargingFromStatus(4))
    }

    @Test
    fun anUnknownOrMissingStatusSaysNothing() {
        for (status in listOf(null, 1, 0, -1, 6, Int.MIN_VALUE)) assertNull("$status", chargingFromStatus(status))
    }

    // Which of Android's answers is taken (low-battery design 5.1)

    private fun failing(): Int? = throw IllegalStateException("the battery service has gone")

    @Test
    fun theFirstStatusThatSaysSomethingDecidesAndNothingAfterItIsAsked() {
        var asked = 0
        val later = { asked++; 3 }
        assertEquals(true, chargingFrom(listOf({ 2 }, later)) { asked++; false })
        assertEquals(false, chargingFrom(listOf({ 4 }, later)) { asked++; true })
        assertEquals(0, asked)
    }

    @Test
    fun aStatusThatSaysNothingOrCannotBeReadPassesTheQuestionOn() {
        assertEquals(true, chargingFrom(listOf({ 1 }, { 5 })) { false })
        assertEquals(false, chargingFrom(listOf({ null }, { 3 })) { true })
        assertEquals(true, chargingFrom(listOf(::failing, { 2 })) { false })
    }

    @Test
    fun androidsOwnAnswerIsTakenOnlyWhenNoStatusSaysAnything() {
        assertEquals(true, chargingFrom(listOf({ 1 }, { null })) { true })
        assertEquals(false, chargingFrom(listOf(::failing, ::failing)) { false })
        assertEquals(true, chargingFrom(emptyList()) { true })
    }

    @Test
    fun whenNothingCanBeReadChargingIsUnknownAndNothingIsThrown() {
        assertNull(chargingFrom(listOf(::failing, { null })) { throw SecurityException("not allowed") })
    }
}
