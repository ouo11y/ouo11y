package dev.ouo.sdk.core

import dev.ouo.replay.core.DiskQueue
import dev.ouo.replay.core.Gzip
import dev.ouo.replay.core.HttpRequest
import dev.ouo.replay.core.Logger
import dev.ouo.replay.core.ReplayEnvelope
import dev.ouo.replay.core.Transport
import java.io.File
import org.json.JSONArray
import org.json.JSONObject

/**
 * Finished OTLP requests on their way to the collector: gzip bodies in a folder, written before they
 * are sent, retried across outages and restarts ([DiskQueue]). A request's tag says what it holds:
 * `<signal>.<records>[.b]`, `b` when a record of the bypass set is inside (evicted last, TRN-11).
 */
class Outbox(
  private val directory: File,
  private val tracesUrl: String,
  private val logsUrl: String,
  private val authorization: String,
  transport: Transport,
  private val drops: DropCounter,
  maxBytes: Long,
  logger: Logger,
  retryDelayMs: (Int) -> Long = DiskQueue.Config.fullJitter(),
) {
  private val queue = DiskQueue(
    directory,
    DiskQueue.Config(maxBytes, retryDelayMs, maxEntries = MAX_REQUESTS, keepLongest = { it.endsWith(".b") }),
    transport,
    logger,
    rejectedRecords = { ReplayEnvelope.rejectedLogRecords(it.body) },
    onOutcome = ::finished,
  ) { entry, body ->
    val headers = LinkedHashMap<String, String>()
    if (authorization.isNotEmpty()) headers["Authorization"] = authorization
    headers["Content-Type"] = "application/x-protobuf"
    headers["Content-Encoding"] = "gzip"
    HttpRequest(if (entry.tag.startsWith("span.")) tracesUrl else logsUrl, headers, body)
  }

  fun put(signal: String, request: ByteArray, records: Int, bypass: Boolean) {
    val stored = queue.put(Gzip.compress(request), "$signal.$records${if (bypass) ".b" else ""}")
    // Sent once from memory all the same, so this counts what a kill can lose.
    if (!stored) drops.count(signal, "persistence_failed", records.toLong())
  }

  /** Sends what is queued, in this run or by earlier ones; [done] once it is empty or its oldest request failed again. */
  fun drain(done: () -> Unit = {}) = try {
    queue.drain(done)
  } catch (e: Exception) {
    done()
  }

  /** Also after [close]: a denial may come through late, and what it is about must go. */
  fun clear() {
    try {
      queue.removeAll()
    } catch (e: java.util.concurrent.RejectedExecutionException) {
      delete()
    } catch (e: java.util.concurrent.CancellationException) {
      // Closed while this waited.
      delete()
    }
  }

  private fun delete() = DiskQueue.list(directory).forEach { it.file.delete() }

  val count: Int get() = queue.count

  fun close() = queue.close()

  private fun finished(tag: String, outcome: DiskQueue.Outcome) {
    val parts = tag.split('.')
    val n = parts.getOrNull(1)?.toLongOrNull() ?: return
    val reason = when (outcome) {
      DiskQueue.Outcome.SENT -> return
      DiskQueue.Outcome.PARTIAL_REJECTED -> "partial_rejected"
      DiskQueue.Outcome.REJECTED_STATUS -> "rejected_status"
      DiskQueue.Outcome.EVICTED -> "outbox_evicted"
      DiskQueue.Outcome.UNREADABLE -> "persistence_failed"
    }
    drops.count(parts[0], reason, n)
  }

  private companion object {
    const val MAX_REQUESTS = 500
  }
}

/** What `beforeSend` sees: a copy of a record it may change, or drop by returning null. */
class HookRecord(val type: String, var name: String, var body: String, val attributes: MutableMap<String, Any>)

/** One entry of `ouo.last_events`. */
class RecentEvent(val session: String, val ts: Long, val name: String, val body: String)

/** The last events of the session's timeline, what an error or a feedback carries as `ouo.last_events` (C2.1, C10). Worker only. */
class RecentEvents {
  private val entries = ArrayDeque<RecentEvent>()

