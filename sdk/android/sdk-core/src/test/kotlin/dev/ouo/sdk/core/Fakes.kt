package dev.ouo.sdk.core

import dev.ouo.replay.core.HttpAnswer
import dev.ouo.replay.core.HttpRequest
import dev.ouo.replay.core.Logger
import dev.ouo.replay.core.Transport
import java.io.ByteArrayInputStream
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList
import java.util.zip.GZIPInputStream

/** Time that moves only when a test says so; the wall clock can jump on its own. */
class FakeClock(var wall: Long = 1_800_000_000_000) : Clock {
  var mono = 1_000L

  override fun now() = wall

  override fun mono() = mono
}

/** The worker without a thread: [run] does what is queued, [advance] moves the clock through the timers. */
class FakeWorker(private val clock: FakeClock, private val guard: Guard = Guard()) : Worker {
  private class Timer(val at: Long, val task: () -> Unit)

  private val queue = ArrayDeque<() -> Unit>()
  private val timers = ArrayList<Timer>()
  private var running = false
  var full = false

  override val isCurrent get() = running

  override fun post(record: Boolean, task: () -> Unit): Boolean {
    if (full && record) return false
    queue.addLast(task)
    return true
  }

  override fun schedule(delayMs: Long, task: () -> Unit): () -> Unit {
    val t = Timer(clock.mono + maxOf(0, delayMs), task)
    timers.add(t)
    return { timers.remove(t) }
  }

  override fun await(timeoutMs: Long, task: () -> Unit): Boolean {
    post(false, task)
    run()
    return true
  }

  override fun close() {}

  fun run() {
    while (true) {
      val t = queue.removeFirstOrNull() ?: return
      running = true
      guard.run("worker", t)
      running = false
    }
  }

  fun advance(ms: Long) {
    run()
    val end = clock.mono + ms
    while (true) {
      val t = timers.filter { it.at <= end }.minByOrNull { it.at } ?: break
      timers.remove(t)
      val step = maxOf(0, t.at - clock.mono)
      clock.mono += step
      clock.wall += step
      running = true
      guard.run("timer", t.task)
      running = false
      run()
    }
    clock.wall += end - clock.mono
    clock.mono = end
  }
}

/** A collector that answers what a test wants. */
class FakeCollector : Transport {
  val requests = CopyOnWriteArrayList<HttpRequest>()
  @Volatile var status = 200

  override fun send(request: HttpRequest): HttpAnswer {
    if (status == 200) requests.add(request)
    return HttpAnswer(status)
  }

  fun records(): List<Received> = requests.flatMap { Decode.records(GZIPInputStream(ByteArrayInputStream(it.body)).readBytes(), it.url.endsWith("/v1/traces")) }
}

/** Everything of the core wired as the Android layer wires it. */
class Rig(
  val dir: File,
  sampleRate: Double = 1.0,
  beforeSend: ((HookRecord) -> HookRecord?)? = null,
  val clock: FakeClock = FakeClock(),
  val collector: FakeCollector = FakeCollector(),
  consent: Consent = Consent.GRANTED,
  bypassCap: Int = 10,
  maxRequestBytes: Int = 1 shl 20,
) {
  val guard = Guard()
  val worker = FakeWorker(clock, guard)
  val drops = DropCounter()
  val store = Store(File(dir, "state")).apply { if (consent != Consent.GRANTED) hold() }
  val changes = ArrayList<String?>()
  val sessions: SessionManager = SessionManager(
    store, worker, clock, SessionManager.Limits(30 * 60_000, 4 * 3_600_000, 15 * 60_000), sampleRate, { "1.0" },
    { e -> pipeline.event(e.name, e.attributes, timeMs = e.timeMs, about = e.session) }, { changes.add(it?.id) },
  )
  val pipeline: Pipeline = Pipeline({ sessions }, worker, clock, drops, guard, store, UrlSanitizer(), beforeSend, bypassCap, maxRequestBytes, Logger.NONE) { "Home" }

  init {
    pipeline.consent = consent
    pipeline.encoder = OtlpEncoder(mapOf("service.name" to "shop"), "ouo11y-android", "0", "schema")
    pipeline.outbox = Outbox(File(dir, "outbox"), "http://c/v1/traces", "http://c/v1/logs", "Basic x", collector, drops, 5L shl 20, Logger.NONE, { 1 })
  }

  fun launch(foreground: Boolean = true, crash: CrashMarker? = null): Rig {
    sessions.start(foreground)
    worker.post(false) { for (e in sessions.resolve(crash)) pipeline.event(e.name, e.attributes, timeMs = e.timeMs, about = e.session) }
    worker.run()
    return this
  }

  /** Everything recorded so far, delivered. */
  fun sent(): List<Received> {
    // First what is queued and what that queues in turn.
    worker.run()
    worker.await(0) { pipeline.persist() }
    val done = java.util.concurrent.CountDownLatch(1)
    pipeline.outbox.drain { done.countDown() }
    check(done.await(10, java.util.concurrent.TimeUnit.SECONDS))
    return collector.records()
  }

  fun kill() = pipeline.outbox.close()
}
