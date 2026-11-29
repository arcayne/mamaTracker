package dev.mamatracker.spike

import android.Manifest
import android.app.Activity
import android.app.AlarmManager
import android.app.KeyguardManager
import android.app.NotificationManager
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Typeface
import android.location.LocationManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.content.FileProvider
import com.google.android.gms.common.GoogleApiAvailability
import com.google.firebase.messaging.FirebaseMessaging

/** Owner-facing screen: setup checklist with deep links, a few test buttons, and the log. */
class MainActivity : Activity() {
    private lateinit var rows: LinearLayout
    private lateinit var logView: TextView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        rows = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        logView = TextView(this).apply {
            typeface = Typeface.MONOSPACE
            textSize = 9f
            setTextIsSelectable(true)
        }
        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(24, 24, 24, 24)
            addView(rows)
            addView(logView)
        }
        setContentView(ScrollView(this).apply { fitsSystemWindows = true; addView(column) })
        FirebaseMessaging.getInstance().token
            .addOnSuccessListener { token -> SpikeLog.event(this, "FCM_TOKEN", token); render() }
            .addOnFailureListener { e -> SpikeLog.event(this, "FCM_TOKEN_ERROR", "${e.javaClass.simpleName}: ${e.message}"); render() }
    }

    override fun onResume() {
        super.onResume()
        render()
    }

    private fun granted(permission: String) = checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

    private fun checks(): Map<String, Boolean> = linkedMapOf(
        "fine" to granted(Manifest.permission.ACCESS_FINE_LOCATION),
        "background" to granted(Manifest.permission.ACCESS_BACKGROUND_LOCATION),
        "notifications" to getSystemService(NotificationManager::class.java).areNotificationsEnabled(),
        "battery_exempt" to getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(packageName),
        "exact_alarm" to getSystemService(AlarmManager::class.java).canScheduleExactAlarms(),
        "location_on" to getSystemService(LocationManager::class.java).isLocationEnabled,
    )

    private fun render() {
        val c = checks()
        val pkg = Uri.parse("package:$packageName")
        rows.removeAllViews()
        row("1. Location: Precise, While using the app", c.getValue("fine")) {
            requestPermissions(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION), 1)
        }
        row("2. Location: Allow all the time (do row 1 first)", c.getValue("background")) {
            if (c.getValue("fine")) requestPermissions(arrayOf(Manifest.permission.ACCESS_BACKGROUND_LOCATION), 2)
        }
        row("3. Notifications allowed", c.getValue("notifications")) {
            if (Build.VERSION.SDK_INT >= 33) requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 3)
            else open(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, packageName))
        }
        row("4. Battery optimisation off for this app", c.getValue("battery_exempt")) {
            open(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, pkg))
        }
        row("5. Exact alarms allowed", c.getValue("exact_alarm")) {
            open(Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, pkg))
        }
        row("6. Phone location switched on", c.getValue("location_on")) {
            open(Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS))
        }
        row("7. Test service running (tap to start)", SpikeService.running) { startTest() }
        button("App settings page (OnePlus steps, or to fix a row by hand)") {
            open(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, pkg))
        }
        button("Alarm interval: ${AlarmReceiver.intervalMin(this)} min (tap to switch 60 / 2)") {
            AlarmReceiver.setIntervalMin(this, if (AlarmReceiver.intervalMin(this) == 60) 2 else 60)
            if (SpikeService.running) AlarmReceiver.arm(this)
            render()
        }
        button("Mark (adds a line to the log)") { SpikeLog.event(this, "MARK", "button"); render() }
        button("Refresh") { render() }
        button("Share log") { shareLog() }
        logView.text = SpikeLog.newestFirst(this, 200)
    }

    private fun row(label: String, done: Boolean, action: () -> Unit) = button((if (done) "[OK] " else "[  ] ") + label, action)

    private fun button(label: String, action: () -> Unit) {
        rows.addView(Button(this).apply { text = label; isAllCaps = false; setOnClickListener { action() } })
    }

    /** Opens a settings screen. If this phone does not have that screen, opens the app's own settings page. */
    private fun open(intent: Intent) {
        try {
            startActivity(intent)
        } catch (e: Exception) {
            startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName")))
        }
    }

    private fun startTest() {
        val play = GoogleApiAvailability.getInstance().isGooglePlayServicesAvailable(this)
        SpikeLog.event(
            this, "DEVICE",
            "maker=${Build.MANUFACTURER} model=${Build.MODEL} android=${Build.VERSION.RELEASE} sdk=${Build.VERSION.SDK_INT} " +
                "build=${Build.DISPLAY} screen_lock=${getSystemService(KeyguardManager::class.java).isDeviceSecure} " +
                "play_services=${if (play == 0) "ok" else "code_$play"}",
        )
        SpikeLog.event(this, "SETUP", checks().entries.joinToString(" ") { "${it.key}=${it.value}" })
        SpikeService.start(this, SpikeService.ACTION_START, "button")
        rows.postDelayed({ render() }, 1500)
    }

    private fun shareLog() {
        val uri = FileProvider.getUriForFile(this, "$packageName.files", SpikeLog.file(this))
        val send = Intent(Intent.ACTION_SEND)
            .setType("text/plain")
            .putExtra(Intent.EXTRA_STREAM, uri)
            .putExtra(Intent.EXTRA_SUBJECT, "MT Spike log")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        startActivity(Intent.createChooser(send, "Share log"))
    }
}
