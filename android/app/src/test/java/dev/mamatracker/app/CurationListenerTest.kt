package dev.mamatracker.app

import android.Manifest
import android.app.Application
import android.app.Notification
import android.content.ComponentName
import android.content.Context
import android.content.pm.ApplicationInfo
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.os.Build
import android.service.notification.NotificationListenerService
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import dev.mamatracker.app.core.CurationAnswerDto
import dev.mamatracker.app.core.CurationDto
import dev.mamatracker.app.core.MARK_MAY_NOTIFY
import dev.mamatracker.app.core.MARK_SILENT
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.util.ReflectionHelpers

/** An application that holds the real graph without starting the app's background work. */
class GraphTestApp : Application(), GraphHost {
    override val graph by lazy { Graph(this, CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)) }
}

@RunWith(AndroidJUnit4::class)
@Config(application = GraphTestApp::class)
class CurationListenerTest {
    private val context = ApplicationProvider.getApplicationContext<Context>()
    private val graph = App.graph(context)
    private val listener = Robolectric.setupService(CurationListener::class.java)
    private val shadow = shadowOf(listener)
    private val link = CurationListener.link(context)
    private val sdk = Build.VERSION.SDK_INT

    private val game = "com.example.game" // installed by someone, no mark: a stray
    private val chat = "com.example.chat" // marked "may notify"
    private val shop = "com.example.shop" // marked "silent"
    private val dialer = "com.android.dialer" // came with the phone, no mark

    init {
        for ((pkg, flags) in listOf(game to 0, chat to 0, shop to 0, dialer to ApplicationInfo.FLAG_SYSTEM)) {
            shadowOf(context.packageManager).installPackage(
                PackageInfo().apply {
                    packageName = pkg
                    applicationInfo = ApplicationInfo().apply { packageName = pkg; this.flags = flags }
                },
            )
        }
    }

    /** The bound listener is held in a static: each test lets go of its own. */
    @After
    fun unbind() {
        listener.onDestroy()
        ReflectionHelpers.setStaticField(Build.VERSION::class.java, "SDK_INT", sdk)
    }

    private fun answer(clearing: Boolean) =
        graph.curation.onAnswer(CurationDto(), CurationAnswerDto(clearing, mapOf(chat to MARK_MAY_NOTIFY, shop to MARK_SILENT)))

    private fun notification(change: Notification.Builder.() -> Unit = {}): Notification =
        Notification.Builder(context, "channel").setSmallIcon(android.R.drawable.ic_dialog_info).apply(change).build()

    /** Shows a notification and tells the listener, as Android does. Returns its key. */
    private fun post(pkg: String, id: Int = 1, n: Notification = notification()): String {
        val key = shadow.addActiveNotification(pkg, id, n)
        // The stand-in keeps the earlier copy of a notification that is posted again; the newest is last.
        listener.onNotificationPosted(listener.activeNotifications.last { it.key == key })
        return key
    }

    private fun showing() = listener.activeNotifications.map { it.packageName }.sorted()
    private fun total(pkg: String) = graph.counts.rows(graph.clocks.wallMs()).filter { it.pkg == pkg }.sumOf { it.count }

    @Test
    fun theManifestDeclaresTheListenerForTheSystemOnly() {
        val info = context.packageManager.getServiceInfo(ComponentName(context, CurationListener::class.java), 0)
        assertEquals("android.permission.BIND_NOTIFICATION_LISTENER_SERVICE", info.permission)
        assertEquals(context.getString(R.string.app_name), info.loadLabel(context.packageManager).toString())
    }

    @Test
    fun aListenerCountsAsConnectedOnlyBetweenConnectAndDisconnect() {
        listener.onListenerDisconnected()
        assertFalse(link.connected())
        listener.onListenerConnected()
        assertTrue(link.connected())
        listener.onListenerDisconnected()
        assertFalse(link.connected())
    }

    @Test
    fun everyAppIsCountedAndNothingIsClearedWhileClearingIsOff() {
        listener.onListenerConnected()
        answer(clearing = false)
        post(game)
        post(shop)
        post(chat)
        assertEquals(listOf(chat, game, shop), showing())
        assertEquals(1, total(game))
        assertEquals(1, total(shop))
    }