  fun add(r: LogRecord) {
    val session = r.attributes["session.id"] as? String ?: return
    entries.addLast(RecentEvent(session, r.timeMs, r.name, Text.cut(summary(r), BODY_BYTES)))
    if (entries.size > MAX) entries.removeFirst()
  }

  /** `[{ts,name,body}]`, oldest first; null when the session has none. */
  fun json(session: String): String? {
    val own = entries.filter { it.session == session }.sortedBy { it.ts }
    if (own.isEmpty()) return null
    return JSONArray(own.map { JSONObject().put("ts", it.ts).put("name", it.name).put("body", it.body) }).toString()
  }

  fun clear() = entries.clear()

  private fun summary(r: LogRecord): String {
    fun a(k: String) = r.attributes[k]?.toString() ?: ""
    return when (r.name) {
      "navigation" -> a("url.path")
      "exception" -> listOf(a("exception.type"), a("exception.message")).filter { it.isNotEmpty() }.joinToString(": ")
      "http.request", "http.request.failed" ->
        listOf(a("http.request.method"), a("url.full"), a("http.response.status_code")).filter { it.isNotEmpty() }.joinToString(" ")
      else -> if (r.body != r.name) r.body else ""
    }
  }

  private companion object {
    const val MAX = 20
    const val BODY_BYTES = 200
  }
}

/** The screen and last events of the running session, persisted so the next launch can put them on a crash of this run. */
data class ScreenContext(val sessionId: String, val screen: String, val events: String?) {
  fun toJson(): String = JSONObject().put("sessionId", sessionId).put("screen", screen).putOpt("events", events).toString()

  companion object {
    const val FILE = "context.json"

    fun parse(raw: String?): ScreenContext? = runCatching {
      val o = JSONObject(raw ?: return null)
      ScreenContext(o.getString("sessionId"), o.optString("screen"), o.optString("events").ifEmpty { null })
    }.getOrNull()
  }
}

/** Telemetry consent: PENDING keeps records in memory and off the disk, DENIED records nothing. */
enum class Consent { GRANTED, PENDING, DENIED }

/**
 * The one road every record takes (spec sections 6 and 8). On the app's thread a record only gets
 * its time, its session and the app's attributes; the worker does the rest, in order: common
 * attributes, rate limit, URL sanitising, `beforeSend`, truncation, the last-events buffer, session
 * sampling, encoding, batching, and the write to the [Outbox].
 */
