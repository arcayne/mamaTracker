package dev.mamatracker.spike

import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import java.time.Instant

/** Logs every FCM data message with its delay, and every new token. */
class PushService : FirebaseMessagingService() {
    override fun onNewToken(token: String) {
        SpikeLog.event(this, "FCM_TOKEN", token)
    }

    override fun onMessageReceived(message: RemoteMessage) {
        val now = System.currentTimeMillis()
        val sentAt = message.data["sent_at"] ?: ""
        val delayMs = try {
            now - Instant.parse(sentAt).toEpochMilli()
        } catch (e: Exception) {
            -1L
        }
        SpikeLog.event(
            this, "FCM",
            "received type=${message.data["type"]} sent_at=$sentAt delay_ms=$delayMs fcm_delay_ms=${now - message.sentTime} " +
                "prio=${name(message.priority)} orig_prio=${name(message.originalPriority)}",
        )
        SpikeLog.event(this, "PROBE", "after_push ${SpikeService.probe()}")
    }

    private fun name(priority: Int): String = when (priority) {
        RemoteMessage.PRIORITY_HIGH -> "high"
        RemoteMessage.PRIORITY_NORMAL -> "normal"
        else -> "unknown"
    }
}
