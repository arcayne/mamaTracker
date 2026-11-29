package dev.mamatracker.app.ui

import android.content.Intent
import android.net.Uri
import android.view.View
import android.widget.Button
import android.widget.TextView
import dev.mamatracker.app.R
import dev.mamatracker.app.core.HerStatus
import dev.mamatracker.app.platform.Contact

/** Binds her screen. Nothing is hidden, added or moved between states; only the status text changes. */
class HerScreenView(root: View) {
    val status: TextView = root.findViewById(R.id.status)
    val sos: HoldButton = root.findViewById(R.id.sos)
    val call1: Button = root.findViewById(R.id.call1)
    val call2: Button = root.findViewById(R.id.call2)

    fun render(state: HerStatus, sosEnabled: Boolean, contacts: List<Contact>) {
        status.setText(
            when (state) {
                HerStatus.ALL_WELL -> R.string.status_all_well
                HerStatus.SOS_SENT -> R.string.status_sos
                HerStatus.CALL_FAMILY -> R.string.status_call_family
            },
        )
        if (sos.isEnabled != sosEnabled) sos.isEnabled = sosEnabled
        bind(call1, contacts.getOrNull(0))
        bind(call2, contacts.getOrNull(1))
    }

    private fun bind(button: Button, contact: Contact?) {
        button.visibility = if (contact == null) View.GONE else View.VISIBLE
        if (contact != null) button.text = button.context.getString(R.string.call_button, contact.name)
    }

    companion object {
        /** One tap calls at once (spec 5.6). Without the permission, the dialer opens with the number. */
        fun callIntent(number: String, canCall: Boolean): Intent =
            Intent(if (canCall) Intent.ACTION_CALL else Intent.ACTION_DIAL, Uri.fromParts("tel", number, null))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
}
