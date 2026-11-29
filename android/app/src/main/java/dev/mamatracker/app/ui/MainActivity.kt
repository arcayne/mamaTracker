package dev.mamatracker.app.ui

import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.view.MotionEvent
import androidx.activity.ComponentActivity
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import dev.mamatracker.app.App
import dev.mamatracker.app.LocationService
import dev.mamatracker.app.R
import dev.mamatracker.app.core.Config
import dev.mamatracker.app.core.HerScreen
import dev.mamatracker.app.core.QueuedEvent
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import java.util.UUID

/** Her screen (spec 5.6). */
class MainActivity : ComponentActivity() {
    private val graph by lazy { App.graph(this) }
    private lateinit var view: HerScreenView
    private val main = Handler(Looper.getMainLooper())
    private val openSetup = Runnable { startActivity(Intent(this, SetupActivity::class.java)) }
    private var pendingPressWallMs: Long? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (!graph.prefs.setupDone) {
            startActivity(Intent(this, SetupActivity::class.java))
            finish()
            return
        }
        // Opening her screen also restarts tracking if Android stopped it (a force stop, for example).
        if (graph.status.locationUsable() && !LocationService.running) LocationService.send(this, LocationService.ACTION_START)
        setContentView(R.layout.activity_main)
        view = HerScreenView(findViewById(android.R.id.content))
        view.sos.onConfirmed = ::pressSos
        view.call1.setOnClickListener { call(0) }
        view.call2.setOnClickListener { call(1) }
        holdStatusLineForSetup()

        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.RESUMED) {
                launch {
                    while (true) {
                        render()
                        delay(5_000)
                    }
                }
                // When the service cannot run, an SOS is resent from here while her screen is open (spec 5.5).
                // The upload runs beside the loop, in the app scope, so a slow cycle never delays the next retry.
                launch {
                    while (true) {
                        delay(Config.SOS_RETRY_MS)
                        if (graph.mode.hasUnconfirmed() && !LocationService.running) {
                            (application as App).scope.launch { withUploadLock { graph.uploader.run() } }
                        }
                    }
                }
            }
        }
    }

    private fun render() {
        val now = graph.clocks.wallMs()
        val press = listOfNotNull(graph.prefs.latestSosPressWallMs, pendingPressWallMs).maxOrNull()
        view.render(
            HerScreen.status(now, press, graph.status.phoneState()),
            HerScreen.sosButtonEnabled(now, press),
            graph.prefs.contacts,
        )
    }

    private fun pressSos() {
        val now = graph.clocks.wallMs()
        pendingPressWallMs = now // her screen changes at once, from memory
        render()
        val app = application as App
        app.scope.launch {
            // Held to the end, so the CPU cannot sleep mid-upload once her screen turns off.
            withUploadLock {
                val position = try {
                    withTimeoutOrNull(500L) { graph.location.lastKnown() }
                } catch (e: Exception) {
                    null
                }
                val ageMs = position?.let { (SystemClock.elapsedRealtimeNanos() - it.elapsedNanos) / 1_000_000L }
                graph.queue.addEvent(
                    QueuedEvent(
                        id = UUID.randomUUID().toString(), pressedAtWallMs = now,
                        lat = position?.lat, lon = position?.lon, accuracyM = position?.accuracyM,
                        locationTimeWallMs = ageMs?.let { graph.clocks.wallMs() - it },
                    ),
                )
                graph.prefs.latestSosPressWallMs = now // saved only once the event is stored, so it survives a restart
                graph.mode.onSosPressed(now) // after the event is queued, so no upload can release the hold early
                LocationService.send(app, LocationService.ACTION_SOS)
                graph.uploader.run() // also from here, in case the service cannot run
            }
        }
    }

    /** The uploads started from her screen hold a wake lock of their own, as the service's do. */
    private suspend fun <T> withUploadLock(block: suspend () -> T): T {
        val lock = applicationContext.getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "mamatracker:screen")
            .apply {
                setReferenceCounted(false)
                acquire(Config.UPLOAD_WAKE_LOCK_MS)
            }
        try {
            return block()
        } finally {
            if (lock.isHeld) lock.release()
        }
    }

    private fun call(index: Int) {
        val contact = graph.prefs.contacts.getOrNull(index) ?: return
        val canCall = ContextCompat.checkSelfPermission(this, Manifest.permission.CALL_PHONE) == PackageManager.PERMISSION_GRANTED
        try {
            startActivity(HerScreenView.callIntent(contact.number, canCall))
        } catch (e: Exception) {
            try {
                startActivity(HerScreenView.callIntent(contact.number, canCall = false))
            } catch (e2: Exception) {
                // No dialer: nothing to open.
            }
        }
    }

    /** A hold interrupted without ACTION_CANCEL (a call, the screen turning off) never opens setup later. */
    override fun onPause() {
        main.removeCallbacks(openSetup)
        super.onPause()
    }

    /** Admins open setup by holding the status line for 5 seconds. Her screen shows no button for it. */
    @SuppressLint("ClickableViewAccessibility")
    private fun holdStatusLineForSetup() {
        view.status.setOnTouchListener { _, event ->
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> main.postDelayed(openSetup, Config.ADMIN_HOLD_MS)
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> main.removeCallbacks(openSetup)
            }
            true
        }
    }
}
