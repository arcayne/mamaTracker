package dev.mamatracker.app.core

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.ZoneOffset

class CurationReporterTest {
    private val clocks = FakeClocks()
    private val store = MemoryKeyValueStore()
    private val env = FakeCurationEnv()
    private val counts = NotificationCounts(store) { ZoneOffset.UTC }
    private fun reporter() = CurationReporter(env, store, counts, clocks, "dev.mamatracker.app")
    private val reporter = reporter()
    private val stored = CurationAnswerDto(clearing = false)

    /** One check-in the server answers. Returns the block that went. */
    private suspend fun checkIn(r: CurationReporter = reporter, answer: CurationAnswerDto? = stored): CurationDto =
        r.block().also { r.onAnswer(it, answer) }

    // The list of apps

    @Test
    fun theFirstBlockCarriesTheWholeListSortedWithInstallTimesAndLabels() = runTest {
        val apps = reporter.block().apps!!
        assertEquals(listOf("com.android.dialer", "com.example.chat", "dev.mamatracker.app"), apps.map { it.pkg })
        assertEquals(AppDto("com.example.chat", "Chat", false, "2023-11-14T22:13:20.000Z"), apps[1])
        assertEquals(AppDto("com.android.dialer", null, true, "2020-09-13T12:26:40.000Z"), apps[0])
    }

    @Test
    fun anUnknownInstallTimeIsSentAsNone() = runTest {
        env.apps = env.apps + InstalledApp("com.example.game", false, null)
        assertNull(reporter.block().apps!!.single { it.pkg == "com.example.game" }.installedAt)
    }

    @Test
    fun namesAreReadOnlyWhileTheTimeLastsAndTheListStillGoesWhole() = runTest {
        env.onLabel = { clocks.advance(Config.LABELS_BUDGET_MS / 2 + 1) }
        val apps = reporter.block().apps!!
        assertEquals(3, apps.size)
        assertEquals(2, env.labelsRead.size)
        assertNull(apps.last().label)
    }

    @Test
    fun anAnsweredListIsNotSentAgainWhileNothingChanges() = runTest {
        checkIn()
        clocks.advance(Config.NORMAL_INTERVAL_MS)
        assertNull(checkIn().apps)
        assertEquals(3, env.labelsRead.size) // labels are read only for a list that is sent
    }

    @Test
    fun aListTheServerDidNotAnswerGoesAgainAtTheNextLook() = runTest {
        checkIn(answer = null)
        clocks.advance(Config.APPS_CHECK_MS)
        assertEquals(3, reporter.block().apps!!.size)
    }

    @Test
    fun aListThatGotNoReplyAtAllGoesAgainWithTheNextCheckIn() = runTest {
        assertEquals(3, reporter.block().apps!!.size) // the request failed: nothing came back
        clocks.advance(Config.MINUTE_MS)
        assertEquals(3, checkIn().apps!!.size)
        clocks.advance(Config.MINUTE_MS)
        assertNull(checkIn().apps)
    }

    @Test
    fun afterAFewListsWithoutAReplyThePhoneGoesBackToTheSlowLook() = runTest {
        repeat(1 + Config.APPS_QUICK_RETRIES) {
            assertEquals(3, reporter.block().apps!!.size)
            clocks.advance(Config.MINUTE_MS)
        }
        assertNull(reporter.block().apps)
        clocks.advance(Config.APPS_CHECK_MS)
        assertEquals(3, reporter.block().apps!!.size)
    }

    @Test
    fun theListIsLookedAtOnlyEveryQuarterOfAnHourHoweverOftenThePhoneChecksIn() = runTest {
        checkIn(answer = null)
        repeat(14) {
            clocks.advance(Config.MINUTE_MS)
            assertNull(reporter.block().apps)
        }
        assertEquals(1, env.looks)
        clocks.advance(Config.MINUTE_MS)
        assertEquals(3, reporter.block().apps!!.size)
    }

    @Test
    fun aNewAppIsSentAtTheNextLook() = runTest {
        checkIn()
        env.apps = env.apps + InstalledApp("com.example.game", false, 1_799_000_000_000L)
        clocks.advance(Config.APPS_CHECK_MS)
        assertTrue(checkIn().apps!!.any { it.pkg == "com.example.game" })
    }

    @Test
    fun anAppJustInstalledIsSentAtOnce() = runTest {
        checkIn()
        env.apps = env.apps + InstalledApp("com.example.game", false, 1_799_000_000_000L)
        clocks.advance(Config.MINUTE_MS)
        assertNull(reporter.block().apps)
        reporter.appInstalled()
        assertTrue(reporter.block().apps!!.any { it.pkg == "com.example.game" })
    }

