package dev.mamatracker.app.ui

import android.app.NotificationManager
import android.content.ComponentName
import android.content.Context
import android.view.View
import android.view.ViewGroup
import android.widget.TextView
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import dev.mamatracker.app.CurationListener
import dev.mamatracker.app.GraphTestApp
import dev.mamatracker.app.core.ClearingRules
import dev.mamatracker.app.core.MARK_SILENT
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(AndroidJUnit4::class)
@Config(application = GraphTestApp::class)
class SetupActivityTest {
    private val context = ApplicationProvider.getApplicationContext<Context>()

    private fun texts(view: View): List<String> = when (view) {
        is ViewGroup -> (0 until view.childCount).flatMap { texts(view.getChildAt(it)) }
        is TextView -> listOf(view.text.toString())
        else -> emptyList()
    }

    private fun screen(): List<String> {
        val activity = Robolectric.buildActivity(SetupActivity::class.java).setup().get()
        return texts(activity.findViewById(android.R.id.content))
    }

    @Test
    fun theCurationRowsShowWhatIsNotYetDone() {
        context.getSystemService(NotificationManager::class.java).setInterruptionFilter(NotificationManager.INTERRUPTION_FILTER_ALL)
        val shown = screen()
        assertTrue(shown.any { it == "[  ] 11. Curation: notification access for this app" })
        assertTrue(shown.any { it == "[  ] 12. Curation: Do Not Disturb is on" })
        assertTrue(shown.any { it == "Listener not running. Clearing off. Marks received: 0." })
    }

    @Test
    fun theCurationRowsTickWhenAccessIsGivenAndDoNotDisturbIsOn() {
        val nm = context.getSystemService(NotificationManager::class.java)
        shadowOf(nm).setNotificationListenerAccessGranted(ComponentName(context, CurationListener::class.java), true)
        nm.setInterruptionFilter(NotificationManager.INTERRUPTION_FILTER_PRIORITY)
        val shown = screen()
        assertTrue(shown.any { it == "[OK] 11. Curation: notification access for this app" })
        assertTrue(shown.any { it == "[OK] 12. Curation: Do Not Disturb is on" })
    }

    @Test
    fun finishWaitsForTheTrackingRowsAndNeverForTheCurationRows() {
        val tracking = false
        val curation = true
        assertTrue(SetupActivity.canFinish(listOf(tracking to true, curation to false, curation to false)))
        assertFalse(SetupActivity.canFinish(listOf(tracking to true, tracking to false, curation to true)))
    }

    @Test
    fun theStateLineSaysWhatTheServerLastAnswered() {
        assertEquals(
            "Listener running. Clearing on. Marks received: 1.",
            SetupActivity.curationText(true, ClearingRules(true, mapOf("com.example.shop" to MARK_SILENT))),
        )
    }
}