    @Test
    fun withClearingOnAStrayAndASilentAppAreClearedAndStillCounted() {
        listener.onListenerConnected()
        answer(clearing = true)
        post(game)
        post(shop)
        post(chat)
        post(dialer)
        assertEquals(listOf(dialer, chat).sorted(), showing())
        assertEquals(1, total(game))
        assertEquals(1, total(shop))
    }

    @Test
    fun anOngoingNotificationIsNeitherCountedNorCleared() {
        listener.onListenerConnected()
        answer(clearing = true)
        post(game, n = notification { setOngoing(true) })
        assertEquals(listOf(game), showing())
        assertEquals(0, total(game))
    }

    @Test
    fun aChangeToAShowingNotificationCountsUnlessItIsSilent() {
        listener.onListenerConnected()
        post(chat, id = 1)
        post(chat, id = 1)
        assertEquals(2, total(chat))
        post(game, id = 2, n = notification { setOnlyAlertOnce(true) })
        post(game, id = 2, n = notification { setOnlyAlertOnce(true) })
        assertEquals(1, total(game))
    }

    @Test
    fun whatWasShowingBeforeTheListenerConnectedIsNotCountedAsNewAndIsCleared() {
        shadow.addActiveNotification(game, 7, notification { setOnlyAlertOnce(true) })
        answer(clearing = true)
        listener.onListenerConnected()
        assertEquals(emptyList<String>(), showing())
        assertEquals(0, total(game))
    }

    @Test
    fun switchingClearingOnClearsWhatIsShowing() {
        listener.onListenerConnected()
        answer(clearing = false)
        post(game)
        post(chat)
        answer(clearing = true)
        assertEquals(listOf(chat), showing())
    }

    @Test
    fun doNotDisturbSwitchedOffIsAskedBackOnlyOnceAnAdminHasAskedForIt() {
        listener.onListenerConnected()
        // Seen on: a schedule, or one tap by accident. That alone decides nothing.
        listener.onInterruptionFilterChanged(NotificationListenerService.INTERRUPTION_FILTER_PRIORITY)
        listener.onInterruptionFilterChanged(NotificationListenerService.INTERRUPTION_FILTER_ALL)
        assertFalse(listener.currentInterruptionFilter == NotificationListenerService.INTERRUPTION_FILTER_PRIORITY)

        graph.curation.keepDndOn = true
        listener.onInterruptionFilterChanged(NotificationListenerService.INTERRUPTION_FILTER_ALL)
        assertEquals(NotificationListenerService.INTERRUPTION_FILTER_PRIORITY, listener.currentInterruptionFilter)
    }

    @Test
    fun fromAndroid15OnDoNotDisturbIsNotAskedBack() {
        ReflectionHelpers.setStaticField(Build.VERSION::class.java, "SDK_INT", 35)
        graph.curation.keepDndOn = true
        listener.onListenerConnected()
        listener.onInterruptionFilterChanged(NotificationListenerService.INTERRUPTION_FILTER_ALL)
        assertFalse(listener.currentInterruptionFilter == NotificationListenerService.INTERRUPTION_FILTER_PRIORITY)
        assertFalse(link.restoreDnd())
        assertFalse(listener.currentInterruptionFilter == NotificationListenerService.INTERRUPTION_FILTER_PRIORITY)
    }

    @Test
    fun doNotDisturbFoundOffStartsACheckInOnlyOnceSetupIsFinished() {
        val app = shadowOf(context as Application)
        app.grantPermissions(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_BACKGROUND_LOCATION)
        listener.onListenerConnected()
        listener.onInterruptionFilterChanged(NotificationListenerService.INTERRUPTION_FILTER_ALL)
        assertNull(app.peekNextStartedService())

        graph.prefs.setupDone = true
        listener.onInterruptionFilterChanged(NotificationListenerService.INTERRUPTION_FILTER_ALL)
        assertEquals(LocationService.ACTION_CHECK_IN, app.nextStartedService.action)
    }

    @Test
    fun theLinkAsksForDoNotDisturbBackOnlyThroughABoundListener() {
        listener.onListenerDisconnected()
        assertFalse(link.restoreDnd())
        listener.onListenerConnected()
        assertTrue(link.restoreDnd())
        assertEquals(NotificationListenerService.INTERRUPTION_FILTER_PRIORITY, listener.currentInterruptionFilter)
    }

    @Test
    fun aCallbackWithNothingToReadDoesNotThrow() {
        listener.onListenerConnected()
        listener.onNotificationPosted(null)
        listener.onNotificationRemoved(null)
    }
}
