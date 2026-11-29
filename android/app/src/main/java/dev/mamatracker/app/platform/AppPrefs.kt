package dev.mamatracker.app.platform

import android.content.Context
import androidx.core.content.edit
import dev.mamatracker.app.core.TickStamp
import dev.mamatracker.app.core.UploadCounters

data class Contact(val name: String, val number: String)

/** Small state that must survive a restart. Contacts stay on the phone (spec 5.6). */
class AppPrefs(context: Context) : UploadCounters {
    private val p = context.getSharedPreferences("app", Context.MODE_PRIVATE)

    override var rejectedCount: Int
        get() = p.getInt("rejected_count", 0)
        set(v) = p.edit { putInt("rejected_count", v) }

    override var tokenRejected: Boolean
        get() = p.getBoolean("token_rejected", false)
        set(v) = p.edit { putBoolean("token_rejected", v) }

    override var lastOkWallMs: Long
        get() = p.getLong("last_ok", 0L)
        set(v) = p.edit { putLong("last_ok", v) }

    /** For her screen: the SOS message lasts 30 minutes after this, also across a restart (spec 5.5). */
    var latestSosPressWallMs: Long?
        get() = p.getLong("sos_press", -1L).takeIf { it >= 0 }
        set(v) = p.edit { if (v == null) remove("sos_press") else putLong("sos_press", v) }

    var tickStamp: TickStamp?
        get() = if (p.contains("tick_er")) TickStamp(p.getLong("tick_er", 0L), p.getInt("tick_boot", 0)) else null
        set(v) = p.edit {
            if (v == null) remove("tick_er").remove("tick_boot") else putLong("tick_er", v.elapsedMs).putInt("tick_boot", v.bootCount)
        }

    var contacts: List<Contact>
        get() = (1..2).mapNotNull { i ->
            val name = p.getString("contact${i}_name", "") ?: ""
            val number = p.getString("contact${i}_number", "") ?: ""
            if (name.isBlank() || number.isBlank()) null else Contact(name, number)
        }
        set(v) = p.edit {
            val kept = v.filter { it.name.isNotBlank() && it.number.isNotBlank() }
            for (i in 1..2) {
                putString("contact${i}_name", kept.getOrNull(i - 1)?.name?.trim() ?: "")
                putString("contact${i}_number", kept.getOrNull(i - 1)?.number?.trim() ?: "")
            }
        }

    var setupDone: Boolean
        get() = p.getBoolean("setup_done", false)
        set(v) = p.edit { putBoolean("setup_done", v) }

    /** Setup rows the app cannot check by itself; the admin ticks them. */
    var manualRowsDone: Set<String>
        get() = p.getStringSet("manual_rows", emptySet()) ?: emptySet()
        set(v) = p.edit { putStringSet("manual_rows", v) }
}