    @Test
    fun aRemovedAppAndAChangedInstallTimeEachSendTheList() = runTest {
        checkIn()
        env.apps = env.apps.filter { it.pkg != "com.example.chat" }
        clocks.advance(Config.APPS_CHECK_MS)
        assertEquals(2, checkIn().apps!!.size)
        env.apps = env.apps.map { if (it.pkg == "com.android.dialer") it.copy(installedAtMs = 1_600_000_000_001L) else it }
        clocks.advance(Config.APPS_CHECK_MS)
        assertEquals(2, checkIn().apps!!.size)
    }

    @Test
    fun anUnchangedListGoesAgainAfterTwentyHours() = runTest {
        checkIn()
        clocks.advance(Config.APPS_RESEND_MS - Config.MINUTE_MS)
        assertNull(checkIn().apps)
        clocks.advance(Config.APPS_CHECK_MS)
        assertEquals(3, checkIn().apps!!.size)
    }

    @Test
    fun aClockSetBackSendsTheListRatherThanWaitingForIt() = runTest {
        checkIn()
        clocks.advance(Config.APPS_CHECK_MS)
        clocks.wall -= 30 * 24 * Config.HOUR_MS
        assertEquals(3, reporter.block().apps!!.size)
    }

    @Test
    fun aListWithoutSeguimentOrWithTooManyAppsIsNotSentAndTheChecklistCanSayWhy() = runTest {
        env.apps = env.apps.filter { it.pkg != "dev.mamatracker.app" }
        assertNull(reporter.block().apps)
        assertEquals("app list not sent: this app is not in it", reporter.problem?.what)
        env.apps = (0..Config.MAX_APPS).map { InstalledApp("com.example.a$it", false, 1L) } +
            InstalledApp("dev.mamatracker.app", false, 1L)
        reporter.appInstalled()
        assertNull(reporter.block().apps)
        assertEquals("app list not sent: more than ${Config.MAX_APPS} apps", reporter.problem?.what)
    }

    @Test
    fun aListWithANameTheServerWouldRefuseIsHeldBackWholeAndTheChecklistCanSayWhy() = runTest {
        env.apps = env.apps + InstalledApp("com.exa-mple.odd", false, 1L) + InstalledApp("9lives", false, 1L)
        assertNull(reporter.block().apps)
        assertEquals(
            "app list not sent: 2 with a name the server does not take, first 9lives",
            reporter.problem?.what,
        )
        // Held back, so not waiting for a reply: the next look is the usual one.
        clocks.advance(Config.MINUTE_MS)
        reporter.block()
        assertEquals(1, env.looks)
        // Once the odd apps are gone the list goes, and it counts as delivered only then.
        env.apps = env.apps.filter { AppListRules.sendable(it.pkg) }
        clocks.advance(Config.APPS_CHECK_MS)
        assertEquals(3, checkIn().apps!!.size)
    }

    @Test
    fun thePackageRuleIsTheServersRule() {
        for (ok in listOf("android", "com.example.app_1", "a.1b", "A9._x")) assertTrue(ok, AppListRules.sendable(ok))
        for (bad in listOf("", "1a.b", "com..x", "com.example.", ".com", "com.exa-mple", "com.example\n", "com.exämple")) {
            assertFalse(bad, AppListRules.sendable(bad))
        }
        assertTrue(AppListRules.sendable("a".repeat(AppListRules.MAX_PACKAGE)))
        assertFalse(AppListRules.sendable("a".repeat(AppListRules.MAX_PACKAGE + 1)))
    }

    @Test
    fun theInstallerIsItsNameOrEmptyForNoneAndNotReportedWhenItCannotBeSaid() {
        assertEquals("com.android.vending", AppListRules.installer { "com.android.vending" })
        assertEquals("", AppListRules.installer { null })
        assertNull(AppListRules.installer { throw IllegalArgumentException("the app has just gone") })
        assertNull(AppListRules.installer { "not a package name" })
        assertNull(AppListRules.installer { "a".repeat(AppListRules.MAX_PACKAGE + 1) })
    }

    @Test
    fun theInstallerGoesWithEachAppAsThePhoneReadIt() = runTest {
        env.apps = env.apps + InstalledApp("com.example.game", false, 1L, "com.android.vending") +
            InstalledApp("com.example.tool", false, 1L, "")
        val apps = reporter.block().apps!!.associateBy { it.pkg }
        assertEquals("com.android.vending", apps["com.example.game"]!!.installer)
        assertEquals("", apps["com.example.tool"]!!.installer)
        assertNull(apps["com.example.chat"]!!.installer) // not read, so not reported
    }

