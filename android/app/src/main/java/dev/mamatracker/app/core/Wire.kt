package dev.mamatracker.app.core

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement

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
    /**
     * True for two minutes after Android announced that the phone is switching off (low-battery design
     * 6.1). Null at every other time, which leaves it out: it is never sent as `false`.
     */
    @SerialName("shutting_down") val shuttingDown: Boolean? = null,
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
    /** Left out of the priority request: the server skips it beside an SOS (curation contract, rule 4). */
    val curation: CurationDto? = null,
)

/** One installed app in the `curation` block (docs/curation/contract.md, section 1). */
@Serializable
data class AppDto(
    @SerialName("package") val pkg: String,
    /** Null when the phone could not read it: the server then shows the package. */
    val label: String?,
    val system: Boolean,
    /** The first install, the same string every time: the server compares it to tell a new install from an update. */
    @SerialName("installed_at") val installedAt: String?,
    /**
     * The installer of record: a package name, or the empty string when Android names none. Null,
     * which is left out, means the phone did not read it.
     */
    val installer: String? = null,
)

/** A running total: the notifications one app has posted so far on one of the phone's local days. */
@Serializable
data class CountDto(@SerialName("package") val pkg: String, val day: String, val count: Int)

/** The `curation` block of a full check-in. A null field is left out, which the server reads as "not reported". */
@Serializable
data class CurationDto(
    /** A full snapshot, or null when nothing changed since the last one the server answered. */
    val apps: List<AppDto>? = null,
    @SerialName("notification_counts") val notificationCounts: List<CountDto> = emptyList(),
    @SerialName("dnd_on") val dndOn: Boolean? = null,
    @SerialName("notification_access") val notificationAccess: Boolean? = null,
)

/** What the server answers to a stored block: the clearing switch and the mark of every marked app. */
@Serializable
data class CurationAnswerDto(val clearing: Boolean, val marks: Map<String, String> = emptyMap())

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
    /** Kept raw and read by [Wire.curationAnswer]: a flaw in it must not cost the rest of the answer. */
    val curation: JsonElement? = null,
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

    /**
     * The curation part of an answer. Null when the answer has none, and when it cannot be read:
     * either way the phone keeps the switch and the marks it has (curation contract, rule 4).
     */
    fun curationAnswer(r: IngestResponse): CurationAnswerDto? =
        try {
            r.curation?.let { json.decodeFromJsonElement(CurationAnswerDto.serializer(), it) }
        } catch (e: Exception) {
            null
        }
}
