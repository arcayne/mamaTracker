package dev.mamatracker.app.core

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** The `ingest` contract (spec 6.4, `supabase/functions/_shared/validate.ts`). */
@Serializable
data class StatusDto(
    @SerialName("battery_pct") val batteryPct: Int?,
    val charging: Boolean?,
    @SerialName("location_enabled") val locationEnabled: Boolean,
    val permission: String,
    val precise: Boolean,
    @SerialName("battery_exempt") val batteryExempt: Boolean,
    val mode: String,
    @SerialName("app_version") val appVersion: String,
    @SerialName("rejected_count") val rejectedCount: Int,
)

@Serializable
data class FixDto(
    val id: String,
    @SerialName("recorded_at") val recordedAt: String,
    @SerialName("location_time") val locationTime: String,
    val lat: Double,
    val lon: Double,
    @SerialName("accuracy_m") val accuracyM: Double?,
    val provider: String?,
    val fresh: Boolean,
    @SerialName("battery_pct") val batteryPct: Int?,
    val charging: Boolean?,
    val mode: String,
)

@Serializable
data class EventDto(
    val id: String,
    val kind: String = "sos",
    @SerialName("occurred_at") val occurredAt: String,
    val lat: Double? = null,
    val lon: Double? = null,
    @SerialName("accuracy_m") val accuracyM: Double? = null,
    @SerialName("location_time") val locationTime: String? = null,
)

@Serializable
data class IngestRequest(
    @SerialName("sent_at") val sentAt: String,
    val status: StatusDto,
    @SerialName("fcm_token") val fcmToken: String?,
    val events: List<EventDto>,
    val fixes: List<FixDto>,
)

/** The fallback of spec 5.4: events reduced to `id` and `kind`, no status, no fixes. */
@Serializable
data class MinimalEventDto(val id: String, val kind: String = "sos")

@Serializable
data class MinimalRequest(
    @SerialName("sent_at") val sentAt: String,
    val events: List<MinimalEventDto>,
)

@Serializable
data class IngestResponse(
    val mode: String,
    @SerialName("live_remaining_s") val liveRemainingS: Long = 0,
    @SerialName("accepted_ids") val acceptedIds: List<String> = emptyList(),
    @SerialName("rejected_ids") val rejectedIds: List<String> = emptyList(),
    @SerialName("notified_event_ids") val notifiedEventIds: List<String> = emptyList(),
)

object Wire {
    private val json = Json {
        encodeDefaults = true // `kind` must be sent
        explicitNulls = false // a null field is left out; the backend reads absent as "not given"
        ignoreUnknownKeys = true
    }

    fun encode(r: IngestRequest): String = json.encodeToString(IngestRequest.serializer(), r)
    fun encode(r: MinimalRequest): String = json.encodeToString(MinimalRequest.serializer(), r)

    /** Null when the body is not a valid response: the caller treats that as a server error. */
    fun decodeResponse(body: String): IngestResponse? =
        try {
            json.decodeFromString(IngestResponse.serializer(), body)
        } catch (e: Exception) {
            null
        }
}