    @Test
    fun aChangedInstallerSendsTheListAndTheSameListTwiceSendsNothing() = runTest {
        checkIn()
        env.apps = env.apps.map { if (it.pkg == "com.example.chat") it.copy(installer = "com.android.vending") else it }
        clocks.advance(Config.APPS_CHECK_MS)
        assertEquals("com.android.vending", checkIn().apps!!.single { it.pkg == "com.example.chat" }.installer)
        clocks.advance(Config.APPS_CHECK_MS)
        assertNull(checkIn().apps)
        assertNull(checkIn(reporter()).apps) // nor after a restart: what is stored matches what is read
    }

    @Test
    fun anInstallerTheServerWouldNotTakeNeverHoldsTheListBack() = runTest {
        // The phone's own reading never gives such a name (the test above). If one came through
        // all the same, the list must still go: the server reads it as "not reported".
        env.apps = env.apps + InstalledApp("com.example.game", false, 1L, "odd name")
        assertEquals(4, reporter.block().apps!!.size)
        assertNull(reporter.problem)
    }

    @Test
    fun theFirstLookAfterAnUpdateFromABuildWithoutInstallersSendsTheListOnce() = runTest {
        // What the build before this one stored for the same apps: no installer in the fingerprint.
        val old = env.apps.sortedBy { it.pkg }
            .joinToString("\n") { "${it.pkg}|${it.system}|${it.installedAtMs?.let(IsoTime::format)}" }
        store.put("apps_fingerprint", java.security.MessageDigest.getInstance("SHA-256").digest(old.toByteArray())
            .joinToString("") { "%02x".format(it) })
        store.put("apps_sent_at", clocks.wallMs().toString())
        assertEquals(3, checkIn().apps!!.size)
        clocks.advance(Config.APPS_CHECK_MS)
        assertNull(checkIn().apps)
    }

    /** The server's own file, so that a change to its rule cannot pass unnoticed here. */
    @Test
    fun thePackageRuleIsWrittenTheSameInTheServersFile() {
        val path = "supabase/functions/_shared/curation.ts"
        val root = generateSequence(java.io.File("").absoluteFile) { it.parentFile }.first { java.io.File(it, path).exists() }
        val server = java.io.File(root, path).readText()
        assertTrue("PACKAGE differs from $path", "const PACKAGE = /${AppListRules.PACKAGE}/;" in server)
        assertTrue("MAX_PACKAGE differs from $path", "const MAX_PACKAGE = ${AppListRules.MAX_PACKAGE};" in server)
    }

    // What went wrong last, for the setup checklist

    @Test
    fun aProblemIsKeptWithItsTimeAndSurvivesARestart() {
        assertNull(reporter.problem)
        reporter.onProblem("report not built in time")
        val at = clocks.wallMs()
        clocks.advance(Config.MINUTE_MS)
        assertEquals(CurationProblem("report not built in time", at), reporter().problem)
    }

    @Test
    fun aLaterProblemReplacesTheEarlierOne() {
        reporter.onProblem("report not built in time")
        clocks.advance(Config.MINUTE_MS)
        reporter.onProblem("answer not applied: IllegalStateException")
        assertEquals(CurationProblem("answer not applied: IllegalStateException", clocks.wallMs()), reporter.problem)
    }

    @Test
    fun theTimeOfTheServersLastAnswerIsKnownAndAMissingAnswerDoesNotCount() = runTest {
        assertNull(reporter.answeredWallMs)
        checkIn()
        val at = clocks.wallMs()
        assertEquals(at, reporter.answeredWallMs)
        clocks.advance(Config.NORMAL_INTERVAL_MS)
        checkIn(answer = null)
        assertEquals(at, reporter.answeredWallMs)
    }

    @Test
    fun afterARestartAnAnsweredListIsNotSentAgain() = runTest {
        checkIn()
        clocks.advance(Config.MINUTE_MS)
        assertNull(checkIn(reporter()).apps)
    }

    // Counts

    @Test
    fun everyBlockCarriesTheRunningTotals() = runTest {
        counts.add("com.example.chat", clocks.wallMs())
        counts.add("com.example.chat", clocks.wallMs())
        assertEquals(listOf(CountDto("com.example.chat", "2027-01-15", 2)), reporter.block().notificationCounts)
        assertEquals(listOf(CountDto("com.example.chat", "2027-01-15", 2)), reporter.block().notificationCounts)
    }

    // Do Not Disturb

    @Test
    fun doNotDisturbOnIsReported() = runTest {
        assertEquals(true, reporter.block().dndOn)
    }

