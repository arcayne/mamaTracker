package dev.mamatracker.app.platform

import android.content.Context
import android.content.Intent
import android.os.BatteryManager
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import dev.mamatracker.app.core.chargingFromStatus
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf

/** Where the app reads "charging" from (low-battery design 2). */
@RunWith(AndroidJUnit4::class)
class ChargingTest {
    private val context = ApplicationProvider.getApplicationContext<Context>()
    private val battery = shadowOf(context.getSystemService(BatteryManager::class.java))

    private fun property(status: Int) = battery.setIntProperty(BatteryManager.BATTERY_PROPERTY_STATUS, status)

    private fun broadcast(status: Int) =
        context.sendStickyBroadcast(Intent(Intent.ACTION_BATTERY_CHANGED).putExtra(BatteryManager.EXTRA_STATUS, status))

    @Test
    fun theNumbersInCoreAreAndroids() {
        assertEquals(true, chargingFromStatus(BatteryManager.BATTERY_STATUS_CHARGING))
        assertEquals(true, chargingFromStatus(BatteryManager.BATTERY_STATUS_FULL))
        assertEquals(false, chargingFromStatus(BatteryManager.BATTERY_STATUS_DISCHARGING))
        assertEquals(false, chargingFromStatus(BatteryManager.BATTERY_STATUS_NOT_CHARGING))
        assertNull(chargingFromStatus(BatteryManager.BATTERY_STATUS_UNKNOWN))
    }

    @Test
    fun aChargerJustConnectedReadsAsChargingBeforeAndroidsOwnFlagFollows() {
        battery.setIsCharging(false) // Android 14 keeps this false until the level has risen, and then some
        property(BatteryManager.BATTERY_STATUS_CHARGING)
        assertEquals(true, chargingNow(context))
    }

    @Test
    fun aChargerJustTakenAwayReadsAsNotCharging() {
        battery.setIsCharging(true)
        property(BatteryManager.BATTERY_STATUS_DISCHARGING)
        assertEquals(false, chargingNow(context))
    }

    @Test
    fun aBatteryOnTheChargerThatTakesNoChargeIsNotCharging() {
        battery.setIsCharging(true)
        property(BatteryManager.BATTERY_STATUS_NOT_CHARGING)
        assertEquals(false, chargingNow(context))
    }

    @Test
    fun whenThePropertySaysNothingTheLastBatteryBroadcastIsAsked() {
        battery.setIsCharging(false)
        broadcast(BatteryManager.BATTERY_STATUS_CHARGING)
        assertEquals(true, chargingNow(context)) // the property was never set
        property(BatteryManager.BATTERY_STATUS_UNKNOWN)
        assertEquals(true, chargingNow(context))
        battery.setIsCharging(true)
        broadcast(BatteryManager.BATTERY_STATUS_DISCHARGING)
        assertEquals(false, chargingNow(context))
    }

    @Test
    fun thePropertyWinsOverTheBroadcast() {
        battery.setIsCharging(false)
        broadcast(BatteryManager.BATTERY_STATUS_DISCHARGING)
        property(BatteryManager.BATTERY_STATUS_FULL)
        assertEquals(true, chargingNow(context))
    }

    @Test
    fun whenNeitherSaysAnythingAndroidsOwnFlagStands() {
        battery.setIsCharging(true)
        assertEquals(true, chargingNow(context))
        battery.setIsCharging(false)
        assertEquals(false, chargingNow(context))
        broadcast(BatteryManager.BATTERY_STATUS_UNKNOWN)
        battery.setIsCharging(true)
        assertEquals(true, chargingNow(context))
    }
}
