package dev.ouo.sdk.core

import java.lang.ref.WeakReference
import java.util.concurrent.ThreadLocalRandom
import java.util.concurrent.atomic.AtomicBoolean

object SpanKind {
  const val INTERNAL = 1
  const val SERVER = 2
  const val CLIENT = 3
  const val PRODUCER = 4
  const val CONSUMER = 5
}

/** An open span. Every method is safe from any thread and after [end]. */
class LiveSpan internal constructor(
  private val tracer: Tracer?,
  @Volatile var name: String,
  val ids: SpanIds,
  val parentSpanId: String?,
  private val kind: Int,
  private val attributes: MutableMap<String, Any>,
  internal val stamp: SessionManager.Stamp?,
  private val startNanos: Long,
) {
  private val startedMono = System.nanoTime()
  private val ended = AtomicBoolean()
  private var statusCode = 0
  private var statusMessage = ""

  val recording: Boolean get() = tracer != null && !ended.get()

  @Synchronized
  fun set(key: String, value: Any) {
    if (recording && (attributes.size < MAX_ATTRIBUTES || attributes.containsKey(key))) attributes[key] = value
  }

  @Synchronized
  fun status(code: Int, message: String) {
    if (!recording) return
    statusCode = code
    statusMessage = if (code == 2) Text.cut(message, 1024) else ""
  }

  @Synchronized
  fun end(endNanos: Long = startNanos + (System.nanoTime() - startedMono)) {
    if (tracer == null || !ended.compareAndSet(false, true)) return
    tracer.ended(SpanRecord(name, ids, parentSpanId, kind, startNanos, endNanos, LinkedHashMap(attributes), statusCode, statusMessage), stamp!!)
  }

  companion object {
    private const val MAX_ATTRIBUTES = 128
    val NOOP = LiveSpan(null, "", SpanIds.INVALID, null, SpanKind.INTERNAL, HashMap(), null, 0)
  }
}

/** Starts spans and knows the one active on each thread. */
class Tracer(private val pipeline: Pipeline, private val clock: Clock, private val sanitize: (String) -> String) {
  private val current = ThreadLocal<SpanIds?>()

  /** The span another tracing API made active on this thread (the OpenTelemetry bridge sets it). */
  @Volatile var external: (() -> SpanIds?)? = null

  fun active(): SpanIds? = current.get() ?: external?.invoke()?.takeIf { it.valid && it.traceId != SpanIds.INVALID.traceId }

  /** Makes [ids] the active span of this thread; returns what was active before, for [restore]. */
  fun activate(ids: SpanIds): SpanIds? = current.get().also { current.set(ids) }

  fun restore(previous: SpanIds?) = if (previous == null) current.remove() else current.set(previous)

  fun start(name: String, attributes: Attrs = emptyMap(), kind: Int = SpanKind.INTERNAL, parent: SpanIds? = active(), startMs: Long? = null): LiveSpan {
    if (!pipeline.recording) return LiveSpan.NOOP
    val a = LinkedHashMap<String, Any>(attributes)
    val stamp = pipeline.spanStart(a)
    val from = parent?.takeIf { it.valid && it.traceId != SpanIds.INVALID.traceId }
    val ids = SpanIds(from?.traceId ?: hex(2), hex(1), stamp.session?.sampled ?: false)
    return LiveSpan(this, name.ifEmpty { "span" }, ids, from?.spanId, kind, a, stamp, (startMs ?: clock.now()) * 1_000_000)
  }

  internal fun ended(record: SpanRecord, stamp: SessionManager.Stamp) = pipeline.span(record, stamp)

  // ---- requests ----

  /** A request's span: `HTTP GET`, CLIENT. The pipeline sanitises `url.full`. */
  fun request(method: String, url: String): LiveSpan {
    val recorded = sanitize(url)
    val a = LinkedHashMap<String, Any>()
    a["http.request.method"] = method
    a["url.full"] = url
    UrlSanitizer.parse(recorded)?.let {
      a["server.address"] = it.host
      a["url.scheme"] = it.scheme
      a["url.path"] = it.path
      it.port?.let { p -> a["server.port"] = p.toLong() }
    }
    return start("HTTP $method", a, SpanKind.CLIENT)
  }

  private fun hex(longs: Int): String {
    val r = ThreadLocalRandom.current()
    val out = StringBuilder(longs * 16)
    repeat(longs) {
      var v = r.nextLong()
      while (v == 0L) v = r.nextLong()
      out.append(java.lang.Long.toHexString(v).padStart(16, '0'))
    }
    return out.toString()
  }
}

/**
 * Remembers recent errors by identity: the span an error escaped from, whether it was reported, and
 * the last failed request, so an `exception` carries the trace it belongs to and one error reported
 * twice is one record.
 */
class ErrorMemory(private val clock: Clock) {
  private class Known(val error: WeakReference<Throwable>, var span: SpanIds?, var reported: Boolean)

  private val known = ArrayDeque<Known>()
  private var failed: Pair<SpanIds, Long>? = null

  @Synchronized
  private fun entry(t: Throwable): Known =
    known.firstOrNull { it.error.get() === t } ?: Known(WeakReference(t), null, false).also {
      known.addLast(it)
      if (known.size > MAX) known.removeFirst()
    }

  @Synchronized
  fun span(t: Throwable, ids: SpanIds) {
    val e = entry(t)
    if (e.span == null) e.span = ids
  }

  /** False when this very error was reported before. */
  @Synchronized
  fun report(t: Throwable): Boolean = entry(t).let { e -> !e.reported.also { e.reported = true } }

  @Synchronized
  fun failedRequest(ids: SpanIds) {
    failed = ids to clock.mono()
  }

  /** The span the error belongs to and the rule that said so (`ouo.exception.trace_link`). */
  @Synchronized
  fun link(t: Throwable, active: SpanIds?): Pair<SpanIds, String>? {
    known.firstOrNull { it.error.get() === t }?.span?.let { return it to "span" }
    if (active != null) return active to "active_span"
    return failed?.takeIf { clock.mono() - it.second <= FAILED_REQUEST_MS }?.let { it.first to "failed_request" }
  }

  private companion object {
    const val MAX = 32
    const val FAILED_REQUEST_MS = 2_000L
  }
}
