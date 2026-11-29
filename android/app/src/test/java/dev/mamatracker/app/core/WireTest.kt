package dev.mamatracker.app.core

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.double
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class WireTest {
    private val status = StatusDto(
        batteryPct = 82, charging = false, locationEnabled = true, permission = "always",
        precise = true, batteryExempt = true, mode = "normal", appVersion = "1.0.0", rejectedCount = 0,
    )

    @Test
    fun fullRequestUsesTheContractNames() {
        val body = Wire.encode(
            IngestRequest(
                sentAt = "2026-11-09T14:32:05.000Z", status = status, fcmToken = "tok",
                events = listOf(EventDto(id = "e1", occurredAt = "2026-11-09T14:32:00.000Z", lat = 41.0, lon = 2.0, accuracyM = 12.0, locationTime = "2026-11-09T14:31:50.000Z")),
                fixes = listOf(FixDto("f1", "2026-11-09T14:00:00.000Z", "2026-11-09T13:59:58.000Z", 41.0, 2.0, 12.0, "fused", true, 82, false, "normal")),
            ),
        )
        val o = Json.parseToJsonElement(body).jsonObject
        assertEquals("2026-11-09T14:32:05.000Z", o["sent_at"]!!.jsonPrimitive.content)
        assertEquals("tok", o["fcm_token"]!!.jsonPrimitive.content)
        val s = o["status"]!!.jsonObject
        for (k in listOf("battery_pct", "charging", "location_enabled", "permission", "precise", "battery_exempt", "mode", "app_version", "rejected_count")) {
            assertTrue("status.$k", s.containsKey(k))
        }
        val f = o["fixes"]!!.jsonArray[0].jsonObject
        for (k in listOf("id", "recorded_at", "location_time", "lat", "lon", "accuracy_m", "provider", "fresh", "battery_pct", "charging", "mode")) {
            assertTrue("fix.$k", f.containsKey(k))
        }
        assertEquals(12.0, f["accuracy_m"]!!.jsonPrimitive.double, 0.0)
        val e = o["events"]!!.jsonArray[0].jsonObject
        for (k in listOf("id", "kind", "occurred_at", "lat", "lon", "accuracy_m", "location_time")) {
            assertTrue("event.$k", e.containsKey(k))
        }
        assertEquals("sos", e["kind"]!!.jsonPrimitive.content)
    }

    @Test
    fun nullsAreLeftOut() {
        val body = Wire.encode(
            IngestRequest("2026-11-09T14:32:05.000Z", status.copy(batteryPct = null), null,
                listOf(EventDto(id = "e1", occurredAt = "2026-11-09T14:32:00.000Z")), emptyList()),
        )
        assertFalse(body.contains("null"))
        assertFalse(body.contains("fcm_token"))
        assertFalse(body.contains("battery_pct"))
    }

    @Test
    fun minimalFormHasOnlySentAtAndEventIdsAndKind() {
        val body = Wire.encode(MinimalRequest("2026-11-09T14:32:05.000Z", listOf(MinimalEventDto("e1"))))
        assertEquals("""{"sent_at":"2026-11-09T14:32:05.000Z","events":[{"id":"e1","kind":"sos"}]}""", body)
    }

    @Test
    fun decodesAResponseAndIgnoresUnknownFields() {
        val r = Wire.decodeResponse(
            """{"mode":"live","live_remaining_s":1740,"accepted_ids":["a"],"rejected_ids":["b"],"notified_event_ids":["c"],"extra":1}""",
        )!!
        assertEquals("live", r.mode)
        assertEquals(1740L, r.liveRemainingS)
        assertEquals(listOf("a"), r.acceptedIds)
        assertEquals(listOf("b"), r.rejectedIds)
        assertEquals(listOf("c"), r.notifiedEventIds)
    }

    @Test
    fun aBrokenResponseDecodesToNull() {
        assertEquals(null, Wire.decodeResponse("not json"))
        assertEquals(null, Wire.decodeResponse("""{"accepted_ids":[]}"""))
    }
}
