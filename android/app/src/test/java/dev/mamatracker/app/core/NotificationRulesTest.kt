package dev.mamatracker.app.core

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class NotificationRulesTest {
    private val self = "dev.mamatracker.app"
    private fun posted(pkg: String = "com.example.game", ongoing: Boolean = false, groupSummary: Boolean = false,
        clearable: Boolean = true, update: Boolean = false, onlyAlertOnce: Boolean = false) =
        PostedNotification(pkg, ongoing, groupSummary, clearable, update, onlyAlertOnce)
    private val on = ClearingRules(true, mapOf("com.example.chat" to MARK_MAY_NOTIFY, "com.example.shop" to MARK_SILENT))

    @Test
    fun aNewNotificationCounts() {
        assertTrue(NotificationRules.counts(posted()))
    }

    @Test
    fun aChangeThatAlertsAgainCounts() {
        assertTrue(NotificationRules.counts(posted(update = true))) // a second message in the same chat
    }

    @Test
    fun aSilentChangeAnOngoingOneAndAGroupSummaryDoNotCount() {
        assertFalse(NotificationRules.counts(posted(update = true, onlyAlertOnce = true)))
        assertFalse(NotificationRules.counts(posted(ongoing = true)))
        assertFalse(NotificationRules.counts(posted(groupSummary = true)))
    }

    @Test
    fun nothingIsClearedWhileClearingIsOff() {
        val off = on.copy(clearing = false)
        assertFalse(NotificationRules.clears(posted("com.example.shop"), off, system = false, self))
        assertFalse(NotificationRules.clears(posted("com.example.game"), off, system = false, self))
    }

    @Test
    fun aSilentAppIsClearedWhereverItCameFrom() {
        assertTrue(NotificationRules.clears(posted("com.example.shop"), on, system = false, self))
        assertTrue(NotificationRules.clears(posted("com.example.shop"), on, system = true, self))
        assertTrue(NotificationRules.clears(posted("com.example.shop"), on, system = null, self))
    }

    @Test
    fun aStrayIsCleared() {
        assertTrue(NotificationRules.clears(posted("com.example.game"), on, system = false, self))
    }

    @Test
    fun anAppMarkedMayNotifyIsNeverCleared() {
        assertFalse(NotificationRules.clears(posted("com.example.chat"), on, system = false, self))
    }

    @Test
    fun anUnmarkedAppThatCameWithThePhoneIsLeftAlone() {
        assertFalse(NotificationRules.clears(posted("com.android.dialer"), on, system = true, self))
    }

    @Test
    fun anUnmarkedAppOfUnknownOriginIsLeftAlone() {
        assertFalse(NotificationRules.clears(posted("com.example.elsewhere"), on, system = null, self))
    }

    @Test
    fun seguimentItselfIsNeverClearedWhateverItsMark() {
        val markedSilent = ClearingRules(true, mapOf(self to MARK_SILENT))
        assertFalse(NotificationRules.clears(posted(self), markedSilent, system = false, self))
        assertFalse(NotificationRules.clears(posted(self), on, system = false, self))
    }

    @Test
    fun whatAndroidWillNotLetGoIsNotTried() {
        assertFalse(NotificationRules.clears(posted("com.example.shop", clearable = false), on, system = false, self))
    }

    @Test
    fun aMarkThisVersionDoesNotKnowLeavesTheAppAlone() {
        val newer = ClearingRules(true, mapOf("com.example.game" to "something_new"))
        assertFalse(NotificationRules.clears(posted("com.example.game"), newer, system = false, self))
    }
}
