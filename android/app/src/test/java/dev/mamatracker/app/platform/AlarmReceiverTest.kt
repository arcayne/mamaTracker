package dev.mamatracker.app.platform

import android.app.AlarmManager
import android.app.Application
import android.content.Context
import android.content.Intent
import android.os.BatteryManager
import android.os.SystemClock
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import dev.mamatracker.app.App
import dev.mamatracker.app.GraphTestApp
import dev.mamatracker.app.core.BatteryBand
import dev.mamatracker.app.core.Mode
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** The alarm re-arms itself before it starts the tick (low-battery design 5.2). */
@RunWith(AndroidJUnit4::class)
@Config(application = GraphTestApp::class)
class AlarmReceiverTest {
    private val context = ApplicationProvider.getApplicationContext<Context>()
    private val battery = shadowOf(context.getSystemService(BatteryManager::class.java))
    private val alarms = shadowOf(context.getSystemService(AlarmManager::class.java))

    /** Lets the alarm go off, and tells how many minutes ahead it has armed the next one. */
    private fun minutesArmed(): Long {
        AlarmReceiver().onReceive(context, Intent())
        return (alarms.scheduledAlarms.single().triggerAtMs - SystemClock.elapsedRealtime()) / 60_000
    }

    @Test
    fun theNextAlarmFollowsTheBatteryAsItIsNow() {
        battery.setIsCharging(false)
        battery.setIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY, 21)
        assertEquals(60L, minutesArmed())
        battery.setIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY, 20)
        assertEquals(15L, minutesArmed())
        battery.setIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY, 5)
        assertEquals(15L, minutesArmed())
        battery.setIsCharging(true) // on a charger the level still decides
        assertEquals(15L, minutesArmed())
        battery.setIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY, 21)
        assertEquals(60L, minutesArmed())
    }

    /** The app's own reading, not only the function it is made of: the status sent, the band, the alarm. */
    @Test
    fun aChargerJustConnectedIsReportedAtOnceThoughAndroidsOwnFlagHasNotFollowed() {
        val status = App.graph(context).status
        battery.setIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY, 5)
        battery.setIsCharging(false) // below 90% Android's flag follows a charger late
        battery.setIntProperty(BatteryManager.BATTERY_PROPERTY_STATUS, BatteryManager.BATTERY_STATUS_CHARGING)
        assertEquals(true, status.status(Mode.NORMAL, 0).charging)
        // The pace goes by the level alone: one reading on a charger does not bring back the hour.
        assertEquals(BatteryBand.VERY_LOW, status.batteryBand())
        assertEquals(15L, minutesArmed())
        // And a charger just taken away, while the flag still says charging.
        battery.setIsCharging(true)
        battery.setIntProperty(BatteryManager.BATTERY_PROPERTY_STATUS, BatteryManager.BATTERY_STATUS_DISCHARGING)
        assertEquals(false, status.status(Mode.NORMAL, 0).charging)
        assertEquals(BatteryBand.VERY_LOW, status.batteryBand())
        assertEquals(15L, minutesArmed())
    }

    @Test
    @Config(application = Application::class) // without the app's own objects, so nothing can be read
    fun theNextAlarmIsArmedEvenWhenNothingCanBeRead() {
        assertEquals(60L, minutesArmed())
    }
}
