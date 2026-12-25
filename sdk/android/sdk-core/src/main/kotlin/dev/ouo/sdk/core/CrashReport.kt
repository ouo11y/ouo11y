package dev.ouo.sdk.core

import java.util.Locale
import org.json.JSONArray
import org.json.JSONObject

/**
 * A crash, hang or termination report of the `signals` module (JSON) as an `exception` record: the
 * Kotlin twin of `sdk/react-native/src/crash.ts`, so both platforms read alike in the readers.
 */
class CrashReport private constructor(private val o: JSONObject) {
  val mechanism: String = o.getString("mechanism")
  val timestampMs: Long = o.getLong("timestamp_ms")
  val sessionId: String = o.optString("session_id")
  val sessionStartedMs: Long? = o.optLong("session_started_ms").takeIf { it > 0 }
  private val frames: JSONArray = o.optJSONArray("frames") ?: JSONArray()
  private val images: JSONArray = o.optJSONArray("images") ?: JSONArray()

  val kind: String get() = if (mechanism == "hang" || mechanism == "termination") mechanism else "native"
  val marker: CrashMarker get() = CrashMarker(sessionId, timestampMs, sessionStartedMs)

  private fun title(): Pair<String, String> {
    val hang = o.optJSONObject("hang")
    val signal = o.optJSONObject("signal")
    return when (mechanism) {
      "hang" -> {
        val s = String.format(Locale.ROOT, "%.1f", (hang?.optLong("duration_ms") ?: 0) / 1000.0)
        "AppHang" to "App hanging for $s s${if (hang?.optBoolean("fully_blocking") == true) "" else " (not fully blocking)"}"
      }
      "termination" -> "WatchdogTermination" to "The app was terminated in the foreground without a crash report (cause: ${cause()})"
      "signal" -> {
        val name = signal?.optString("name").orEmpty().ifEmpty { "signal" }
        val parts = arrayListOf("Fatal signal ${signal?.optInt("number")} ($name)")
        signal?.optString("code_name")?.takeIf { it.isNotEmpty() }?.let(parts::add)
        signal?.optString("address")?.takeIf { it.isNotEmpty() }?.let { parts.add("at $it") }
        val abort = o.optString("abort_message")
        name to parts.joinToString(" ") + if (abort.isEmpty()) "" else ": $abort"
      }
      else -> {
        val e = o.optJSONObject("exception")
        e?.optString("name").orEmpty().ifEmpty { "java.lang.Throwable" } to e?.optString("reason").orEmpty()
      }
    }
  }

  private fun cause(): String = o.optJSONObject("termination")?.optString("cause")?.takeIf { it in CAUSES } ?: "unknown"

  private fun stack(): String {
    val (type, message) = title()
    val thread = o.optJSONObject("thread")
    val where = if (thread?.has("main") != true) "crashed thread" else if (thread.optBoolean("main")) "main thread" else "background thread"
    val arch = o.optString("arch")
    val out = StringBuilder("$type: $message".trim()).append("\nThread (").append(where).append(") ")
      .append(if (kind == "native") "crashed" else "hung").append(if (arch.isEmpty()) "" else ", $arch").append(':')
    val byAddress = (0 until images.length()).map { images.getJSONObject(it) }.associateBy { it.optString("image_addr") }
    for (i in 0 until frames.length()) {
      val f = frames.getJSONObject(i)
      out.append('\n')
      if (f.has("instruction_addr")) {
        val address = f.getString("instruction_addr")
        val image = byAddress[f.optString("image_addr")]
        val offset = runCatching { hex(address) - hex(f.getString("image_addr")) }.getOrNull()
        out.append(i.toString().padEnd(4)).append((image?.optString("code_file")?.substringAfterLast('/') ?: "???").padEnd(32)).append(address)
        if (offset != null) out.append(' ').append(f.getString("image_addr")).append(" + ").append(offset)
        f.optString("function").takeIf { it.isNotEmpty() }?.let { out.append(" (").append(it).append(')') }
      } else {
        val file = f.optString("filename")
        out.append("    at ").append(f.optString("module", "?")).append('.').append(f.optString("function", "?")).append('(')
          .append(if (file.isEmpty()) "Unknown Source" else if (f.has("lineno")) "$file:${f.getInt("lineno")}" else file).append(')')
      }
    }
    o.optString("causes").takeIf { it.isNotEmpty() }?.let { out.append('\n').append(it) }
    if (images.length() > 0) {
      out.append("\n\nBinary Images:")
      for (i in 0 until images.length()) {
        val m = images.getJSONObject(i)
        val start = m.optString("image_addr")
        val end = runCatching { "0x" + (hex(start) + maxOf(0L, m.optLong("image_size") - 1)).toString(16) }.getOrDefault("?")
        val path = m.optString("code_file")
        out.append("\n$start - $end ${path.substringAfterLast('/')} $arch <${m.optString("debug_id").lowercase()}> $path")
      }
    }
    return out.toString()
  }

