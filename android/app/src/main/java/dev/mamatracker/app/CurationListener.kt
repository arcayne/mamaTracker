package dev.mamatracker.app

import android.app.Notification
import android.content.ComponentName
import android.content.Context
import android.os.Build
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import android.util.Log
import dev.mamatracker.app.core.DndRules
import dev.mamatracker.app.core.NotificationRules
import dev.mamatracker.app.core.PostedNotification
import dev.mamatracker.app.platform.ListenerLink

/**
 * Sees every notification on the phone (docs/curation/contract.md): counts them per app, and
 * clears those of strays and silent apps once the admins have switched clearing on. It also
 * notices Do Not Disturb being switched off and, if the admins have asked for that, asks for it back.
 *
 * It runs in the same process as tracking, so no callback may throw: each one is wrapped. A
 * notification's title and text are never read, logged, stored or sent.
 */
class CurationListener : NotificationListenerService() {
    private val graph by lazy { App.graph(this) }
    /** Keys of what is showing, to tell a new notification from a change to one. Main thread only. */
    private val showing = HashSet<String>()

    override fun onListenerConnected() = guarded {
        live = this
        showing.clear()
        activeNotifications?.forEach { showing += it.key }
        sweep()
        dndChanged(currentInterruptionFilter)
    }

    override fun onListenerDisconnected() {
        if (live === this) live = null
    }

    override fun onDestroy() {
        if (live === this) live = null
        super.onDestroy()
    }

    override fun onNotificationPosted(sbn: StatusBarNotification?) = guarded {
        if (sbn == null) return@guarded
        val posted = describe(sbn, update = !showing.add(sbn.key))
        if (NotificationRules.counts(posted)) graph.counts.add(posted.pkg, graph.clocks.wallMs())
        if (clears(posted)) cancelNotification(sbn.key)
    }

    override fun onNotificationRemoved(sbn: StatusBarNotification?) = guarded {
        if (sbn != null) showing -= sbn.key
    }

    override fun onInterruptionFilterChanged(interruptionFilter: Int) = guarded { dndChanged(interruptionFilter) }

    private fun dndChanged(filter: Int) {
        when (filter) {
            INTERRUPTION_FILTER_UNKNOWN -> Unit
            INTERRUPTION_FILTER_ALL -> {
                if (graph.curation.keepDndOn) restoreDnd()
                // The check-in reads the state again, and tells the admins if it is still off. Not
                // before setup is finished: this must never be what starts the tracking service.
                if (graph.prefs.setupDone) LocationService.send(this, LocationService.ACTION_CHECK_IN)
            }
            else -> Unit
        }
    }

    /** Asks for Do Not Disturb back. False where Android would not give back the one set by hand. */
    private fun restoreDnd(): Boolean {
        if (!DndRules.canRestore(Build.VERSION.SDK_INT)) return false
        requestInterruptionFilter(INTERRUPTION_FILTER_PRIORITY)
        return true
    }

    /** Clears what is showing and should not be: after connecting, and when the switch or a mark changes. */
    private fun sweep() = guarded {
        activeNotifications?.forEach { if (clears(describe(it, update = true))) cancelNotification(it.key) }
    }

    private fun clears(posted: PostedNotification): Boolean =
        NotificationRules.clears(posted, graph.curation.rules, graph.phone.isSystem(posted.pkg), packageName)

    /** The few facts the rules need. Nothing of what the notification says. */
    private fun describe(sbn: StatusBarNotification, update: Boolean) = PostedNotification(
        pkg = sbn.packageName,
        ongoing = sbn.isOngoing,
        groupSummary = (sbn.notification.flags and Notification.FLAG_GROUP_SUMMARY) != 0,
        clearable = sbn.isClearable,
        update = update,
        onlyAlertOnce = (sbn.notification.flags and Notification.FLAG_ONLY_ALERT_ONCE) != 0,
    )

    companion object {
        /** The bound listener, or null. Android binds one at a time. */
        @Volatile
        private var live: CurationListener? = null

        private inline fun guarded(work: () -> Unit) {
            try {
                work()
            } catch (e: Exception) {
                Log.e("mamatracker", "curation listener failed", e)
            }
        }

        fun link(context: Context): ListenerLink = object : ListenerLink {
            override val component = ComponentName(context, CurationListener::class.java)
            override fun connected() = live != null
            override fun restoreDnd(): Boolean {
                val listener = live ?: return false
                var asked = false
                guarded { asked = listener.restoreDnd() }
                return asked
            }

            override fun sweep() {
                live?.sweep()
            }
        }
    }
}
