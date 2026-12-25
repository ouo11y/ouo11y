package dev.ouo.replay.core

import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.zip.GZIPOutputStream

/** What the receiver answered; [status] 0 when the request did not reach it. */
data class HttpAnswer(val status: Int, val retryAfter: String? = null, val body: ByteArray? = null) {
  /** `Retry-After` in seconds: a number, or an HTTP date (a proxy in front of the receiver may send one). */
  val retryAfterSeconds: Double?
    get() {
      val v = retryAfter?.trim() ?: return null
      v.toDoubleOrNull()?.let { return it }
      return try {
        val format = java.text.SimpleDateFormat("EEE, dd MMM yyyy HH:mm:ss zzz", java.util.Locale.US)
        format.parse(v)?.let { maxOf(0.0, (it.time - System.currentTimeMillis()) / 1000.0) }
      } catch (e: java.text.ParseException) {
        null
      }
    }
}

data class HttpRequest(val url: String, val headers: Map<String, String>, val body: ByteArray)

/** The HTTP send, abstracted so tests capture requests without a server. Blocking; callers own the thread. */
fun interface Transport {
  fun send(request: HttpRequest): HttpAnswer
}

/** `java.net` POST with a 15 s timeout; any I/O failure is status 0. */
object UrlConnectionTransport : Transport {
  override fun send(request: HttpRequest): HttpAnswer {
    var conn: HttpURLConnection? = null
    return try {
      conn = URL(request.url).openConnection() as HttpURLConnection
      conn.requestMethod = "POST"
      conn.connectTimeout = 15_000
      conn.readTimeout = 15_000
      conn.doOutput = true
      conn.useCaches = false
      for ((k, v) in request.headers) conn.setRequestProperty(k, v)
      conn.setFixedLengthStreamingMode(request.body.size)
      conn.outputStream.use { it.write(request.body) }
      val status = conn.responseCode
      // Drain the answer so the connection can be reused.
      val answer = runCatching { (if (status >= 400) conn.errorStream else conn.inputStream)?.use { it.readBytes() } }.getOrNull()
      // Only a small 2xx answer is kept: an OTLP `partial_success` is a few bytes.
      HttpAnswer(status, conn.getHeaderField("Retry-After"), answer?.takeIf { status in 200..299 && it.size <= 64 * 1024 })
    } catch (e: Throwable) {
      HttpAnswer(0)
    } finally {
      conn?.disconnect()
    }
  }
}

object Gzip {
  fun decompress(data: ByteArray): ByteArray = java.util.zip.GZIPInputStream(data.inputStream()).use { it.readBytes() }

  fun compress(data: ByteArray): ByteArray {
    val out = ByteArrayOutputStream(data.size / 4 + 64)
    GZIPOutputStream(out).use { it.write(data) }
    return out.toByteArray()
  }
}

/** `Basic base64("<projectId>:<projectToken>")`, the credential the collector checks (ADR-0007). */
fun basicAuthorization(projectId: String, projectToken: String): String = "Basic " + base64("$projectId:$projectToken".toByteArray(Charsets.UTF_8))
