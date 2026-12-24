package dev.mamatracker.app

import android.content.Context
import android.os.SystemClock
import dev.mamatracker.app.core.CurationReporter
import dev.mamatracker.app.core.FallbackQueueStore
import dev.mamatracker.app.core.FixFactory
import dev.mamatracker.app.core.ModeController
import dev.mamatracker.app.core.NotificationCounts
import dev.mamatracker.app.core.QueueStore
import dev.mamatracker.app.core.SwitchOffAnnouncement
import dev.mamatracker.app.core.SwitchOffMarker
import dev.mamatracker.app.core.TickEnv
import dev.mamatracker.app.core.TickRunner
import dev.mamatracker.app.core.TickSchedule
import dev.mamatracker.app.core.TickStamp
import dev.mamatracker.app.core.Uploader
import dev.mamatracker.app.data.QueueDatabase
import dev.mamatracker.app.data.RoomQueueStore
import dev.mamatracker.app.platform.Alarms
import dev.mamatracker.app.platform.AndroidClocks
import dev.mamatracker.app.platform.AppPrefs
import dev.mamatracker.app.platform.FusedLocationSource
import dev.mamatracker.app.platform.HttpTransport
import dev.mamatracker.app.platform.KeystoreTokenStore
import dev.mamatracker.app.platform.PhoneCuration
import dev.mamatracker.app.platform.PrefsKeyValueStore
import dev.mamatracker.app.platform.StatusMonitor
import dev.mamatracker.app.platform.TokenStore
import dev.mamatracker.app.platform.bootCount
import kotlinx.coroutines.CoroutineScope

/** The one place objects are built. One instance per process, held by [App]. [scope] lives as long as the process. */
class Graph(app: Context, scope: CoroutineScope) {
    val clocks = AndroidClocks
    val prefs = AppPrefs(app)
    val tokens: TokenStore = KeystoreTokenStore(app)
    val queue: QueueStore = FallbackQueueStore(RoomQueueStore(QueueDatabase.open(app).dao()))
    val mode = ModeController(clocks)
    val status = StatusMonitor(app, prefs, tokens) { LocationService.running }

    // Curation (docs/curation/contract.md). It keeps its state in a file of its own.
    private val curationStore = PrefsKeyValueStore(app, "curation")
    val counts = NotificationCounts(curationStore)
    val phone = PhoneCuration(app, CurationListener.link(app))
    val curation = CurationReporter(phone, curationStore, counts, clocks, app.packageName)

    private val transport = HttpTransport(tokens)
    private val switchOff = SwitchOffMarker(clocks)
    val uploader = Uploader(queue, transport, status, prefs, mode, clocks, scope, curation, switchOff)
    val factory = FixFactory(clocks)
    val location = FusedLocationSource(app)

    private val tickEnv = object : TickEnv {
        override fun batteryPct() = status.batteryPct()
        override fun charging() = status.charging()
        override fun locationUsable() = status.locationUsable()
        override fun armAlarm(delayMs: Long) = Alarms.arm(app, delayMs)
        override fun stampTick() {
            prefs.tickStamp = TickStamp(SystemClock.elapsedRealtime(), bootCount(app))
        }
        override fun serviceRunning() = LocationService.running
    }

    val ticks = TickRunner(location, tickEnv, factory, TickSchedule(), queue, mode) { uploader.run() }
    val announcement =
        SwitchOffAnnouncement(switchOff, location, tickEnv, factory, queue, mode, uploader, transport, scope)
}
