package dev.mamatracker.app.ui

import android.Manifest
import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.text.InputType
import android.view.View
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.lifecycle.lifecycleScope
import dev.mamatracker.app.App
import dev.mamatracker.app.BuildConfig
import dev.mamatracker.app.LocationService
import dev.mamatracker.app.core.ClearingRules
import dev.mamatracker.app.core.CurationProblem
import dev.mamatracker.app.core.DndRules
import dev.mamatracker.app.core.CycleResult
import dev.mamatracker.app.core.DeviceToken
import dev.mamatracker.app.platform.Contact
import kotlinx.coroutines.launch
import java.text.DateFormat
import java.util.Date

/** One-time admin checklist (spec 5.7). Texts are English and live here, not in her strings file. */
class SetupActivity : ComponentActivity() {
    private val graph by lazy { App.graph(this) }
    private lateinit var list: LinearLayout
    private lateinit var finishButton: Button
    private val rows = mutableListOf<Pair<TextView, () -> Boolean>>()
    /** Rows that do not hold back Finish: curation must never stand in the way of tracking. */
    private val optional = mutableSetOf<TextView>()
    private lateinit var curationState: TextView
    private lateinit var curationTrace: TextView
    private lateinit var keepDndBox: CheckBox

    /**
     * The curation rows change with the checklist in front: the listener binds a moment after
     * access is given, and Do Not Disturb can be switched from the quick settings, which does not
     * pause this screen. So they are read again every [CURATION_REFRESH_MS] while it is in front.
     */
    private val handler = Handler(Looper.getMainLooper())
    private val curationTick = object : Runnable {
        override fun run() {
            refreshCuration()
            handler.postDelayed(this, CURATION_REFRESH_MS)
        }
    }

