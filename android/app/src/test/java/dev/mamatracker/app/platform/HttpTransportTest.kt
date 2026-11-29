package dev.mamatracker.app.platform

import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.SocketException

/**
 * Runs a real local HTTP server. `com.sun.net.httpserver` is not on the Android unit-test compile
 * classpath (it compiles against android.jar), so this is a minimal HTTP/1.1 server on a ServerSocket.
 */
class HttpTransportTest {
    private val server = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"))
    @Volatile private var seenMethod = ""
    @Volatile private var seenToken: String? = null
    @Volatile private var seenType: String? = null
    @Volatile private var seenBody = ""
    @Volatile private var seenHeaders: Map<String, String> = emptyMap()
    @Volatile private var answer = 200 to """{"mode":"normal"}"""

    private val tokens = object : TokenStore {
        override fun get() = "ABCDEFGHJKLMNPQRST23"
        override fun save(token: String) = Unit
    }

    init {
        Thread {
            while (true) {
                val socket = try {
                    server.accept()
                } catch (e: SocketException) {
                    break // closed in stop()
                }
                socket.use { s ->
                    val input = s.getInputStream()
                    val requestLine = readLine(input)
                    val headers = mutableMapOf<String, String>()
                    while (true) {
                        val line = readLine(input)
                        if (line.isEmpty()) break
                        val colon = line.indexOf(':')
                        if (colon > 0) headers[line.substring(0, colon).trim().lowercase()] = line.substring(colon + 1).trim()
                    }
                    val length = headers["content-length"]?.toInt() ?: 0
                    val body = ByteArray(length)
                    var read = 0
                    while (read < length) {
                        val n = input.read(body, read, length - read)
                        if (n < 0) break
                        read += n
                    }
                    seenMethod = requestLine.substringBefore(' ')
                    seenToken = headers["x-device-token"]
                    seenHeaders = headers
                    seenType = headers["content-type"]
                    seenBody = body.decodeToString(0, read)

                    val (code, text) = answer
                    val bytes = text.encodeToByteArray()
                    val head = "HTTP/1.1 $code X\r\nContent-Type: application/json\r\nContent-Length: ${bytes.size}\r\nConnection: close\r\n\r\n"
                    val out = s.getOutputStream()
                    out.write(head.encodeToByteArray())
                    out.write(bytes)
                    out.flush()
                }
            }
        }.apply { isDaemon = true }.start()
    }

    /** One CRLF-terminated line from the same byte stream the body is read from. */
    private fun readLine(input: InputStream): String {
        val buf = ByteArrayOutputStream()
        while (true) {
            val b = input.read()
            if (b < 0 || b == '\n'.code) break
            if (b != '\r'.code) buf.write(b)
        }
        return buf.toByteArray().decodeToString()
    }

    private val url get() = "http://127.0.0.1:${server.localPort}/functions/v1/ingest"

    @After
    fun stop() = server.close()

    @Test
    fun postsTheBodyWithTheDeviceTokenAndNoOtherKey() = runTest {
        val reply = HttpTransport(tokens, url).post("""{"a":1}""")
        assertEquals(200, reply.code)
        assertEquals("""{"mode":"normal"}""", reply.body)
        assertEquals("POST", seenMethod)
        assertEquals("ABCDEFGHJKLMNPQRST23", seenToken)
        assertFalse("authorization" in seenHeaders)
        assertFalse("apikey" in seenHeaders)
        assertTrue(seenType!!.startsWith("application/json"))
        assertEquals("""{"a":1}""", seenBody)
    }

    @Test
    fun anErrorStatusComesBackWithItsBody() = runTest {
        answer = 401 to """{"error":"unauthorized"}"""
        val reply = HttpTransport(tokens, url).post("{}")
        assertEquals(401, reply.code)
        assertEquals("""{"error":"unauthorized"}""", reply.body)
    }

    @Test(expected = IOException::class)
    fun noServerIsAnIOException() = runTest {
        val closedPort = java.net.ServerSocket(0).use { it.localPort }
        HttpTransport(tokens, "http://127.0.0.1:$closedPort/functions/v1/ingest").post("{}")
    }
}
