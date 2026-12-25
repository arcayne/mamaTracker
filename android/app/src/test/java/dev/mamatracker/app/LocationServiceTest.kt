package dev.mamatracker.app

import android.app.AlarmManager
import android.app.Application
import android.content.Context
import android.content.Intent
import android.os.BatteryManager
import android.os.Looper
import android.os.SystemClock
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestCoroutineScheduler
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowPowerManager
import org.robolectric.shadows.ShadowSystemClock
import java.util.concurrent.TimeUnit

/** As [GraphTestApp], but the work in the app's scope waits until the test moves the time of [scheduler] on. */
class PausedGraphTestApp : Application(), GraphHost {
    val scheduler = TestCoroutineScheduler()
    override val graph by lazy { Graph(this, CoroutineScope(SupervisorJob() + StandardTestDispatcher(scheduler))) }
}

/**
 * How the service is tied to the low-battery logic of core/ (low-battery design 5.2, 5.4). The test
 * phone has no device token, so nothing is sent.
 */
@RunWith(AndroidJUnit4::class)
@Config(application = GraphTestApp::class)
class LocationServiceTest {
    private val context = ApplicationProvider.getApplicationContext<Context>()
    private val graph = App.graph(context)
    private val service = Robolectric.buildService(LocationService::class.java)

    @After
    fun stop() {
        if (LocationService.running) service.destroy()
    }

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    private fun switchOffReceivers() = shadowOf(context as Application).registeredReceivers
        .filter { it.intentFilter.hasAction(Intent.ACTION_SHUTDOWN) }

    /** What the next upload cycle would say, whoever asks for it. */
    private fun statusSaysSwitchingOff() =
        graph.uploader.full(emptyList(), emptyList(), token = null).contains(""""shutting_down":true""")

    @Test
    @Config(application = PausedGraphTestApp::class)
    fun theSwitchOffBroadcastIsHeldOpenUntilTheAnnouncementLetsGo() {
        service.create()
        assertFalse(statusSaysSwitchingOff())
        context.sendBroadcast(Intent(Intent.ACTION_SHUTDOWN))
        idle()
        assertTrue(statusSaysSwitchingOff())

        val receiver = shadowOf(switchOffReceivers().single().broadcastReceiver)
        assertTrue(receiver.wentAsync())
        val letGo = shadowOf(receiver.originalPendingResult).future // done when the power-off may go on
        val lock = ShadowPowerManager.getLatestWakeLock()
        assertEquals("mamatracker:switch-off", shadowOf(lock).tag)
        assertFalse(letGo.isDone) // nothing of the announcement has run yet
        assertTrue(lock.isHeld)

        (context as PausedGraphTestApp).scheduler.advanceTimeBy(5_001)
        assertTrue(letGo.isDone)
        assertEquals(1, shadowOf(lock).timesHeld)
        assertFalse(lock.isHeld)
    }

    @Test
    @Config(application = PausedGraphTestApp::class) // so the announcement never lets go of the lock
    fun theSwitchOffLockOutlastsTheWaitAndThenRunsOutByItself() {
        service.create()
        context.sendBroadcast(Intent(Intent.ACTION_SHUTDOWN))
        idle()
        val lock = ShadowPowerManager.getLatestWakeLock()
        ShadowSystemClock.advanceBy(5, TimeUnit.SECONDS)
        assertTrue(lock.isHeld)
        ShadowSystemClock.advanceBy(6, TimeUnit.SECONDS)
        assertFalse(lock.isHeld)
    }

    @Test
    fun theSwitchOffReceiverComesAndGoesWithTheService() {
        assertEquals(0, switchOffReceivers().size)
        service.create()
        assertEquals(1, switchOffReceivers().size)
        service.destroy()
        assertEquals(0, switchOffReceivers().size)
    }

    @Test
    fun theSwitchOffReceiverAsksToBeCalledFirst() {
        service.create()
        assertEquals(999, switchOffReceivers().single().intentFilter.priority)
    }

    @Test
    fun leavingLiveModeArmsTheAlarmByTheBatteryAsItIsNow() {
        val battery = shadowOf(context.getSystemService(BatteryManager::class.java))
        val alarms = shadowOf(context.getSystemService(AlarmManager::class.java))
        battery.setIsCharging(false)
        service.create()
        for ((level, minutes) in listOf(15 to 15L, 80 to 60L, 5 to 15L)) {
            battery.setIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY, level)
            graph.mode.onServerMode("live", 1740)
            idle()
            graph.mode.onServerMode("normal", 0)
            idle()
            val aheadMs = alarms.scheduledAlarms.single().triggerAtMs - SystemClock.elapsedRealtime()
            assertEquals("$level", minutes, aheadMs / 60_000)
        }
    }
}
