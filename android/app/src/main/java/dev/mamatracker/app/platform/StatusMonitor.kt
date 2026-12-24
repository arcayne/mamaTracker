package dev.mamatracker.app.platform

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.location.LocationManager
import android.os.BatteryManager
import android.os.PowerManager
import androidx.core.content.ContextCompat
import com.google.firebase.messaging.FirebaseMessaging
import dev.mamatracker.app.BuildConfig
import dev.mamatracker.app.core.BatteryBand
import dev.mamatracker.app.core.Mode
import dev.mamatracker.app.core.PhoneState
import dev.mamatracker.app.core.StatusDto
import dev.mamatracker.app.core.UploaderEnv
import dev.mamatracker.app.core.batteryBand
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withTimeoutOrNull

/** Reads the status snapshot on demand (spec 5.1, `StatusMonitor`). */
class StatusMonitor(
    private val context: Context,
    private val prefs: AppPrefs,
    private val tokens: TokenStore,
    /** `LocationService.running`, passed in by the graph. */
    private val running: () -> Boolean,
) : UploaderEnv {
    private fun granted(p: String) = ContextCompat.checkSelfPermission(context, p) == PackageManager.PERMISSION_GRANTED

    fun batteryPct(): Int? =
        context.getSystemService(BatteryManager::class.java).getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
            .takeIf { it in 0..100 }

    fun charging(): Boolean = context.getSystemService(BatteryManager::class.java).isCharging

    fun batteryBand(): BatteryBand = batteryBand(batteryPct(), charging())

    fun locationEnabled(): Boolean = context.getSystemService(LocationManager::class.java).isLocationEnabled

    fun precise(): Boolean = granted(Manifest.permission.ACCESS_FINE_LOCATION)

    /** `always`, `while_in_use` or `denied` (spec 5.7). */
    fun permission(): String {
        val foreground = granted(Manifest.permission.ACCESS_FINE_LOCATION) || granted(Manifest.permission.ACCESS_COARSE_LOCATION)
        return when {
            foreground && granted(Manifest.permission.ACCESS_BACKGROUND_LOCATION) -> "always"
            foreground -> "while_in_use"
            else -> "denied"
        }
    }

    fun batteryExempt(): Boolean =
        context.getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(context.packageName)

    /** Location on, "always", precise: what boot start and background restart need. */
    fun locationUsable(): Boolean = locationEnabled() && permission() == "always" && precise()

    fun phoneState() = PhoneState(locationEnabled(), permission(), precise(), prefs.tokenRejected)

    override fun hasToken(): Boolean = tokens.get() != null

    override fun serviceRunning(): Boolean = running()

    override fun status(mode: Mode, rejectedCount: Int) = StatusDto(
        batteryPct = batteryPct(), charging = charging(), locationEnabled = locationEnabled(),
        permission = permission(), precise = precise(), batteryExempt = batteryExempt(),
        mode = mode.wire, appVersion = BuildConfig.VERSION_NAME, rejectedCount = rejectedCount,
    )

    /** Sent in every full request (spec 5.1, `CommandReceiver`). Null when Firebase cannot answer in 10 s. */
    override suspend fun fcmToken(): String? =
        try {
            withTimeoutOrNull(10_000L) { FirebaseMessaging.getInstance().token.await() }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            null // offline, or Firebase not initialised: the request goes without it
        }
}
