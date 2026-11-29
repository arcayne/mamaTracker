package dev.mamatracker.app

import android.util.Log
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull

/**
 * The `check_in` data message (spec 6.4) carries no mode: it only makes the phone check in now.
 * The mode comes back in the `ingest` response.
 */
class CommandReceiver : FirebaseMessagingService() {
    override fun onMessageReceived(message: RemoteMessage) {
        if (message.data["type"] != "check_in") return
        // A high-priority push may start the service even if it was killed, also with location off: it then
        // checks in, and it ticks as soon as location is switched back on. send() returns false when the
        // permission does not allow it.
        checkIn(useService = true)
    }

    /**
     * The new token is sent at once, so the server's pushes do not go to the old one: from the service
     * when it runs, and otherwise from here.
     */
    override fun onNewToken(token: String) {
        checkIn(useService = LocationService.running)
    }

    private fun checkIn(useService: Boolean) {
        // This runs on a plain executor thread: an exception escaping here would end the process,
        // and with it a running LocationService. Log it instead; the watchdog is the backstop.
        try {
            if (useService && LocationService.send(this, LocationService.ACTION_CHECK_IN)) return
            // The service cannot run (permission lost) or is not running. Check in from here. The cycle runs in
            // the app's scope, so the timeout only ends this wait, within Android's budget for this call: the
            // request is still sent.
            runBlocking { withTimeoutOrNull(18_000L) { App.graph(this@CommandReceiver).uploader.run() } }
        } catch (e: Exception) {
            Log.e("mamatracker", "check-in failed", e)
        }
    }
}
