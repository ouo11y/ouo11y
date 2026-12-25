package dev.ouo.sdk.otel

import dev.ouo.sdk.Ouo
import dev.ouo.sdk.core.Attributes
import dev.ouo.sdk.core.LiveSpan
import dev.ouo.sdk.core.Severity
import dev.ouo.sdk.core.SpanIds
import io.opentelemetry.api.OpenTelemetry
import io.opentelemetry.api.common.AttributeKey
import io.opentelemetry.api.common.Value
import io.opentelemetry.api.logs.LogRecordBuilder
import io.opentelemetry.api.logs.Logger
import io.opentelemetry.api.logs.LoggerBuilder
import io.opentelemetry.api.logs.LoggerProvider
import io.opentelemetry.api.trace.Span
import io.opentelemetry.api.trace.SpanBuilder
import io.opentelemetry.api.trace.SpanContext
import io.opentelemetry.api.trace.SpanKind
import io.opentelemetry.api.trace.StatusCode
import io.opentelemetry.api.trace.TraceFlags
import io.opentelemetry.api.trace.TraceState
import io.opentelemetry.api.trace.Tracer
import io.opentelemetry.api.trace.TracerBuilder
import io.opentelemetry.api.trace.TracerProvider
import io.opentelemetry.context.Context
import io.opentelemetry.context.propagation.ContextPropagators
import java.time.Instant
import java.util.concurrent.TimeUnit

/**
 * The OpenTelemetry API over this SDK: spans and log records of code instrumented against the API
 * belong to the session and leave through the same outbox. Needs `opentelemetry-api` in the app.
 *
 * ```
 * val otel: OpenTelemetry = OuoOpenTelemetry.create()
 * val tracer = otel.getTracer("checkout")
 * ```
 *
 * It is not made global: an app that wants that calls `GlobalOpenTelemetry.set(otel)` itself. Metrics
 * are not recorded. Before `Ouo.start` and after `shutdown` everything here is a no-op.
 */
object OuoOpenTelemetry {
  @JvmStatic
  fun create(): OpenTelemetry {
    Ouo.externalSpan = {
      Span.current().spanContext.takeIf { it.isValid }?.let { SpanIds(it.traceId, it.spanId, it.isSampled) }
    }
    return Api
  }

  private object Api : OpenTelemetry {
    override fun getTracerProvider(): TracerProvider = Tracers

    override fun getLogsBridge(): LoggerProvider = Loggers

    override fun getPropagators(): ContextPropagators = ContextPropagators.create(io.opentelemetry.api.trace.propagation.W3CTraceContextPropagator.getInstance())
  }

  private object Tracers : TracerProvider {
    override fun get(name: String): Tracer = OuoTracer(name)

    override fun get(name: String, version: String): Tracer = OuoTracer(name)

    override fun tracerBuilder(name: String): TracerBuilder = object : TracerBuilder {
      override fun setSchemaUrl(url: String) = this

      override fun setInstrumentationVersion(version: String) = this

      override fun build(): Tracer = OuoTracer(name)
    }
  }

  private object Loggers : LoggerProvider {
    override fun loggerBuilder(name: String): LoggerBuilder = object : LoggerBuilder {
      override fun setSchemaUrl(url: String) = this

      override fun setInstrumentationVersion(version: String) = this

      override fun build(): Logger = Logger { OuoLogRecord(name) }
    }
  }
}

private class OuoTracer(private val scope: String) : Tracer {
  override fun spanBuilder(name: String): SpanBuilder = OuoSpanBuilder(name, scope)
}

private fun Any?.recorded(): Any? = if (this is List<*>) map { it.toString() } else Attributes.value(this)

private class OuoSpanBuilder(private val name: String, scope: String) : SpanBuilder {
  private var parent: Context? = null
  private var root = false
  private var kind = SpanKind.INTERNAL
  private var startMs: Long? = null
  private val attributes = linkedMapOf<String, Any>("otel.scope.name" to scope)

  override fun setParent(context: Context) = apply {
    parent = context
    root = false
  }

  override fun setNoParent() = apply { root = true }

  // Links are not on the wire of this SDK.
  override fun addLink(c: SpanContext) = this

  override fun addLink(c: SpanContext, a: io.opentelemetry.api.common.Attributes) = this

  override fun setAttribute(key: String, value: String) = put(key, value)

  override fun setAttribute(key: String, value: Long) = put(key, value)

  override fun setAttribute(key: String, value: Double) = put(key, value)

  override fun setAttribute(key: String, value: Boolean) = put(key, value)

  override fun <T : Any> setAttribute(key: AttributeKey<T>, value: T) = put(key.key, value)

  private fun put(key: String, value: Any?) = apply {
    val v = value.recorded()
    if (v != null && key.isNotEmpty() && !Attributes.isReserved(key)) attributes[key] = v
  }

  override fun setSpanKind(k: SpanKind) = apply { kind = k }

  override fun setStartTimestamp(t: Long, unit: TimeUnit) = apply { startMs = unit.toMillis(t) }