  fun attributes(): Attrs {
    val (type, message) = title()
    val a = LinkedHashMap<String, Any>()
    a["exception.type"] = type
    a["exception.message"] = message
    a["ouo.exception.fatal"] = kind != "hang"
    a["ouo.exception.handled"] = false
    a["ouo.exception.kind"] = kind
    if (kind == "termination") a["ouo.termination.cause"] = cause()
    // A termination has a stack only when the run died during a hang.
    if (kind != "termination" || frames.length() > 0) {
      a["exception.stacktrace"] = stack()
      a["ouo.crash.mechanism"] = mechanism
      a["ouo.crash.timestamp"] = timestampMs
      a["ouo.crash.frames"] = frames.toString()
      a["ouo.crash.images"] = images.toString()
    }
    o.optJSONObject("hang")?.let {
      a["ouo.hang.duration_ms"] = it.optLong("duration_ms")
      a["ouo.hang.fully_blocking"] = it.optBoolean("fully_blocking")
    }
    if (sessionId.isNotEmpty()) a["session.id"] = sessionId
    o.optString("arch").takeIf { it.isNotEmpty() }?.let { a["ouo.crash.arch"] = it }
    o.optJSONObject("signal")?.let { s ->
      a["ouo.crash.signal"] = s.optString("name")
      s.optString("address").takeIf { it.isNotEmpty() }?.let { a["ouo.crash.address"] = it }
    }
    o.optJSONObject("thread")?.let { if (it.has("main")) a["ouo.crash.thread_main"] = it.getBoolean("main") }
    return a
  }

  companion object {
    private val CAUSES = setOf("memory", "cpu", "launch_timeout", "watchdog", "unknown")
    private val MECHANISMS = setOf("jvm", "signal", "hang", "termination")

    private fun hex(s: String): Long = java.lang.Long.parseUnsignedLong(s.removePrefix("0x"), 16)

    fun parse(raw: String?): CrashReport? = runCatching {
      CrashReport(JSONObject(raw ?: return null)).takeIf { it.mechanism in MECHANISMS }
    }.getOrNull()
  }
}

/** The attributes of an exception the app handed over or that escaped a span. */
object Exceptions {
  fun attributes(t: Throwable, manual: Boolean): MutableMap<String, Any> {
    val a = LinkedHashMap<String, Any>()
    a["exception.type"] = t.javaClass.name
    a["exception.message"] = t.message ?: ""
    a["exception.stacktrace"] = stack(t)
    a["ouo.exception.fatal"] = false
    a["ouo.exception.handled"] = true
    a["ouo.exception.kind"] = "captured"
    if (manual) a["ouo.exception.source"] = "manual"
    return a
  }

  private fun stack(t: Throwable): String {
    val out = java.io.StringWriter()
    t.printStackTrace(java.io.PrintWriter(out))
    // Bounded before it is copied around: a stack overflow prints a thousand frames.
    return Text.cut(out.buffer.substring(0, minOf(out.buffer.length, MAX_STACKTRACE_BYTES * 2)).trimEnd(), MAX_STACKTRACE_BYTES)
  }
}
