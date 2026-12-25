package dev.mamatracker.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.location.LocationManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import androidx.core.content.ContextCompat
import com.google.android.gms.location.LocationCallback
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationResult
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import dev.mamatracker.app.core.Config
import dev.mamatracker.app.core.Mode
import dev.mamatracker.app.core.freshCadenceMs
import dev.mamatracker.app.platform.Alarms
import dev.mamatracker.app.platform.toSample
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/**
 * Foreground service of type `location` (spec 5.1). Owns the tick, live mode, the SOS retry
 * and the network callback. Runs one tick on ACTION_START, ACTION_TICK, or when Android restarts it;
 * a start for a check-in or an SOS only uploads.
 */
class LocationService : Service() {
    private val graph by lazy { App.graph(this) }
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate + logErrors)
    private val power by lazy { getSystemService(PowerManager::class.java) }
    private val fused by lazy { LocationServices.getFusedLocationProviderClient(this) }

    private var liveOn = false
    private var liveLock: PowerManager.WakeLock? = null
    private var liveLoop: Job? = null
    private var gotLiveLocation = false
    private var sosLoop: Job? = null
    private var netRegistered = false

    private val modeListener: () -> Unit = { scope.launch { reconcile() } }

    private val liveCallback = object : LocationCallback() {
        override fun onLocationResult(result: LocationResult) {
            val location = result.lastLocation ?: return
            gotLiveLocation = true
            scope.launch {
                withWakeLock("upload") {
                    val s = graph.status
                    val fix = graph.factory.make(location.toSample(), s.batteryPct(), s.charging(), graph.mode.effective())
                    try {
                        fix?.let { graph.queue.addFix(it) }
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        // The queue refused it (a full disk): this point is lost, the status still goes.
                    }
                    graph.uploader.run()
                }
            }
        }
    }

    private val netCallback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            scope.launch { withWakeLock("net") { graph.uploader.run() } }
        }
    }

    /** Location switched back on: tick now, so the first contact brings a current location (spec 5.2). */
    private val locationSwitch = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (graph.status.locationEnabled()) tick()
        }
    }

    /**
     * A new app: check in now, so that a stray is announced within moments and not at the next
     * hourly tick (docs/curation/contract.md). An update of an app is not a new app.
     */
    private val appInstalled = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (intent.getBooleanExtra(Intent.EXTRA_REPLACING, false)) return
            graph.curation.appInstalled()
            scope.launch { withWakeLock("upload") { graph.uploader.run() } }
        }
    }

    /**
     * The phone is switching off: one last request (low-battery design 5.4). The power-off waits while
     * the broadcast is held open, so the announcement lets go of it, and of the lock, after
     * [Config.SWITCH_OFF_WAIT_MS] at the latest. It runs in the app's scope, not here, so the end of
     * this service does not cut it short.
     */
    private val switchingOff = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            val broadcast = goAsync()
            val lock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "mamatracker:switch-off")
            lock.setReferenceCounted(false)
            lock.acquire(Config.SWITCH_OFF_WAKE_LOCK_MS)
            graph.announcement.start {
                if (lock.isHeld) lock.release()
                broadcast.finish()
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        running = true
        graph.mode.addListener(modeListener)
        // Exported for the same reason as below: only the system can send PACKAGE_ADDED.
        ContextCompat.registerReceiver(
            this, appInstalled, IntentFilter(Intent.ACTION_PACKAGE_ADDED).apply { addDataScheme("package") },
            ContextCompat.RECEIVER_EXPORTED,
        )
        // Exported because the sender is a system process. Safe: no app can send MODE_CHANGED_ACTION.
        ContextCompat.registerReceiver(
            this, locationSwitch, IntentFilter(LocationManager.MODE_CHANGED_ACTION), ContextCompat.RECEIVER_EXPORTED,
        )
        // Exported for the same reason: only the system can send ACTION_SHUTDOWN, and only to a receiver
        // registered at run time, as here.
        ContextCompat.registerReceiver(
            this, switchingOff, IntentFilter(Intent.ACTION_SHUTDOWN).apply { priority = Config.SWITCH_OFF_PRIORITY },
            ContextCompat.RECEIVER_EXPORTED,
        )
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        try {
            startForeground(NOTIFICATION_ID, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION)
        } catch (e: Exception) {
            // No location permission, or Android refused the start. The watchdog keeps reporting status.
            running = false
            stopSelf()
            return START_NOT_STICKY
        }
        when (intent?.action) {
            ACTION_TICK -> tick()
            ACTION_CHECK_IN, ACTION_SOS -> scope.launch { withWakeLock("upload") { graph.uploader.run() } }
            else -> tick() // ACTION_START, or null when Android restarts the service after a kill
        }
        reconcile()
        return START_STICKY
    }

    override fun onDestroy() {
        running = false
        graph.mode.removeListener(modeListener)
        unregisterReceiver(locationSwitch)
        unregisterReceiver(appInstalled)
        unregisterReceiver(switchingOff)
        if (liveOn) {
            fused.removeLocationUpdates(liveCallback)
            liveLock?.let { if (it.isHeld) it.release() }
        }
        unregisterNet()
        scope.cancel()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun tick() {
        scope.launch {
            withWakeLock("tick") { graph.ticks.tick() }
            reconcile()
        }
    }

    /** Brings live mode, the SOS loop and the network callback in line with the mode controller. */
    private fun reconcile() {
        val live = graph.mode.effective() == Mode.LIVE
        if (live && !liveOn) startLive() else if (!live && liveOn) stopLive()
        if (graph.mode.holdActive()) startSosLoop()
        if (graph.mode.hasUnconfirmed()) registerNet() else unregisterNet()
    }

    @SuppressLint("MissingPermission")
    private fun startLive() {
        liveOn = true
        gotLiveLocation = false
        liveLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "mamatracker:live").apply {
            setReferenceCounted(false)
            acquire(3 * Config.LIVE_INTERVAL_MS)
        }
        try {
            fused.requestLocationUpdates(
                LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, Config.LIVE_INTERVAL_MS).build(),
                liveCallback, Looper.getMainLooper(),
            )
        } catch (e: SecurityException) {
            // Permission lost: the timer below still reports status every minute.
        }
        liveLoop = scope.launch {
            // Uploads run beside the loop, never inline: a run() can wait for up to two upload cycles,
            // and the loop must still renew the wake lock every minute.
            scope.launch { withWakeLock("upload") { graph.uploader.run() } } // tell the server at once that the phone is live
            while (isActive) {
                delay(Config.LIVE_INTERVAL_MS)
                liveLock?.acquire(3 * Config.LIVE_INTERVAL_MS) // renewed each minute, never left held
                if (!gotLiveLocation) { // a stationary phone still checks in
                    scope.launch { withWakeLock("upload") { graph.uploader.run() } }
                }
                gotLiveLocation = false
                reconcile()
            }
        }
    }

    private fun stopLive() {
        liveOn = false
        fused.removeLocationUpdates(liveCallback)
        liveLoop?.cancel()
        liveLoop = null
        Alarms.arm(this, freshCadenceMs { graph.status.batteryBand() })
        val lock = liveLock // released once the upload holds a lock of its own; a new live session takes its own
        liveLock = null
        scope.launch {
            try {
                // Tell the server at once that the phone is back in normal mode. The live lock goes once
                // this upload holds its own, which it keeps until the cycle that serves it has ended.
                withWakeLock("upload") { graph.uploader.run() }
            } finally {
                if (lock?.isHeld == true) lock.release()
            }
        }
    }

    /** Every 30 seconds while the hold lasts (spec 5.5). The hold keeps the phone live, so the live wake lock is held. */
    private fun startSosLoop() {
        if (sosLoop?.isActive == true) return
        sosLoop = scope.launch {
            while (isActive && graph.mode.holdActive()) {
                withWakeLock("upload") { graph.uploader.run() }
                delay(Config.SOS_RETRY_MS)
            }
            reconcile()
        }
    }

    private fun registerNet() {
        if (netRegistered) return
        val request = NetworkRequest.Builder()
            .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            .addCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
            .build()
        getSystemService(ConnectivityManager::class.java).registerNetworkCallback(request, netCallback)
        netRegistered = true
    }

    private fun unregisterNet() {
        if (!netRegistered) return
        getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(netCallback)
        netRegistered = false
    }

    /**
     * Every uploader.run() goes through here. The cycles run in the app's scope, not here: run() waits
     * for the cycle that serves this request, at most the one in progress and then its own, so each
     * caller holds its own lock until its request is served (Config.UPLOAD_WAKE_LOCK_MS covers both).
     */
    private suspend fun <T> withWakeLock(tag: String, block: suspend () -> T): T {
        val lock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "mamatracker:$tag")
        lock.setReferenceCounted(false)
        // Spec 5.2 sizes the tick's lock at 45 s for the location alone. The uploads that follow
        // can take longer (30-second HTTP timeouts), so the lock covers both and is released at the end.
        lock.acquire(Config.UPLOAD_WAKE_LOCK_MS)
        try {
            return block()
        } finally {
            if (lock.isHeld) lock.release()
        }
    }

    private fun notification(): Notification {
        getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL_ID, getString(R.string.channel_name), NotificationManager.IMPORTANCE_LOW),
        )
        val open = packageManager.getLaunchIntentForPackage(packageName)?.let {
            PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE)
        }
        return Notification.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_seguiment)
            .setContentTitle(getString(R.string.notification_text))
            .setOngoing(true)
            .setContentIntent(open)
            .build()
    }

    companion object {
        const val ACTION_START = "dev.mamatracker.app.START"
        const val ACTION_TICK = "dev.mamatracker.app.TICK"
        const val ACTION_CHECK_IN = "dev.mamatracker.app.CHECK_IN"
        const val ACTION_SOS = "dev.mamatracker.app.SOS"
        private const val CHANNEL_ID = "seguiment"
        private const val NOTIFICATION_ID = 1

        @Volatile
        var running = false
            private set

        private var bridgeLock: PowerManager.WakeLock? = null

        private fun canRunInForeground(context: Context): Boolean =
            listOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_BACKGROUND_LOCATION).all {
                ContextCompat.checkSelfPermission(context, it) == PackageManager.PERMISSION_GRANTED
            }

        /**
         * Starts the service or hands it an action. False when Android refused the start.
         * A 10-second wake lock bridges the gap until the service takes its own, as in the spike.
         */
        fun send(context: Context, action: String): Boolean {
            val app = context.applicationContext
            // A service started this way must reach startForeground, or Android ends the whole process
            // a few seconds later. Without "always" location it cannot, so it is not started at all and
            // the caller's fallback runs instead (spec 5.5, "Limit when the permission is lost").
            // Location switched off does not stop startForeground, so it is not checked here.
            if (!canRunInForeground(app)) return false
            return try {
                val lock = bridgeLock ?: app.getSystemService(PowerManager::class.java)
                    .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "mamatracker:bridge")
                    .also { it.setReferenceCounted(false); bridgeLock = it }
                lock.acquire(10_000L)
                app.startForegroundService(Intent(app, LocationService::class.java).setAction(action))
                true
            } catch (e: Exception) {
                false
            }
        }
    }
}
