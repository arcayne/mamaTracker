package dev.mamatracker.spike

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.location.Location
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import androidx.core.content.ContextCompat
import com.google.android.gms.location.CurrentLocationRequest
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import com.google.android.gms.tasks.CancellationTokenSource
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

/** Location foreground service. Runs the tick, and logs network and airplane-mode changes. */
class SpikeService : Service() {
    private val main = Handler(Looper.getMainLooper())
    private val io = Executors.newSingleThreadExecutor()
    private val netSeen = HashMap<Network, String>()
    private var tickLock: PowerManager.WakeLock? = null
    private var tickId = 0
    private var tickOpen = false

    private val netCallback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            SpikeLog.event(this@SpikeService, "NET", "available validated=true net=$network")
        }

        override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) {
            val transport = when {
                caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
                caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "cell"
                else -> "other"
            }
            val summary = "transport=$transport validated=${caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)}"
            if (netSeen.put(network, summary) != summary) SpikeLog.event(this@SpikeService, "NET", "caps net=$network $summary")
        }

        override fun onLost(network: Network) {
            netSeen.remove(network)
            SpikeLog.event(this@SpikeService, "NET", "lost net=$network")
        }
    }

    private val airplaneReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            SpikeLog.event(context, "AIRPLANE", "on=${intent.getBooleanExtra("state", false)}")
        }
    }

    override fun onCreate() {
        super.onCreate()
        running = true
        SpikeLog.event(this, "SERVICE", "onCreate")
        val request = NetworkRequest.Builder()
            .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            .addCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
            .build()
        getSystemService(ConnectivityManager::class.java).registerNetworkCallback(request, netCallback, main)
        ContextCompat.registerReceiver(
            // Exported so the broadcast arrives whichever system process sends it (the OxygenOS tile in run 5b).
            // Safe: AIRPLANE_MODE_CHANGED is a protected broadcast that no app can send.
            this, airplaneReceiver, IntentFilter(Intent.ACTION_AIRPLANE_MODE_CHANGED), ContextCompat.RECEIVER_EXPORTED,
        )
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val action = intent?.action ?: "restart_after_kill"
        val reason = intent?.getStringExtra(EXTRA_REASON) ?: "system"
        try {
            startForeground(NOTIFICATION_ID, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION)
            if (action != ACTION_TICK) SpikeLog.event(this, "SERVICE", "startForeground ok action=$action reason=$reason")
        } catch (e: Exception) {
            SpikeLog.event(this, "SERVICE", "startForeground failed action=$action reason=$reason ${e.javaClass.simpleName}: ${e.message}")
            // The line above is the evidence. Stop, so that row 7 does not go on showing [OK].
            // Android may still end the process a few seconds later for the missing notification.
            running = false
            stopSelf()
            return START_NOT_STICKY
        }
        if (action == ACTION_TICK) {
            tick(reason)
        } else {
            // A boot, a reinstall or row 7 arms afresh; a restart after a kill keeps the pending alarm.
            AlarmReceiver.arm(this, keepPending = action == "restart_after_kill")
            tick("service_start")
        }
        return START_STICKY
    }

    override fun onDestroy() {
        running = false
        SpikeLog.event(this, "SERVICE", "onDestroy")
        getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(netCallback)
        unregisterReceiver(airplaneReceiver)
        io.shutdown()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    /** One tick: wake lock (45 s at most), one high-accuracy location with a 30 s timeout, then an internet probe. */
    @SuppressLint("MissingPermission")
    private fun tick(reason: String) {
        if (tickOpen) {
            SpikeLog.event(this, "TICK", "dropped reason=$reason (one is already running)")
            return
        }
        tickOpen = true
        val id = ++tickId
        val lock = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "mtspike:tick")
        lock.setReferenceCounted(false)
        lock.acquire(45_000L)
        tickLock = lock
        SpikeLog.event(this, "TICK", "start id=$id reason=$reason")
        main.postDelayed({ endTick(id, "timeout_45s") }, 45_000L)

        val request = CurrentLocationRequest.Builder()
            .setPriority(Priority.PRIORITY_HIGH_ACCURACY)
            .setDurationMillis(30_000L)
            .build()
        try {
            val client = LocationServices.getFusedLocationProviderClient(this)
            client.getCurrentLocation(request, CancellationTokenSource().token)
                .addOnSuccessListener { current: Location? ->
                    if (current != null) {
                        logLocation("current", current)
                        probeThenEnd(id)
                    } else {
                        client.lastLocation
                            .addOnSuccessListener { last: Location? ->
                                if (last != null) logLocation("last_known", last)
                                else SpikeLog.event(this, "LOC", "source=none fresh=false")
                                probeThenEnd(id)
                            }
                            .addOnFailureListener { e -> logLocationError(e); probeThenEnd(id) }
                    }
                }
                .addOnFailureListener { e -> logLocationError(e); probeThenEnd(id) }
        } catch (e: SecurityException) {
            logLocationError(e)
            probeThenEnd(id)
        }
    }

    /** Age is measured on the monotonic clock, as spec section 5.2 requires. Fresh means 2 minutes old or less. */
    private fun logLocation(source: String, location: Location) {
        val ageS = (SystemClock.elapsedRealtimeNanos() - location.elapsedRealtimeNanos) / 1_000_000_000L
        val fresh = source == "current" && ageS <= 120
        SpikeLog.event(this, "LOC", "source=$source fresh=$fresh age_s=$ageS acc_m=${location.accuracy.toInt()} provider=${location.provider}")
    }

    private fun logLocationError(e: Exception) {
        SpikeLog.event(this, "LOC", "source=error fresh=false ${e.javaClass.simpleName}: ${e.message}")
    }

    private fun probeThenEnd(id: Int) {
        io.execute {
            val result = probe()
            main.post {
                SpikeLog.event(this, "PROBE", "after_tick $result")
                endTick(id, "done")
            }
        }
    }

    private fun endTick(id: Int, how: String) {
        if (!tickOpen || id != tickId) return
        tickOpen = false
        if (how != "done") SpikeLog.event(this, "TICK", "end id=$id how=$how")
        tickLock?.let { if (it.isHeld) it.release() }
        tickLock = null
    }

    private fun notification(): Notification {
        getSystemService(NotificationManager::class.java)
            .createNotificationChannel(NotificationChannel(CHANNEL_ID, "Prova", NotificationManager.IMPORTANCE_LOW))
        return Notification.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_menu_mylocation)
            .setContentTitle("Prova del telèfon")
            .setContentText("Prova en curs. No cal fer res.")
            .setOngoing(true)
            .build()
    }

    companion object {
        const val ACTION_START = "dev.mamatracker.spike.START"
        const val ACTION_TICK = "dev.mamatracker.spike.TICK"
        private const val EXTRA_REASON = "reason"
        private const val CHANNEL_ID = "spike"
        private const val NOTIFICATION_ID = 1

        @Volatile
        var running = false
            private set

        private var bridgeLock: PowerManager.WakeLock? = null

        /** Starts the service, or hands it a tick, from any context. Logs whether Android allowed it. */
        fun start(context: Context, action: String, reason: String) {
            val app = context.applicationContext
            try {
                val lock = bridgeLock ?: app.getSystemService(PowerManager::class.java)
                    .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "mtspike:bridge")
                    .also { it.setReferenceCounted(false); bridgeLock = it }
                lock.acquire(10_000L)
                app.startForegroundService(Intent(app, SpikeService::class.java).setAction(action).putExtra(EXTRA_REASON, reason))
                if (action != ACTION_TICK) SpikeLog.event(app, "START", "startForegroundService ok action=$action reason=$reason")
            } catch (e: Exception) {
                SpikeLog.event(app, "START", "startForegroundService failed action=$action reason=$reason ${e.javaClass.simpleName}: ${e.message}")
            }
        }

        /** A tiny HTTPS request that shows whether the app has working internet right now. Call off the main thread. */
        fun probe(): String {
            val started = SystemClock.elapsedRealtime()
            val result = try {
                val conn = URL("https://connectivitycheck.gstatic.com/generate_204").openConnection() as HttpURLConnection
                // 5 s each: a 30 s location wait plus the probe must fit inside the 45 s wake lock.
                conn.connectTimeout = 5_000
                conn.readTimeout = 5_000
                try {
                    "http=${conn.responseCode}"
                } finally {
                    conn.disconnect()
                }
            } catch (e: Exception) {
                "error=${e.javaClass.simpleName}"
            }
            return "$result took_ms=${SystemClock.elapsedRealtime() - started}"
        }
    }
}
