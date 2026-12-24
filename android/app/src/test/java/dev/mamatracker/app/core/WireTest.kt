package dev.mamatracker.app.core

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.double
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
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

    @Test
    fun theSwitchOffFlagIsLeftOutUnlessItIsSet() {
        fun text(s: StatusDto) = Wire.encode(IngestRequest("2026-11-09T14:32:05.000Z", s, null, emptyList(), emptyList()))
        assertFalse(text(status).contains("shutting_down")) // absent, never false
        assertTrue(text(status.copy(shuttingDown = true)).contains(""""shutting_down":true"""))
        val s = Json.parseToJsonElement(text(status.copy(shuttingDown = true))).jsonObject["status"]!!.jsonObject
        assertEquals("true", s["shutting_down"]!!.jsonPrimitive.content)
    }

    private fun request(curation: CurationDto?) =
        IngestRequest("2026-11-09T14:32:05.000Z", status, null, emptyList(), emptyList(), curation)

    @Test
    fun anAppsInstallerIsSentAsReadAndLeftOutWhenNotReported() {
        val body = Wire.encode(
            request(
                CurationDto(
                    apps = listOf(
                        AppDto("com.example.game", null, false, null, "com.android.vending"),
                        AppDto("com.example.tool", null, false, null, ""),
                        AppDto("com.example.chat", null, false, null),
                    ),
                ),
            ),
        )
        val apps = Json.parseToJsonElement(body).jsonObject["curation"]!!.jsonObject["apps"]!!.jsonArray
        assertEquals("com.android.vending", apps[0].jsonObject["installer"]!!.jsonPrimitive.content)
        assertEquals("", apps[1].jsonObject["installer"]!!.jsonPrimitive.content) // Android names none
        assertFalse(apps[2].jsonObject.containsKey("installer")) // not reported
    }

    @Test
    fun aRequestWithoutCurationHasNoSuchField() {
        assertFalse(Wire.encode(request(null)).contains("curation"))
    }

    @Test
    fun theCurationBlockUsesTheContractNames() {
        val body = Wire.encode(
            request(
                CurationDto(
                    apps = listOf(AppDto("com.example.chat", "Chat", false, "2025-03-02T18:21:07.000Z")),
                    notificationCounts = listOf(CountDto("com.example.chat", "2026-12-01", 14)),
                    dndOn = true,
                    notificationAccess = false,
                ),
            ),
        )
        val c = Json.parseToJsonElement(body).jsonObject["curation"]!!.jsonObject
        val app = c["apps"]!!.jsonArray[0].jsonObject
        assertEquals("com.example.chat", app["package"]!!.jsonPrimitive.content)
        assertEquals("Chat", app["label"]!!.jsonPrimitive.content)
        assertEquals("false", app["system"]!!.jsonPrimitive.content)
        assertEquals("2025-03-02T18:21:07.000Z", app["installed_at"]!!.jsonPrimitive.content)
        val count = c["notification_counts"]!!.jsonArray[0].jsonObject
        assertEquals("com.example.chat", count["package"]!!.jsonPrimitive.content)
        assertEquals("2026-12-01", count["day"]!!.jsonPrimitive.content)
        assertEquals("14", count["count"]!!.jsonPrimitive.content)
        assertEquals("true", c["dnd_on"]!!.jsonPrimitive.content)
        assertEquals("false", c["notification_access"]!!.jsonPrimitive.content)
    }

    @Test
    fun anEmptyBlockIsStillSentAndLeavesOutWhatIsNotReported() {
        val c = Json.parseToJsonElement(Wire.encode(request(CurationDto()))).jsonObject["curation"]!!.jsonObject
        assertFalse(c.containsKey("apps")) // absent means "nothing changed", never "no apps"
        assertFalse(c.containsKey("dnd_on"))
        assertFalse(c.containsKey("notification_access"))
        assertEquals(0, c["notification_counts"]!!.jsonArray.size)
    }

    @Test
    fun theCurationAnswerIsRead() {
        val r = Wire.decodeResponse(
            """{"mode":"normal","curation":{"clearing":true,"marks":{"com.example.chat":"may_notify","com.example.game":"silent"},"later":1}}""",
        )!!
        assertEquals(
            CurationAnswerDto(true, mapOf("com.example.chat" to "may_notify", "com.example.game" to "silent")),
            Wire.curationAnswer(r),
        )
    }

    @Test
    fun anAnswerWithoutCurationHasNone() {
        assertNull(Wire.curationAnswer(Wire.decodeResponse("""{"mode":"normal"}""")!!))
    }

    @Test
    fun aFlawedCurationAnswerCostsOnlyItself() {
        for (flawed in listOf("null", "7", "[]", """{"marks":{}}""", """{"clearing":"yes"}""", """{"clearing":true,"marks":{"a.b":3}}""")) {
            val r = Wire.decodeResponse("""{"mode":"live","live_remaining_s":60,"accepted_ids":["a"],"curation":$flawed}""")
            assertEquals(flawed, "live", r!!.mode)
            assertEquals(flawed, listOf("a"), r.acceptedIds)
            assertNull(flawed, Wire.curationAnswer(r))
        }
    }
}
