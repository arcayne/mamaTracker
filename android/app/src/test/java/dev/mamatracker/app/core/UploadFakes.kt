package dev.mamatracker.app.core

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.io.IOException

fun okBody(
    accepted: Collection<String> = emptyList(),
    rejected: Collection<String> = emptyList(),
    notified: Collection<String> = emptyList(),
    mode: String = "normal",
    remaining: Long = 0,
) = Json.encodeToString(
    IngestResponse.serializer(),
    IngestResponse(mode, remaining, accepted.toList(), rejected.toList(), notified.toList()),
)

/** Ids of the events and the fixes in a request body. */
fun idsIn(body: String, key: String): List<String> =
    (Json.parseToJsonElement(body).jsonObject[key]?.jsonArray ?: emptyList()).map { it.jsonObject["id"]!!.jsonPrimitive.content }

fun parse(body: String): JsonObject = Json.parseToJsonElement(body).jsonObject

class FakeTransport : Transport {
    val requests = mutableListOf<String>()
    /** Scripted replies, used in order. When empty, every id sent is accepted. */
    val replies = ArrayDeque<(String) -> HttpReply>()
    var beforeReply: suspend () -> Unit = {}

    override suspend fun post(body: String): HttpReply {
        requests += body
        beforeReply()
        val next = replies.removeFirstOrNull() ?: { b: String -> HttpReply(200, okBody(accepted = idsIn(b, "events") + idsIn(b, "fixes"))) }
        return next(body)
    }

    fun reply(code: Int, body: String = "{}") = replies.addLast { HttpReply(code, body) }
    fun replyWith(f: (String) -> HttpReply) = replies.addLast(f)
    fun networkDown() = replies.addLast { throw IOException("down") }
}

class FakeEnv(var token: Boolean = true, var running: Boolean = true) : UploaderEnv {
    override fun hasToken() = token
    override fun serviceRunning() = running
    override fun status(mode: Mode, rejectedCount: Int) =
        StatusDto(80, false, true, "always", true, true, mode.wire, "test", rejectedCount)
    override suspend fun fcmToken() = "push-token"
}

class FakeCounters : UploadCounters {
    override var rejectedCount = 0
    override var tokenRejected = false
    override var lastOkWallMs = 0L
}

fun testFix(id: String, recordedAt: Long) =
    QueuedFix(id, recordedAt, recordedAt - 1000, 41.0, 2.0, 10.0, "fused", true, 80, false, "normal")