    private val askPermissions = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { results ->
        // Denied with no rationale: Android shows no dialog any more, so the button would do nothing.
        val stuck = results.filter { (p, ok) -> !ok && !shouldShowRequestPermissionRationale(p) }.keys
        if (stuck.isNotEmpty()) {
            toast("Android will not ask again for ${stuck.joinToString { it.substringAfterLast('.') }}: allow it on the app info page, under Permissions.")
            openSettings(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null)))
        }
        refresh()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        list = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(32, 32, 32, 32) }
        setContentView(ScrollView(this).apply { addView(list) })
        title("mamaTracker setup, version ${BuildConfig.VERSION_NAME}. For the admins: she never needs this screen.")

        row("1. Play Protect", { true },
            note("If Play Protect warned about this hand-installed app, you chose \"Install anyway\". Nothing to do here."))

        row("2. Location: \"Allow all the time\", with Precise on, and location switched on", ::locationOk,
            button("Allow location") {
                if (!granted(Manifest.permission.ACCESS_FINE_LOCATION)) {
                    askPermissions.launch(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION))
                } else {
                    // Android 11 and later send this one to the settings page: choose "Allow all the time".
                    askPermissions.launch(arrayOf(Manifest.permission.ACCESS_BACKGROUND_LOCATION))
                }
            },
            button("Location settings") { openSettings(Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS)) })

        row("3. Notifications allowed", { granted(Manifest.permission.POST_NOTIFICATIONS) },
            button("Allow notifications") { askPermissions.launch(arrayOf(Manifest.permission.POST_NOTIFICATIONS)) })

        row("4. Battery optimisation off for this app", { graph.status.batteryExempt() },
            button("Turn it off") { openBatteryExemption() })

        row("5. \"Pause app activity if unused\" off", { packageManager.isAutoRevokeWhitelisted },
            button("Open the setting") {
                openSettings(Intent(Intent.ACTION_AUTO_REVOKE_PERMISSIONS, Uri.fromParts("package", packageName, null)))
            })

        row("6. OnePlus steps (tick when done)", { "oneplus" in graph.prefs.manualRowsDone },
            note(ONEPLUS_STEPS),
            button("App info page") {
                openSettings(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null)))
            },
            manualTick("oneplus", "All three are done"))

        val contactFields = (0..1).flatMap { i ->
            val c = graph.prefs.contacts.getOrNull(i)
            listOf(
                field("Contact ${i + 1} name", c?.name, InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_WORDS),
                field("Contact ${i + 1} phone number", c?.number, InputType.TYPE_CLASS_PHONE),
            )
        }
        row("7. Family contacts: one or two", { graph.prefs.contacts.isNotEmpty() },
            *contactFields.toTypedArray(),
            button("Save contacts") {
                val v = contactFields.map { it.text.toString() }
                // A contact with only a name or only a number is not saved: say so, since row 7 ticks with one.
                for (i in 0..1) {
                    if (v[2 * i].isBlank() != v[2 * i + 1].isBlank()) {
                        toast("Contact ${i + 1} needs both a name and a number; it was not saved.")
                    }
                }
                graph.prefs.contacts = listOf(Contact(v[0], v[1]), Contact(v[2], v[3]))
                refresh()
            })

        row("8. Phone calls allowed (test each call button after Finish)", { granted(Manifest.permission.CALL_PHONE) },
            button("Allow phone calls") { askPermissions.launch(arrayOf(Manifest.permission.CALL_PHONE)) },
            note("After Finish, press each call button on her screen. Then hold the status line for 5 seconds and tick this box. It does not block Finish."),
            manualTick("calls", "Each call button rang the right person"))

        val tokenField = field("Device token (20 characters)", null,
            InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS or InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD)
        row("9. Device token entered and accepted by the server", ::tokenOk,
            note("From create-device on the laptop. Type it here; never send it in a chat."),
            tokenField,
            button("Save and check") {
                val token = DeviceToken.normalize(tokenField.text.toString())
                if (!DeviceToken.isPlausible(token)) {
                    toast("That is not a device token: 20 letters and digits, without 0, 1, I or O.")
                    return@button
                }
                try {
                    graph.tokens.save(token)
                } catch (e: Exception) {
                    toast("Could not store the token on this phone.")
                    return@button
                }
                graph.prefs.tokenRejected = false
                graph.prefs.lastOkWallMs = 0L
                tokenField.setText("")
                check()
            })

        val pingResult = note("")
        row("10. Test ping received by the server", ::pingOk, pingResult,
            button("Send test ping") { check(pingResult) })

        curationState = note("")
        curationTrace = note("")
        optionalRow("11. Curation: notification access for this app", { graph.phone.accessGranted() },
            note("Optional; it does not block Finish. With it the app counts the notifications of each app and, once " +
                "clearing is switched on from the web page, clears those of silent apps and of apps nobody has marked. " +
                "What a notification says never leaves the phone."),
            button("Notification access settings") { openSettings(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)) },
            curationState,
            curationTrace)

        val canRestore = DndRules.canRestore(Build.VERSION.SDK_INT)
        val dndTexts = dndTexts(canRestore)
        val dndParts = mutableListOf<View>(note(dndTexts[0]))
        if (canRestore) {
            keepDndBox = CheckBox(this).apply {
                text = dndTexts[1]
                isChecked = graph.curation.keepDndOn
                setOnCheckedChangeListener { _, on ->
                    graph.curation.keepDndOn = on
                    refresh()
                }
            }
            dndParts += keepDndBox
        }
        dndParts += note(dndTexts.last())
        dndParts += button("Do Not Disturb settings") { openSettings(Intent(Settings.ACTION_ZEN_MODE_PRIORITY_SETTINGS)) }
        optionalRow("12. Curation: Do Not Disturb is on", { graph.phone.dndNow() == true }, *dndParts.toTypedArray())

        finishButton = button("Finish setup") {
            graph.prefs.setupDone = true
            LocationService.send(this, LocationService.ACTION_START)
            startActivity(Intent(this, MainActivity::class.java))
            finish()
        }
        list.addView(finishButton)
    }

    override fun onResume() {
        super.onResume()
        refresh()
        handler.removeCallbacks(curationTick)
        handler.postDelayed(curationTick, CURATION_REFRESH_MS)
    }

    override fun onPause() {
        handler.removeCallbacks(curationTick)
        super.onPause()
    }

    private fun locationOk() = graph.status.locationUsable()
    private fun tokenOk() = graph.tokens.get() != null && !graph.prefs.tokenRejected && graph.prefs.lastOkWallMs > 0
    private fun pingOk() = graph.prefs.lastOkWallMs > graph.clocks.wallMs() - 10 * 60_000L

    private fun check(result: TextView? = null) {
        lifecycleScope.launch {
            val startedWallMs = graph.clocks.wallMs()
            val r = graph.uploader.run()
            val text = when (r) {
                // DONE also covers a cycle whose only requests were refused backlog batches (400): no 200 came.
                CycleResult.DONE -> if (graph.prefs.lastOkWallMs >= startedWallMs) {
                    "Server answered at ${DateFormat.getTimeInstance().format(Date(graph.prefs.lastOkWallMs))}."
                } else {
                    "No confirmed answer from the server; try again."
                }
                CycleResult.UNAUTHORIZED -> "The server does not know this token. Check it, or make a new one with create-device --rotate."
                CycleResult.NO_TOKEN -> "No token saved yet: row 9."
                CycleResult.FAILED -> "No answer from the server. Check the internet connection and try again."
            }
            result?.text = text
            toast(text)
            refresh()
        }
    }

    @SuppressLint("BatteryLife") // a hand-installed tracking app is the case this intent exists for
    private fun openBatteryExemption() {
        openSettings(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.fromParts("package", packageName, null)))
    }

    /** A settings page this phone lacks falls back to the app info page, and never crashes setup. */
    private fun openSettings(intent: Intent) {
        try {
            startActivity(intent)
        } catch (e: ActivityNotFoundException) {
            try {
                startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null)))
            } catch (e2: ActivityNotFoundException) {
                toast("This phone has no such settings page; find it by hand.")
            }
        }
    }

    private fun refresh() {
        for ((label, ok) in rows) if (label !in optional) show(label, ok())
        if (::finishButton.isInitialized) {
            finishButton.isEnabled = canFinish(rows.map { (label, ok) -> (label in optional) to (label in optional || ok()) })
        }
        refreshCuration()
    }

    /** The curation rows and what belongs to them. Cheap, since it runs every second: no row of tracking is read. */
    private fun refreshCuration() {
        for ((label, ok) in rows) if (label in optional) show(label, ok())
        if (::curationState.isInitialized) {
            curationState.setIfChanged(curationText(graph.phone.listenerConnected(), graph.curation.rules))
            curationTrace.setIfChanged(traceText(graph.curation.answeredWallMs, graph.curation.problem, ::time))
        }
        // Ticked only with Do Not Disturb set and on, so the tick is never what first switches it on.
        if (::keepDndBox.isInitialized) keepDndBox.isEnabled = keepDndBox.isChecked || graph.phone.dndNow() == true
    }

    private fun show(label: TextView, done: Boolean) = label.setIfChanged((if (done) "[OK] " else "[  ] ") + label.tag)

    /** Setting a text lays the screen out again, so an unchanged one is left alone. */
    private fun TextView.setIfChanged(next: String) {
        if (text.toString() != next) text = next
    }

    private fun time(wallMs: Long): String = DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT).format(Date(wallMs))

    private fun granted(p: String) = ContextCompat.checkSelfPermission(this, p) == PackageManager.PERMISSION_GRANTED

    private fun row(title: String, ok: () -> Boolean, vararg parts: View) {
        val label = TextView(this).apply {
            tag = title
            textSize = 18f
            setPadding(0, 40, 0, 8)
        }
        list.addView(label)
        parts.forEach { list.addView(it) }
        rows += label to ok
    }

    private fun optionalRow(title: String, ok: () -> Boolean, vararg parts: View) {
        row(title, ok, *parts)
        optional += rows.last().first
    }

    private fun title(text: String) = list.addView(TextView(this).apply { this.text = text; textSize = 20f })
    private fun note(text: String) = TextView(this).apply { this.text = text; textSize = 15f }
    private fun button(text: String, onClick: () -> Unit) = Button(this).apply { this.text = text; setOnClickListener { onClick() } }
    private fun field(hint: String, value: String?, type: Int) = EditText(this).apply { this.hint = hint; inputType = type; setText(value ?: "") }

    private fun manualTick(key: String, text: String) = CheckBox(this).apply {
        this.text = text
        isChecked = key in graph.prefs.manualRowsDone
        setOnCheckedChangeListener { _, on ->
            graph.prefs.manualRowsDone = if (on) graph.prefs.manualRowsDone + key else graph.prefs.manualRowsDone - key
            refresh()
        }
    }

    private fun toast(text: String) = Toast.makeText(this, text, Toast.LENGTH_LONG).show()

    companion object {
        const val CURATION_REFRESH_MS = 1_000L

        /** Finish needs every row done except the optional ones. Each pair: optional, done. */
        fun canFinish(rows: List<Pair<Boolean, Boolean>>): Boolean = rows.all { (optional, done) -> optional || done }

        /**
         * Row 12's texts: the note, then the box (only where the app can switch Do Not Disturb back
         * on, [DndRules.canRestore]), then what the admin needs to know about it.
         */
        fun dndTexts(canRestore: Boolean): List<String> =
            listOf("Optional; it does not block Finish. Set it by hand, with its exceptions. This app tells the admins when it finds it off.") +
                if (canRestore) {
                    listOf(
                        "Keep it on: switch it back on whenever it is off",
                        "Tick the box once Do Not Disturb is set the way it should stay. To leave it off for a while, untick the box first.",
                    )
                } else {
                    listOf("On Android 15 and later an app cannot switch it back on, so this app only tells the admins.")
                }

        /** What the admin can check on the visit: is the listener running, and what did the server last say. */
        fun curationText(connected: Boolean, rules: ClearingRules): String =
            "Listener ${if (connected) "running" else "not running"}. " +
                "Clearing ${if (rules.clearing) "on" else "off"}. " +
                "Marks received: ${rules.marks.size}."

        /**
         * What the admin cannot see anywhere else on the phone: whether the server answers the
         * curation reports, and the last thing about curation that did not work, with its time.
         */
        fun traceText(answeredWallMs: Long?, problem: CurationProblem?, time: (Long) -> String): String =
            (answeredWallMs?.let { "Last answer from the server: ${time(it)}." } ?: "No answer from the server since the app started.") +
                (problem?.let { " Last problem: ${it.what} (${time(it.wallMs)})." } ?: " No problem noted.")

        /** Written for her phone: OnePlus 9 Pro, OxygenOS 14, menus in Spanish. See docs/device-notes.md. */
        private const val ONEPLUS_STEPS =
            "a) Settings > Battery > More settings: switch OFF \"Sleep standby optimisation\" " +
                "(in Spanish: Ajustes > Batería > Más ajustes > \"Optimización en reposo\"). " +
                "Without this the phone drops its internet from about midnight to 6:00.\n" +
                "b) App info page > Battery usage: allow background activity, and allow auto-launch.\n" +
                "c) Open recent apps, tap the three dots on this app's card (or long-press it) and choose Lock."
    }
}