    @Test
    fun doNotDisturbSeenOnIsNotSwitchedBackUntilAnAdminAsksForIt() = runTest {
        reporter.block() // on: a schedule, or one tap by accident
        env.dnd = false
        env.restoreGives = true
        assertEquals(false, reporter.block().dndOn)
        assertEquals(listOf(false, false), env.restoreAsked)
    }

    @Test
    fun onceAnAdminAsksItIsSwitchedBackAndReportedOnWhenThatWorks() = runTest {
        reporter.keepDndOn = true
        env.dnd = false
        env.restoreGives = true
        assertEquals(true, reporter.block().dndOn)
        assertEquals(listOf(true), env.restoreAsked)
    }

    @Test
    fun theAdminsChoiceSurvivesARestartAndCanBeTakenBack() = runTest {
        assertFalse(reporter.keepDndOn)
        reporter.keepDndOn = true
        assertTrue(reporter().keepDndOn)
        reporter.keepDndOn = false
        assertFalse(reporter().keepDndOn)
    }

    @Test
    fun offIsReportedWhenSwitchingItBackFails() = runTest {
        reporter.keepDndOn = true
        env.dnd = false
        assertEquals(false, reporter.block().dndOn)
    }

    @Test
    fun fromAndroid15OnTheAppDoesNotAskForDoNotDisturbBack() {
        assertTrue(DndRules.canRestore(sdk = 34))
        assertFalse(DndRules.canRestore(sdk = 35))
    }

    @Test
    fun anUnknownStateIsNotReported() = runTest {
        env.dnd = null
        assertNull(reporter.block().dndOn)
    }

    // Notification access

    @Test
    fun accessGrantedAndBoundIsReportedAsGood() = runTest {
        assertEquals(true, reporter.block().notificationAccess)
        assertEquals(0, env.rebinds)
    }

    @Test
    fun accessTakenAwayIsReportedAtOnce() = runTest {
        env.granted = false
        env.connected = false
        assertEquals(false, reporter.block().notificationAccess)
        assertEquals(0, env.rebinds)
    }

    @Test
    fun anUnboundListenerIsAskedBackAndReportedLostOnlyAfterTheGrace() = runTest {
        env.connected = false
        assertNull(reporter.block().notificationAccess)
        assertEquals(1, env.rebinds)
        clocks.advance(Config.LISTENER_GRACE_MS - 1)
        assertNull(reporter.block().notificationAccess)
        clocks.advance(1)
        assertEquals(false, reporter.block().notificationAccess)
        assertEquals(3, env.rebinds)
    }

    @Test
    fun aListenerThatComesBackStartsTheGraceAnew() = runTest {
        env.connected = false
        reporter.block()
        clocks.advance(Config.LISTENER_GRACE_MS)
        env.connected = true
        assertEquals(true, reporter.block().notificationAccess)
        env.connected = false
        assertNull(reporter.block().notificationAccess)
    }

    // The answer

    @Test
    fun clearingStartsOffWithNoMarks() {
        assertEquals(ClearingRules(false, emptyMap()), reporter.rules)
    }

    @Test
    fun theAnswerSetsTheSwitchAndTheMarksAndTheySurviveARestart() = runTest {
        val answer = CurationAnswerDto(true, mapOf("com.example.chat" to MARK_MAY_NOTIFY, "com.example.game" to MARK_SILENT))
        checkIn(answer = answer)
        assertEquals(ClearingRules(true, answer.marks), reporter.rules)
        assertEquals(1, env.rulesChanges)
        assertEquals(ClearingRules(true, answer.marks), reporter().rules)
    }

    @Test
    fun noAnswerKeepsTheSwitchAndTheMarks() = runTest {
        val answer = CurationAnswerDto(true, mapOf("com.example.chat" to MARK_MAY_NOTIFY))
        checkIn(answer = answer)
        clocks.advance(Config.NORMAL_INTERVAL_MS)
        checkIn(answer = null)
        assertEquals(ClearingRules(true, answer.marks), reporter.rules)
        assertEquals(1, env.rulesChanges)
    }

    @Test
    fun anUnchangedAnswerWritesNothingAndJudgesNothingAgain() = runTest {
        checkIn()
        clocks.advance(Config.NORMAL_INTERVAL_MS)
        val writes = store.writes
        checkIn()
        assertEquals(writes, store.writes)
        assertEquals(0, env.rulesChanges)
    }

    @Test
    fun unreadableStoredRulesClearNothing() {
        store.put("rules", "not json")
        assertEquals(ClearingRules(false, emptyMap()), reporter().rules)
    }
}