class Pipeline(
  private val sessions: () -> SessionManager,
  private val worker: Worker,
  private val clock: Clock,
  private val drops: DropCounter,
  private val guard: Guard,
  private val store: Store,
  private val sanitizer: UrlSanitizer,
  private val beforeSend: ((HookRecord) -> HookRecord?)?,
  private val bypassCap: Int,
  private val maxRequestBytes: Int,
  private val logger: Logger,
  private val screen: () -> String,
) {
  /** Resolved on the worker before the first record is written: the resource needs the app's version. */
  @Volatile lateinit var encoder: OtlpEncoder
  @Volatile lateinit var outbox: Outbox
  @Volatile var serviceVersion = "unknown"

  @Volatile var consent = Consent.GRANTED
  /** False after shutdown. */
  @Volatile var open = true

  /** The app's session attributes, prefixed, replaced as a whole. */
  @Volatile var appAttributes: Attrs = emptyMap()

  val recent = RecentEvents()

  /** Sees every bypass record before it is sent (replay buffers, error taps). On the worker. */
  @Volatile var onBypass: (Attrs) -> Unit = {}

  private class Batch(val signal: String) {
    val records = ArrayList<ByteArray>()
    var bytes = 0
    var bypass = false
  }

  private val logs = Batch("log")
  private val spans = Batch("span")
  private var flushArmed = false
  private var dropsArmed = false
  private var contextArmed = false
  private var lastContext: ScreenContext? = null
  private var inHook = false
  private var bypassSession = ""
  private var bypassCount = 0
  private val rates = HashMap<String, LongArray>()

  /** Whether anything is recorded at all right now. */
  val recording: Boolean get() = open && consent != Consent.DENIED && !guard.disabled

  init {
    drops.onPending = { if (open) worker.post { armDrops() } }
  }

  /**
   * Records an event. [about]: the session it names when that is not the current one. [complete]
   * adds what only the worker should gather (the last events, memory, network). [now]: on the
   * worker, written before this returns, to keep an order. The app's `beforeSend` runs in it, so
   * never with a lock held that the app's threads take; without it the record is only queued.
   */
  fun event(
    name: String,
    attributes: Attrs,
    severity: Severity = Severity.INFO,
    timeMs: Long = clock.now(),
    body: String = name,
    span: SpanIds? = null,
    about: Session? = null,
    previousRun: Boolean = false,
    now: Boolean = false,
    complete: ((MutableMap<String, Any>) -> Unit)? = null,
  ) {
    if (!recording) {
      if (guard.disabled) drops.count("log", "self_disabled")
      return
    }
    val named = about != null || attributes.containsKey("session.id")
    val stamp = if (named) null else sessions().stamp()
    val app = if (previousRun) emptyMap() else appAttributes
    val skipHook = inHook && worker.isCurrent
    val observed = clock.now()
    val task = { write(name, attributes, severity, timeMs, observed, body, span, stamp, app, skipHook, complete) }
    if (now && worker.isCurrent && !skipHook) {
      guard.run("pipeline", task)
      return
    }
    val droppable = name != "session.start" && name != "session.end" && !Sampling.isBypass(attributes + ("event.name" to name))
    if (!worker.post(droppable, task) && name != DropCounter.EVENT) drops.count("log", "queue_full")
  }

  private fun write(
    name: String, own: Attrs, severity: Severity, timeMs: Long, observed: Long, body: String, span: SpanIds?,
    stamp: SessionManager.Stamp?, app: Attrs, skipHook: Boolean, complete: ((MutableMap<String, Any>) -> Unit)?,
  ) {
    if (!recording) return
    val a = LinkedHashMap<String, Any>()
    a["event.name"] = name
    a.putAll(own)
    a["event.name"] = name
    val internal = name == DropCounter.EVENT
    val bypass = Sampling.isBypass(a)
    var sampled = true
    if (stamp != null) {
      val s = stamp.session
      if (s != null) {
        a["session.id"] = s.id
        s.previousId?.let { a["session.previous_id"] = it }
        sampled = s.sampled
      } else if (bypass) {
        a["session.id"] = sessions().lastId()
        a["ouo.session.expired"] = true
        sampled = sessions().lastSampled()
      } else {
        if (!internal) drops.count("log", "no_session")
        return
      }
      common(a, stamp.user ?: if (stamp.early) sessions().user() else null, app)
    } else {
      // A record about a session it names (its start, its end, a crash of the previous run).
      val id = a["session.id"] as String
      // Its user and its version, not today's: both may have changed since.
      val s = sessions().known(id)
      sampled = s?.sampled ?: sampledById(id)
      if (s != null) {
        if (s.userId.isNotEmpty()) a.putIfAbsent("user.id", s.userId)
        if (s.serviceVersion.isNotEmpty()) a.putIfAbsent("service.version", s.serviceVersion)
      }
      common(a, sessions().user()?.takeIf { it.id == a["user.id"] }, app)
    }
    complete?.let { c -> guard.run("pipeline.complete") { c(a) } }
    if (!internal && limited(name)) {
      drops.count("log", "rate_limited")
      return
    }
    for (key in EXCEPTION_TEXT) (a[key] as? String)?.let { a[key] = sanitizer.sanitizeText(it) }
    urls(a)
    var text = body
    if (!internal && !skipHook) {
      val out = hook("log", name, text, a) ?: return drops.count("log", "before_send")
      text = out.body
      replace(a, out.attributes)
    }
    finish(a)
    val r = LogRecord(name, timeMs, severity, Text.cut(text, MAX_STRING_BYTES), a, span, observed)
    recent.add(r)
    persistContext(name)
    if (bypass) guard.run("pipeline.bypass") { onBypass(a) }
    if (!sampled) {
      if (!bypass || !withinCap(a)) {
        if (!internal) drops.count("log", "sampling")
        return
      }
      a["ouo.sampling.bypass"] = true
    }
    add(logs, encoder.log(r), bypass)
  }

  /** The rate the previous run used is not known: its crashes are always worth sending. */
  @Volatile var sampledById: (String) -> Boolean = { true }

  /** The attributes a span starts with; null when no session is valid (it is dropped when it ends). */
  fun spanStart(attributes: MutableMap<String, Any>): SessionManager.Stamp {
    val stamp = sessions().stamp()
    for ((k, v) in appAttributes) attributes.putIfAbsent(k, v)
    return stamp
  }

  fun span(record: SpanRecord, stamp: SessionManager.Stamp) {
    if (!recording) {
      if (guard.disabled) drops.count("span", "self_disabled")
      return
    }
    val skipHook = inHook && worker.isCurrent
    val posted = worker.post(record = true) {
      if (!recording) return@post
      val s = stamp.session ?: return@post drops.count("span", "no_session")
      val a = record.attributes
      a["session.id"] = s.id
      s.previousId?.let { a["session.previous_id"] = it }
      common(a, stamp.user ?: if (stamp.early) sessions().user() else null, emptyMap())
      urls(a)
      // An error's message, as on an `exception`.
      record.statusMessage = sanitizer.sanitizeText(record.statusMessage)
      if (!s.sampled) return@post drops.count("span", "sampling")
      if (!skipHook) {
        val out = hook("span", record.name, record.statusMessage, a) ?: return@post drops.count("span", "before_send")
        if (out.name.isNotEmpty()) record.name = out.name
        record.statusMessage = out.body
        replace(a, out.attributes)
      }
      finish(a)
      add(spans, encoder.span(record), false)
    }
    if (!posted) drops.count("span", "queue_full")
  }

  /** The one place they are sanitised, whoever recorded them: the SDK, `startSpan`, an OpenTelemetry instrumentation. */
  private fun urls(a: MutableMap<String, Any>) {
    for (key in URLS) (a[key] as? String)?.let { a[key] = sanitizer.sanitize(it) }
  }

  private fun common(a: MutableMap<String, Any>, user: User?, app: Attrs) {
    a["ouo.platform"] = "mobile"
    a.putIfAbsent("service.version", serviceVersion)
    if (user != null) a.putIfAbsent("user.id", user.id)
    if ("user.id" in a) a["ouo.user.anonymous"] = false
    for ((k, v) in app) a.putIfAbsent(k, v)
    user?.attributes?.forEach { (k, v) -> a.putIfAbsent(UserAttributes.PREFIX + k, v) }
  }

  /** The app's hook on a copy. Null: drop the record. A hook that throws leaves the record as it was. */
  private fun hook(type: String, name: String, body: String, a: Map<String, Any>): HookRecord? {
    val h = beforeSend ?: return HookRecord(type, name, body, LinkedHashMap(a))
    inHook = true
    try {
      return h(HookRecord(type, name, body, LinkedHashMap(a)))
    } catch (t: Throwable) {
      guard.hostFailed("beforeSend", t)
      return HookRecord(type, name, body, LinkedHashMap(a))
    } finally {
      inHook = false
    }
  }

  private fun replace(a: MutableMap<String, Any>, next: Map<String, Any>) {
    a.clear()
    for ((k, v) in next as Map<*, *>) if (k is String) (if (v is List<*>) v else Attributes.value(v))?.let { a[k] = it }
  }

  private fun finish(a: MutableMap<String, Any>) {
    val removed = Attributes.truncate(a)
    if (removed.isNotEmpty()) logger.warn("record over the attribute limit, removed: ${removed.joinToString()}")
  }

  /** ERR-10: a loop that throws or logs cannot flood the network: 30 exceptions and 300 of any other event in 10 s. */
  private fun limited(name: String): Boolean {
    val now = clock.mono()
    // Custom names are unlimited: beyond a bound they share one window.
    val key = if (name in rates || rates.size < 64) name else "*"
    val w = rates.getOrPut(key) { longArrayOf(now, 0) }
    if (now - w[0] >= RATE_WINDOW_MS) {
      w[0] = now
      w[1] = 0
    }
    return ++w[1] > if (name == "exception") 30 else 300
  }

  /** SMP-7: a few bypass records per unsampled session; what ended the process is never capped. */
  private fun withinCap(a: Attrs): Boolean {
    val kind = a["ouo.exception.kind"]
    if (kind == "native" || kind == "termination") return true
    val id = a["session.id"].toString()
    if (id != bypassSession) {
      bypassSession = id
      bypassCount = 0
    }
    return ++bypassCount <= bypassCap
  }

  private fun add(b: Batch, record: ByteArray, bypass: Boolean) {
    if (record.size > maxRequestBytes) return drops.count(b.signal, "too_large")
    if (consent == Consent.PENDING && b.records.size >= MAX_HELD) return drops.count(b.signal, "queue_full")
    if (b.records.isNotEmpty() && b.bytes + record.size > maxRequestBytes) seal(b)
    b.records.add(record)
    b.bytes += record.size
    b.bypass = b.bypass || bypass
    if (b.records.size >= MAX_BATCH) seal(b)
    if (b.records.isNotEmpty() && !flushArmed) {
      flushArmed = true
      worker.schedule(FLUSH_MS) {
        flushArmed = false
        persist()
      }
    }
  }

  /** Writes a batch to the outbox; while consent is pending it stays in memory. */
  private fun seal(b: Batch) {
    if (b.records.isEmpty() || consent != Consent.GRANTED) return
    // Held records can be more than one request.
    var from = 0
    while (from < b.records.size) {
      var to = from
      var bytes = 0
      while (to < b.records.size && to - from < MAX_BATCH && (to == from || bytes + b.records[to].size <= maxRequestBytes)) bytes += b.records[to++].size
      val chunk = b.records.subList(from, to)
      outbox.put(b.signal, encoder.request(chunk), chunk.size, b.bypass)
      from = to
    }
    b.records.clear()
    b.bytes = 0
    b.bypass = false
  }

  /** On the worker: everything recorded so far is on disk when it returns. */
  fun persist() {
    seal(logs)
    seal(spans)
  }

  /** On the worker: consent denied, or the SDK is off. */
  fun discard() {
    for (b in listOf(logs, spans)) {
      b.records.clear()
      b.bytes = 0
      b.bypass = false
    }
    recent.clear()
    lastContext = null
  }

  private fun armDrops() {
    if (dropsArmed) return
    dropsArmed = true
    worker.schedule(FLUSH_MS) {
      dropsArmed = false
      reportDrops()
    }
  }

  /** On the worker. The counts stay until a session is there to report them on. */
  fun reportDrops() {
    if (!recording || sessions().active() == null) return
    for (d in drops.take()) {
      event(DropCounter.EVENT, mapOf("ouo.sdk.drop.signal" to d.signal, "ouo.sdk.drop.reason" to d.reason, "ouo.sdk.drop.count" to d.count), now = true)
    }
  }

  private fun persistContext(name: String) {
    if (name in PERSIST_AT_ONCE) return saveContext()
    if (contextArmed) return
    contextArmed = true
    worker.schedule(CONTEXT_MS) {
      contextArmed = false
      saveContext()
    }
  }

  /** On the worker. */
  fun saveContext() {
    val s = sessions().last() ?: return
    val c = ScreenContext(s.id, screen(), recent.json(s.id))
    if (c == lastContext) return
    lastContext = c
    store.write(ScreenContext.FILE, c.toJson())
  }

  private companion object {
    val URLS = arrayOf("url.full", "http.url")
    val EXCEPTION_TEXT = arrayOf("exception.message", "exception.stacktrace")
    val PERSIST_AT_ONCE = setOf("ui.tap", "navigation", "exception")
    const val FLUSH_MS = 1_000L
    const val CONTEXT_MS = 5_000L
    const val MAX_BATCH = 64
    const val MAX_HELD = 1_000
    const val RATE_WINDOW_MS = 10_000L
  }
}