  override fun startSpan(): Span {
    val i = Ouo.instance ?: return Span.getInvalid()
    val live = i.guard.run("otel.startSpan") {
      val context = (if (parent != null) Span.fromContext(parent!!) else Span.current()).spanContext
      val from = if (root) null else if (context.isValid) SpanIds(context.traceId, context.spanId, context.isSampled) else if (parent == null) i.tracer.active() else null
      i.tracer.start(name, attributes, kind.ordinal + 1, from, startMs)
    }
    return if (live == null || live === LiveSpan.NOOP) Span.getInvalid() else OtelSpan(live)
  }
}

private class OtelSpan(private val live: LiveSpan) : Span {
  private val context = SpanContext.create(live.ids.traceId, live.ids.spanId, if (live.ids.sampled) TraceFlags.getSampled() else TraceFlags.getDefault(), TraceState.getDefault())

  private inline fun safely(block: () -> Unit): Span {
    Ouo.instance?.guard?.run("otel.span", block)
    return this
  }

  override fun <T : Any> setAttribute(key: AttributeKey<T>, value: T?): Span = safely {
    val v = value.recorded()
    if (v != null && key.key.isNotEmpty() && !Attributes.isReserved(key.key)) live.set(key.key, v)
  }

  // Events on spans are being removed from OpenTelemetry in favour of log records: recorded as such.
  override fun addEvent(name: String, a: io.opentelemetry.api.common.Attributes): Span = safely { event(name, a, null) }

  override fun addEvent(name: String, a: io.opentelemetry.api.common.Attributes, t: Long, unit: TimeUnit): Span = safely { event(name, a, unit.toMillis(t)) }

  private fun event(name: String, a: io.opentelemetry.api.common.Attributes, at: Long?) {
    val i = Ouo.instance ?: return
    if (name.isEmpty() || Attributes.isReserved(name)) return
    val m = LinkedHashMap<String, Any>()
    a.forEach { k, v -> v.recorded()?.let { if (!Attributes.isReserved(k.key)) m[k.key] = it } }
    m["ouo.event.custom"] = true
    i.pipeline.event(name, m, timeMs = at ?: i.clock.now(), span = live.ids)
  }

  override fun setStatus(code: StatusCode, description: String): Span = safely { live.status(code.ordinal, description) }

  override fun recordException(t: Throwable, a: io.opentelemetry.api.common.Attributes): Span = safely {
    val i = Ouo.instance ?: return@safely
    i.errors.span(t, live.ids)
    if (!i.errors.report(t)) return@safely
    val m = HashMap<String, Any>()
    a.forEach { k, v -> v.recorded()?.let { m[k.key] = it } }
    i.captureError(t, m, manual = false)
  }

  override fun updateName(name: String): Span = safely { if (name.isNotEmpty()) live.name = name }

  override fun end() {
    safely { live.end() }
  }

  override fun end(t: Long, unit: TimeUnit) {
    safely { live.end(unit.toNanos(t)) }
  }

  override fun getSpanContext(): SpanContext = context

  override fun isRecording(): Boolean = live.recording
}

private class OuoLogRecord(scope: String) : LogRecordBuilder {
  private val attributes = linkedMapOf<String, Any>("otel.scope.name" to scope)
  private var timeMs: Long? = null
  private var context: Context? = null
  private var severity = Severity.INFO
  private var text = ""
  private var event: String? = null

  override fun setTimestamp(t: Long, unit: TimeUnit) = apply { timeMs = unit.toMillis(t) }

  override fun setTimestamp(t: Instant) = apply { timeMs = t.toEpochMilli() }

  override fun setObservedTimestamp(t: Long, unit: TimeUnit) = this

  override fun setObservedTimestamp(t: Instant) = this

  override fun setContext(c: Context) = apply { context = c }

  override fun setSeverity(s: io.opentelemetry.api.logs.Severity) = apply {
    val n = s.severityNumber
    if (n > 0) severity = Severity.entries[(n - 1) / 4]
  }

  override fun setSeverityText(s: String) = this

  override fun setBody(b: String) = apply { text = b }

  override fun setBody(b: Value<*>) = apply { text = b.asString() }

  override fun <T : Any> setAttribute(key: AttributeKey<T>, value: T?) = apply {
    if (key.key == "event.name") event = value?.toString()
    else value.recorded()?.let { if (!Attributes.isReserved(key.key)) attributes[key.key] = it }
  }

  override fun setEventName(name: String) = apply { event = name }

  override fun emit() {
    val i = Ouo.instance ?: return
    i.guard.run("otel.log") {
      val c = (if (context != null) Span.fromContext(context!!) else Span.current()).spanContext
      val span = if (c.isValid) SpanIds(c.traceId, c.spanId, c.isSampled) else i.tracer.active()
      val name = event?.takeIf { it.isNotEmpty() && !Attributes.isReserved(it) }
      if (name == null) attributes["message"] = text.take(1024) else attributes["ouo.event.custom"] = true
      i.pipeline.event(name ?: "log", attributes, severity, timeMs ?: i.clock.now(), text, span)
    }
  }
}
