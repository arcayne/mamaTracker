package dev.mamatracker.app.platform

import android.app.NotificationManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.ApplicationInfo
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.content.pm.ResolveInfo
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import dev.mamatracker.app.core.InstalledApp
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf

@RunWith(AndroidJUnit4::class)
class PhoneCurationTest {
    private val context = ApplicationProvider.getApplicationContext<Context>()
    private val nm = context.getSystemService(NotificationManager::class.java)

    private class FakeLink : ListenerLink {
        override val component = ComponentName("dev.mamatracker.app", "dev.mamatracker.app.CurationListener")
        var bound = true
        var restores = 0
        var sweeps = 0
        var onRestore: () -> Unit = {}

        override fun connected() = bound
        override fun restoreDnd(): Boolean {
            if (!bound) return false
            restores++
            onRestore()
            return true
        }

        override fun sweep() {
            sweeps++
        }
    }

    private val link = FakeLink()
    private val phone = PhoneCuration(context, link)

    private fun install(pkg: String, flags: Int = 0, installedAt: Long = 1_700_000_000_000L, icon: Boolean = true, label: String? = null) {
        val info = PackageInfo().apply {
            packageName = pkg
            firstInstallTime = installedAt
            applicationInfo = ApplicationInfo().apply {
                packageName = pkg
                this.flags = flags
                nonLocalizedLabel = label
            }
        }
        shadowOf(context.packageManager).installPackage(info)
        if (icon) {
            shadowOf(context.packageManager).addResolveInfoForIntent(
                Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER),
                ResolveInfo().apply { activityInfo = ActivityInfo().apply { packageName = pkg; name = "$pkg.Main" } },
            )
        }
    }

    @Test
    fun everyAppSomeoneInstalledIsReportedIconOrNot() {
        install("com.example.chat", installedAt = 1_700_000_000_123L)
        install("com.example.keyboard", icon = false)
        val apps = phone.installed().associateBy { it.pkg }
        assertEquals(InstalledApp("com.example.chat", false, 1_700_000_000_123L), apps["com.example.chat"])
        assertEquals(false, apps["com.example.keyboard"]!!.system)
    }

    @Test
    fun theManifestAsksToSeeEveryInstalledApp() {
        val asked = context.packageManager
            .getPackageInfo(context.packageName, PackageManager.GET_PERMISSIONS).requestedPermissions.orEmpty()
        assertTrue("android.permission.QUERY_ALL_PACKAGES" in asked)
    }

    @Test
    fun seguimentItselfIsInTheList() {
        assertTrue(phone.installed().any { it.pkg == context.packageName && !it.system })
    }

    @Test
    fun anAppThatCameWithThePhoneIsReportedOnlyWhenItHasAnIcon() {
        install("com.android.dialer", ApplicationInfo.FLAG_SYSTEM)
        install("com.example.store", ApplicationInfo.FLAG_SYSTEM or ApplicationInfo.FLAG_UPDATED_SYSTEM_APP)
        install("com.android.providers.settings", ApplicationInfo.FLAG_SYSTEM, icon = false)
        val apps = phone.installed().associateBy { it.pkg }
        assertEquals(true, apps["com.android.dialer"]!!.system)
        assertEquals(true, apps["com.example.store"]!!.system) // an updated one is still the phone's own
        assertFalse(apps.containsKey("com.android.providers.settings"))
    }

    @Test
    fun anInstallTimeThePhoneDoesNotKnowIsNone() {
        install("com.example.game", installedAt = 0)
        assertNull(phone.installed().single { it.pkg == "com.example.game" }.installedAtMs)
    }

    @Test
    fun theInstallerOfRecordIsReportedByItsPackageName() {
        install("com.example.game")
        shadowOf(context.packageManager).setInstallSourceInfo("com.example.game", "com.example.browser", "com.android.vending")
        assertEquals("com.android.vending", phone.installed().single { it.pkg == "com.example.game" }.installer)
    }

    @Test
    fun anAppWithNoInstallerOnRecordSaysSoWithAnEmptyName() {
        install("com.example.game")
        shadowOf(context.packageManager).setInstallSourceInfo("com.example.game", null, null)
        assertEquals("", phone.installed().single { it.pkg == "com.example.game" }.installer)
    }

    @Test
    fun anAppWhoseInstallRecordCannotBeReadStaysInTheListWithoutOne() {
        install("com.example.game") // the test library throws for an app with no record set
        assertNull(phone.installed().single { it.pkg == "com.example.game" }.installer)
    }

    @Test
    fun theLabelIsTheAppsNameAndNoneForAnUnknownApp() {
        install("com.example.chat", label = "Chat")
        assertEquals("Chat", phone.label("com.example.chat"))
        assertNull(phone.label("com.example.gone"))
    }

    @Test
    fun whereAnAppCameFromIsKnownWithoutTheListAndUnknownForAnAppThatIsNotThere() {
        install("com.android.providers.settings", ApplicationInfo.FLAG_SYSTEM, icon = false)
        install("com.example.game")
        assertEquals(true, phone.isSystem("com.android.providers.settings"))
        assertEquals(false, phone.isSystem("com.example.game"))
        assertNull(phone.isSystem("com.example.gone"))
    }

    @Test
    fun doNotDisturbIsReadFromTheInterruptionFilter() = runTest {
        nm.setInterruptionFilter(NotificationManager.INTERRUPTION_FILTER_PRIORITY)
        assertEquals(true, phone.dndOn(restore = true))
        nm.setInterruptionFilter(NotificationManager.INTERRUPTION_FILTER_ALARMS)
        assertEquals(true, phone.dndOn(restore = false))
        nm.setInterruptionFilter(NotificationManager.INTERRUPTION_FILTER_ALL)
        assertEquals(false, phone.dndOn(restore = false))
        assertEquals(0, link.restores)
    }

    @Test
    fun withRestoreAnOffStateIsReadAgainAfterAskingForItBack() = runTest {
        nm.setInterruptionFilter(NotificationManager.INTERRUPTION_FILTER_ALL)
        link.onRestore = { nm.setInterruptionFilter(NotificationManager.INTERRUPTION_FILTER_PRIORITY) }
        assertEquals(true, phone.dndOn(restore = true))
        assertEquals(1, link.restores)
    }

    @Test
    fun aRestoreThatDoesNotTakeIsReportedAsOff() = runTest {
        nm.setInterruptionFilter(NotificationManager.INTERRUPTION_FILTER_ALL)
        assertEquals(false, phone.dndOn(restore = true))
        assertEquals(1, link.restores)
    }

    @Test
    fun withoutABoundListenerNothingCanBeRestored() = runTest {
        nm.setInterruptionFilter(NotificationManager.INTERRUPTION_FILTER_ALL)
        link.bound = false
        assertEquals(false, phone.dndOn(restore = true))
    }

    @Test
    fun notificationAccessIsAskedOfAndroidEachTime() {
        assertFalse(phone.accessGranted())
        shadowOf(nm).setNotificationListenerAccessGranted(ComponentName("com.example.other", "com.example.other.Listener"), true)
        assertFalse(phone.accessGranted())
        shadowOf(nm).setNotificationListenerAccessGranted(link.component, true)
        assertTrue(phone.accessGranted())
        shadowOf(nm).setNotificationListenerAccessGranted(link.component, false)
        assertFalse(phone.accessGranted())
    }

    @Test
    fun changedRulesSweepWhatIsShowing() {
        phone.rulesChanged()
        assertEquals(1, link.sweeps)
    }

    @Test
    fun theKeyValueStoreKeepsItsStringsAcrossInstances() {
        PrefsKeyValueStore(context, "curation-test").apply { put("a", "1"); put("b", "2"); put("b", null) }
        val again = PrefsKeyValueStore(context, "curation-test")
        assertEquals("1", again.get("a"))
        assertNull(again.get("b"))
    }
}
