package dev.mamatracker.app.platform

import android.annotation.SuppressLint
import android.content.Context
import android.location.Location
import com.google.android.gms.location.CurrentLocationRequest
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import com.google.android.gms.tasks.CancellationTokenSource
import dev.mamatracker.app.core.LocationSample
import dev.mamatracker.app.core.LocationSource
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withTimeoutOrNull

fun Location.toSample() = LocationSample(
    lat = latitude, lon = longitude, accuracyM = if (hasAccuracy()) accuracy.toDouble() else null,
    provider = provider, elapsedNanos = elapsedRealtimeNanos,
)

/**
 * The same request the overnight spike proved in deep sleep (docs/device-notes.md): high accuracy, 30 seconds.
 *
 * Both calls are also bounded on our side, as the spike's 45 s guard was: if Play Services
 * never completes a Task (killed or updated mid-request), the tick must still reach its
 * `finally`, arm the next alarm and clear `busy`. Worst case is 40 s (35 s for current(), then
 * 5 s for lastKnown()), well inside the tick's wake lock (Config.UPLOAD_WAKE_LOCK_MS).
 */
class FusedLocationSource(context: Context) : LocationSource {
    private val client = LocationServices.getFusedLocationProviderClient(context)

    @SuppressLint("MissingPermission")
    override suspend fun current(timeoutMs: Long): LocationSample? {
        val cancel = CancellationTokenSource()
        val request = CurrentLocationRequest.Builder()
            .setPriority(Priority.PRIORITY_HIGH_ACCURACY)
            .setDurationMillis(timeoutMs)
            .build()
        // await(cancel) cancels the token when the timeout cancels the coroutine,
        // so the GMS request is released too.
        return withTimeoutOrNull(timeoutMs + CURRENT_GRACE_MS) {
            client.getCurrentLocation(request, cancel.token).await(cancel)
        }?.toSample()
    }

    @SuppressLint("MissingPermission")
    override suspend fun lastKnown(): LocationSample? =
        withTimeoutOrNull(LAST_KNOWN_TIMEOUT_MS) { client.lastLocation.await() }?.toSample()

    private companion object {
        const val CURRENT_GRACE_MS = 5_000L
        const val LAST_KNOWN_TIMEOUT_MS = 5_000L
    }
}
