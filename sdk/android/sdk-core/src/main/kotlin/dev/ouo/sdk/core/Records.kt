package dev.ouo.sdk.core

import dev.ouo.replay.core.ProtoWriter

enum class Severity(val number: Long, val text: String) {
  TRACE(1, "TRACE"), DEBUG(5, "DEBUG"), INFO(9, "INFO"), WARN(13, "WARN"), ERROR(17, "ERROR"), FATAL(21, "FATAL")
}

/** A span's identity: 32 and 16 lowercase hex characters. */
data class SpanIds(val traceId: String, val spanId: String, val sampled: Boolean = true) {
  val valid: Boolean get() = traceId.length == 32 && spanId.length == 16

  /** W3C `traceparent`. */
  fun traceparent(): String = "00-$traceId-$spanId-${if (sampled) "01" else "00"}"

  companion object {
    val INVALID = SpanIds("0".repeat(32), "0".repeat(16), false)
  }
}

/** One log record on its way out. [attributes] is the record's own map, changed in place by the pipeline. */
class LogRecord(
  val name: String,
  val timeMs: Long,
  val severity: Severity,
  var body: String,
  val attributes: MutableMap<String, Any>,
  val span: SpanIds? = null,
  val observedMs: Long = timeMs,
)

/** One ended span. */
class SpanRecord(
  var name: String,
  val ids: SpanIds,
  val parentSpanId: String?,
  val kind: Int,
  val startNanos: Long,
  val endNanos: Long,
  val attributes: MutableMap<String, Any>,
  /** 0 unset, 1 ok, 2 error. */
  val statusCode: Int = 0,
  var statusMessage: String = "",
)

/**
 * OTLP protobuf by hand on [ProtoWriter] (`logs.proto`, `trace.proto`, `common.proto`), so telemetry
 * costs the app no dependency. A record is encoded once, when it enters its batch; [request] wraps
 * encoded records in the resource and the scope.
 */
class OtlpEncoder(resource: Attrs, scopeName: String, scopeVersion: String, private val schemaUrl: String) {
  private val resourceBytes = ProtoWriter(512).apply { for ((k, v) in resource) message(1, keyValue(k, v)) }.toByteArray()
  private val scopeBytes = ProtoWriter(64).string(1, scopeName).string(2, scopeVersion).toByteArray()

  fun log(r: LogRecord): ByteArray {
    val w = ProtoWriter(512)
    w.fixed64(1, r.timeMs * 1_000_000)
    w.varint(2, r.severity.number)
    w.string(3, r.severity.text)
    if (r.body.isNotEmpty()) w.message(5, ProtoWriter(r.body.length + 8).string(1, r.body))
    for ((k, v) in r.attributes) w.message(6, keyValue(k, v))
    r.span?.takeIf { it.valid && it != SpanIds.INVALID }?.let {
      w.fixed32(8, if (it.sampled) 1 else 0)
      w.bytes(9, unhex(it.traceId))
      w.bytes(10, unhex(it.spanId))
    }
    w.fixed64(11, r.observedMs * 1_000_000)
    w.string(12, r.name)
    return w.toByteArray()
  }

  fun span(s: SpanRecord): ByteArray {
    val w = ProtoWriter(512)
    w.bytes(1, unhex(s.ids.traceId))
    w.bytes(2, unhex(s.ids.spanId))
    s.parentSpanId?.let { w.bytes(4, unhex(it)) }
    w.string(5, s.name)
    w.varint(6, s.kind.toLong())
    w.fixed64(7, s.startNanos)
    w.fixed64(8, maxOf(s.startNanos, s.endNanos))
    for ((k, v) in s.attributes) w.message(9, keyValue(k, v))
    if (s.statusCode != 0) {
      val status = ProtoWriter(32)
      if (s.statusMessage.isNotEmpty()) status.string(2, s.statusMessage)
      w.message(15, status.varint(3, s.statusCode.toLong()))
    }
    w.fixed32(16, if (s.ids.sampled) 1 else 0)
    return w.toByteArray()
  }

  /** `ExportLogsServiceRequest` and `ExportTraceServiceRequest` have the same field numbers down to the record. */
  fun request(records: List<ByteArray>): ByteArray {
    val size = records.sumOf { it.size + 6 }
    val scope = ProtoWriter(size + 128).bytes(1, scopeBytes)
    for (r in records) scope.bytes(2, r)
    if (schemaUrl.isNotEmpty()) scope.string(3, schemaUrl)
    val res = ProtoWriter(size + resourceBytes.size + 160).bytes(1, resourceBytes).message(2, scope)
    return ProtoWriter(res.size + 16).message(1, res).toByteArray()
  }

  companion object {
    private fun any(value: Any): ProtoWriter {
      val v = ProtoWriter(32)
      when (value) {
        is String -> v.string(1, value)
        is Boolean -> v.bool(2, value)
        is Long -> v.varint(3, value)
        is Int -> v.varint(3, value.toLong())
        is Double -> v.double(4, value)
        is List<*> -> v.message(5, ProtoWriter(64).apply { for (e in value) if (e != null) message(1, any(e)) })
        else -> v.string(1, value.toString())
      }
      return v
    }

    fun keyValue(key: String, value: Any): ProtoWriter = ProtoWriter(48).string(1, key).message(2, any(value))

    fun unhex(s: String): ByteArray = ByteArray(s.length / 2) { ((Character.digit(s[2 * it], 16) shl 4) or Character.digit(s[2 * it + 1], 16)).toByte() }
  }
}
