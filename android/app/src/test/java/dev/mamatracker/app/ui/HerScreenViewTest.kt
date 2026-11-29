package dev.mamatracker.app.ui

import android.app.Activity
import android.content.Intent
import android.view.LayoutInflater
import android.view.View
import androidx.test.ext.junit.runners.AndroidJUnit4
import dev.mamatracker.app.R
import dev.mamatracker.app.core.HerStatus
import dev.mamatracker.app.platform.Contact
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.annotation.Config

@RunWith(AndroidJUnit4::class)
class HerScreenViewTest {
    private val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
    private val view = HerScreenView(LayoutInflater.from(activity).inflate(R.layout.activity_main, null))
    private val two = listOf(Contact("Anna", "+34600000001"), Contact("Marc", "+34600000002"))

    @Test
    fun theSameThreePartsInEveryState() {
        for (s in HerStatus.entries) {
            view.render(s, sosEnabled = true, contacts = two)
            assertEquals(View.VISIBLE, view.status.visibility)
            assertEquals(View.VISIBLE, view.sos.visibility)
            assertEquals(View.VISIBLE, view.call1.visibility)
            assertEquals(View.VISIBLE, view.call2.visibility)
        }
    }

    @Test
    fun theStatusLineForEachState() {
        view.render(HerStatus.ALL_WELL, true, two)
        assertEquals("El seguiment està activat", view.status.text.toString())
        view.render(HerStatus.SOS_SENT, false, two)
        assertEquals("Estem avisant la família. Tingues el telèfon a prop.", view.status.text.toString())
        assertFalse(view.sos.isEnabled)
        view.render(HerStatus.CALL_FAMILY, true, two)
        assertEquals("Si us plau, truca a la família.", view.status.text.toString())
        assertTrue(view.sos.isEnabled)
    }

    @Test
    @Config(qualifiers = "es-rES")
    fun catalanEvenWhenThePhoneIsInSpanish() {
        view.render(HerStatus.ALL_WELL, true, two)
        assertEquals("El seguiment està activat", view.status.text.toString())
        assertEquals("Truca a Anna", view.call1.text.toString())
    }

    @Test
    fun oneContactShowsOneCallButton() {
        view.render(HerStatus.ALL_WELL, true, two.take(1))
        assertEquals("Truca a Anna", view.call1.text.toString())
        assertEquals(View.GONE, view.call2.visibility)
    }

    @Test
    fun aCallStartsAtOnceOrOpensTheDialerWithoutPermission() {
        val call = HerScreenView.callIntent("+34600000001", canCall = true)
        assertEquals(Intent.ACTION_CALL, call.action)
        // Uri.fromParts encodes "+" as %2B in toString(); the dialer reads the decoded number.
        assertEquals("tel", call.data?.scheme)
        assertEquals("+34600000001", call.data?.schemeSpecificPart)
        assertEquals(Intent.ACTION_DIAL, HerScreenView.callIntent("+34600000001", canCall = false).action)
    }
}
