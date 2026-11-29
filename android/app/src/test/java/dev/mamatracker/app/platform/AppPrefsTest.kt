package dev.mamatracker.app.platform

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import dev.mamatracker.app.core.TickStamp
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class AppPrefsTest {
    private val context = ApplicationProvider.getApplicationContext<Context>()

    @Test
    fun valuesSurviveANewInstance() {
        val a = AppPrefs(context)
        assertNull(a.latestSosPressWallMs)
        assertNull(a.tickStamp)
        a.rejectedCount = 3
        a.tokenRejected = true
        a.lastOkWallMs = 42
        a.latestSosPressWallMs = 1_800_000_000_000L
        a.tickStamp = TickStamp(123, 4)
        a.contacts = listOf(Contact("Anna", "+34600000001"), Contact("Marc", "+34600000002"))
        a.setupDone = true

        val b = AppPrefs(context)
        assertEquals(3, b.rejectedCount)
        assertEquals(true, b.tokenRejected)
        assertEquals(42L, b.lastOkWallMs)
        assertEquals(1_800_000_000_000L, b.latestSosPressWallMs)
        assertEquals(TickStamp(123, 4), b.tickStamp)
        assertEquals("Marc", b.contacts[1].name)
        assertEquals(true, b.setupDone)
    }

    @Test
    fun blankContactsAreLeftOut() {
        val a = AppPrefs(context)
        a.contacts = listOf(Contact("Anna", "+34600000001"), Contact(" ", ""))
        assertEquals(1, AppPrefs(context).contacts.size)
    }
}
