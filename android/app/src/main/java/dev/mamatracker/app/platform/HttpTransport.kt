package dev.mamatracker.app.platform

import dev.mamatracker.app.BuildConfig
import dev.mamatracker.app.core.Config
import dev.mamatracker.app.core.HttpReply
import dev.mamatracker.app.core.Transport
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

/**
 * POSTs to `ingest` with the device token only: the function runs with JWT verification off
 * (spec 6.4), so no Supabase key is in the app. 30-second timeouts (spec section 3).
 */
class HttpTransport(private val tokens: TokenStore, private val url: String = BuildConfig.INGEST_URL) : Transport {
    override suspend fun post(body: String): HttpReply = withContext(Dispatchers.IO) {
        val token = tokens.get() ?: return@withContext HttpReply(401, "")
        // The Transport contract: every failure is an IOException, which the uploader handles.
        try {
            val conn = URL(url).openConnection() as HttpURLConnection
            try {
                conn.requestMethod = "POST"
                conn.connectTimeout = Config.HTTP_TIMEOUT_MS
                conn.readTimeout = Config.HTTP_TIMEOUT_MS
                conn.doOutput = true
                conn.setRequestProperty("Content-Type", "application/json; charset=utf-8")
                conn.setRequestProperty("X-Device-Token", token)
                conn.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
                val code = conn.responseCode
                val stream = if (code < 400) conn.inputStream else conn.errorStream
                HttpReply(code, stream?.bufferedReader()?.use { it.readText() } ?: "")
            } finally {
                conn.disconnect()
            }
        } catch (e: IOException) {
            throw e
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            throw IOException(e)
        }
    }
}
