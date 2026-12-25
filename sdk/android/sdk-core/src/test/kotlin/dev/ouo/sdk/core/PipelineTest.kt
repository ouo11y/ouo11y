package dev.ouo.sdk.core

import dev.ouo.replay.core.Logger
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.zip.GZIPInputStream
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class PipelineTest {
  @get:Rule val tmp = TemporaryFolder()

  private val unhandled = mapOf<String, Any>("exception.type" to "E", "ouo.exception.handled" to false, "ouo.exception.kind" to "hang")

  @Test
  fun aRecordCarriesItsSessionAndWhatTheAppSet() {
    val r = Rig(tmp.root).launch()
    r.sessions.setUser(User("u", mapOf("plan" to "pro", "shop" to "user")))
    r.pipeline.appAttributes = mapOf("ouo.attr.shop" to "app")
    r.pipeline.event("checkout", mapOf("n" to 3L, "ok" to true, "x" to 1.5), body = "hello")
    val e = r.sent().first { it.name == "checkout" }
    assertEquals("hello", e.body)
    assertEquals(9L, e.severity)
    assertEquals(3L, e.attributes["n"])
    assertEquals(true, e.attributes["ok"])
    assertEquals(1.5, e.attributes["x"])
    assertEquals("u", e.attributes["user.id"])
    assertEquals("pro", e.attributes["ouo.attr.plan"])
    assertEquals("app", e.attributes["ouo.attr.shop"])
    assertEquals("mobile", e.attributes["ouo.platform"])
    assertEquals("checkout", e.attributes["event.name"])
    assertEquals(r.sessions.last()!!.id, e.attributes["session.id"])
    r.kill()
  }

  /** The app was updated and somebody else signed in since: the report is about the session it names. */
  @Test
  fun aReportOfThePreviousRunHasItsUserAndVersion() {
    val before = Rig(tmp.root).launch()
    before.sessions.setUser(User("then", mapOf("plan" to "pro")))
    val session = before.sessions.last()!!
    val version = session.serviceVersion
    before.worker.run() // what it wrote is all that is left of it
    before.kill()
    val r = Rig(tmp.root, clock = FakeClock(before.clock.wall + 5_000)).launch(crash = CrashMarker(session.id, session.startedAt + 700, session.startedAt))
    r.pipeline.serviceVersion = "after"
    r.sessions.setUser(User("now"))
    r.pipeline.event("exception", unhandled + ("session.id" to session.id), previousRun = true)
    r.pipeline.event("x", emptyMap())
    val sent = r.sent()
    val e = sent.first { it.name == "exception" }.attributes
    assertEquals("then", e["user.id"])
    assertEquals(false, e["ouo.user.anonymous"])
    assertEquals(version, e["service.version"])
    assertNull(e["ouo.attr.plan"])
    assertEquals("now", sent.first { it.name == "x" }.attributes["user.id"])
    r.kill()
  }

  @Test
  fun beforeSendChangesDropsAndMayThrow() {
    val r = Rig(tmp.root, beforeSend = { h ->
      when (h.name) {
        "drop" -> null
        "throw" -> error("app bug")
        else -> h.also {
          it.attributes["card"] = "***"
          it.body = "changed"
        }
      }
    }).launch()
    for (n in listOf("drop", "throw", "keep")) r.pipeline.event(n, mapOf("card" to "4111"))
    val sent = r.sent().associateBy { it.name }
    assertNull(sent["drop"])
    assertEquals("4111", sent["throw"]!!.attributes["card"])
    assertEquals("***", sent["keep"]!!.attributes["card"])
    assertEquals("changed", sent["keep"]!!.body)
    assertEquals(1L, r.drops.totals()["log/before_send"])
    assertEquals(0, r.guard.errorCount)
    r.kill()
  }

  @Test
  fun aHookThatRecordsDoesNotLoop() {
    lateinit var r: Rig
    r = Rig(tmp.root, beforeSend = { h ->
      r.pipeline.event("from-hook", emptyMap())
      h
    })
    r.launch()
    r.pipeline.event("x", emptyMap())
    assertEquals(2, r.sent().count { it.name == "from-hook" })
    r.kill()
  }

  @Test
  fun anUnsampledSessionSendsOnlyUnhandledErrors() {
    val r = Rig(tmp.root, sampleRate = 0.0, bypassCap = 2).launch()
    r.pipeline.event("x", emptyMap())
    r.pipeline.event("exception", mapOf("ouo.exception.handled" to true))
    repeat(4) { r.pipeline.event("exception", unhandled) }
    r.pipeline.event("exception", unhandled + ("ouo.exception.kind" to "native"))
    val sent = r.sent()
    assertEquals(3, sent.size)
    assertTrue(sent.all { it.attributes["ouo.sampling.bypass"] == true })
    r.kill()
  }

  @Test
  fun aLoopIsLimited() {
    val r = Rig(tmp.root).launch()
    repeat(100) { r.pipeline.event("exception", mapOf("ouo.exception.handled" to true)) }
    repeat(400) { r.pipeline.event("spam", emptyMap()) }
    r.worker.run()
    r.worker.advance(11_000)
    r.pipeline.event("spam", emptyMap())
    val sent = r.sent()
    assertEquals(30, sent.count { it.name == "exception" })
    assertEquals(301, sent.count { it.name == "spam" })
    val dropped = sent.filter { it.name == "ouo.sdk.dropped" && it.attributes["ouo.sdk.drop.reason"] == "rate_limited" }
    assertEquals(170L, dropped.sumOf { it.attributes["ouo.sdk.drop.count"] as Long })
    r.kill()
  }

  @Test
  fun aFullQueueRefusesRecordsNotErrors() {
    val r = Rig(tmp.root).launch()
    r.worker.full = true
    r.pipeline.event("x", emptyMap())
    r.pipeline.event("exception", unhandled)
    r.worker.full = false
    assertEquals(listOf("session.start", "exception"), r.sent().map { it.name })
    assertEquals(1L, r.drops.totals()["log/queue_full"])
    r.kill()
  }

  @Test
  fun pendingConsentTouchesNoDisk() {
    val r = Rig(tmp.root, consent = Consent.PENDING).launch()
    r.pipeline.event("x", emptyMap())
    r.worker.advance(10_000)
    assertEquals(emptyList<File>(), tmp.root.walk().filter { it.isFile }.toList())
    r.pipeline.consent = Consent.GRANTED
    r.worker.await(0) { r.store.allow() }
    assertEquals(listOf("session.start", "x"), r.sent().map { it.name })
    assertTrue(File(tmp.root, "state/session.json").exists())
    r.kill()
  }

  @Test
  fun deniedConsentRecordsNothing() {
    val r = Rig(tmp.root).launch()
    r.pipeline.event("x", emptyMap())
    r.pipeline.consent = Consent.DENIED
    r.pipeline.event("y", emptyMap())
    r.worker.await(0) {
      r.pipeline.discard()
      r.pipeline.outbox.clear()
    }
    r.pipeline.consent = Consent.GRANTED
    assertFalse(r.sent().any { it.name == "x" || it.name == "y" })
    r.kill()
  }

  @Test
  fun anOutageAndARestartLoseNothing() {
    val a = Rig(tmp.root).launch()
    a.collector.status = 503
    repeat(200) { a.pipeline.event("e", mapOf("i" to it.toLong())) }
    assertEquals(0, a.sent().size)
    a.kill()
    val b = Rig(tmp.root, clock = FakeClock(a.clock.wall + 1000)).launch()
    val got = b.sent().filter { it.name == "e" }.map { it.attributes["i"] as Long }
    assertEquals((0L until 200L).toList(), got)
    b.kill()
  }

  @Test
  fun aDiskThatRefusesStillSendsAndHurtsNobody() {
    // A file where the folder should be: every write fails, root or not.
    File(tmp.root, "outbox").writeText("x")
    File(tmp.root, "state").writeText("x")
    val r = Rig(tmp.root).launch()
    r.pipeline.event("x", emptyMap())
    r.sent()
    Thread.sleep(200)
    assertTrue(r.collector.records().any { it.name == "x" })
    assertEquals(0, r.guard.errorCount)
    assertEquals(2L, r.drops.totals()["log/persistence_failed"])
    r.kill()
  }

  @Test
  fun requestsStayUnderTheirSize() {
    val r = Rig(tmp.root, maxRequestBytes = 4096).launch()
    repeat(50) { r.pipeline.event("e", mapOf("t" to "x".repeat(500))) }
    r.pipeline.event("big", (1..5).associate { "k$it" to "y".repeat(3000) })
    assertEquals(50, r.sent().count { it.name == "e" })
    assertEquals(1L, r.drops.totals()["log/too_large"])
    assertTrue(r.collector.requests.size > 5)
    r.kill()
  }

  @Test
  fun spansCarryTheTraceAndErrorsFindTheirs() {
    val r = Rig(tmp.root).launch()
    val t = Tracer(r.pipeline, r.clock) { it }
    val parent = t.start("parent")
    val before = t.activate(parent.ids)
    val child = t.request("GET", "https://api.test:8443/a?b")
    t.restore(before)
    child.status(2, "HTTP 500")
    child.end()
    child.end()
    child.set("late", 1)
    parent.end()
    assertNull(t.active())
    val spans = r.sent().filter { it.traceId == parent.ids.traceId }.associateBy { it.name }
    assertEquals(setOf("parent", "HTTP GET"), spans.keys)
    val http = spans["HTTP GET"]!!
    assertEquals(2L, http.status)
    assertEquals("api.test", http.attributes["server.address"])
    assertEquals(8443L, http.attributes["server.port"])
    assertNull(http.attributes["late"])
    assertTrue(Regex("00-[0-9a-f]{32}-[0-9a-f]{16}-01").matches(child.ids.traceparent()))

    val m = ErrorMemory(r.clock)
    val e = RuntimeException()
    assertNull(m.link(e, null))
    m.failedRequest(child.ids)
    assertEquals("failed_request", m.link(e, null)!!.second)
    assertEquals("active_span", m.link(e, parent.ids)!!.second)
    m.span(e, parent.ids)
    assertEquals("span", m.link(e, child.ids)!!.second)
    r.clock.mono += 3_000
    assertNull(m.link(RuntimeException(), null))
    assertTrue(m.report(e))
    assertFalse(m.report(e))
    r.kill()
  }

  @Test
  fun lastEventsAndTheScreenSurviveARestart() {
    val r = Rig(tmp.root).launch()
    r.pipeline.event("ui.tap", emptyMap(), body = "Tap buy")
    r.worker.run()
    val c = ScreenContext.parse(File(tmp.root, "state/context.json").readText())!!
    assertEquals("Home", c.screen)
    assertTrue(c.events!!.contains("Tap buy"))
    r.kill()
  }

  /** A timer ends the session on the worker while the app's hook takes its time: the main thread must not wait for either. */
  @Test
  fun theAppsHookNeverRunsUnderTheSessionLock() {
    val guard = Guard()
    val worker = ThreadWorker(guard)
    val clock = object : Clock {
      override fun now() = System.currentTimeMillis()

      override fun mono() = System.nanoTime() / 1_000_000
    }
    val inHook = CountDownLatch(1)
    val release = CountDownLatch(1)
    val store = Store(File(tmp.root, "s"))
    val drops = DropCounter()
    lateinit var p: Pipeline
    val sessions = SessionManager(
      store, worker, clock, SessionManager.Limits(400, 60_000, 60_000), 1.0, { "1" },
      { e -> p.event(e.name, e.attributes, timeMs = e.timeMs, about = e.session) }, {},
    )
    val hook = { r: HookRecord ->
      if (r.name == "session.end") {
        inHook.countDown()
        release.await(5, TimeUnit.SECONDS)
      }
      r
    }
    p = Pipeline({ sessions }, worker, clock, drops, guard, store, UrlSanitizer(), hook, 10, 1 shl 20, Logger.NONE) { "" }
    p.encoder = OtlpEncoder(emptyMap(), "a", "0", "s")
    p.outbox = Outbox(File(tmp.root, "o"), "http://c/t", "http://c/l", "", FakeCollector(), drops, 1 shl 20, Logger.NONE)
    sessions.start(true)
    worker.post { for (e in sessions.resolve(null)) p.event(e.name, e.attributes, timeMs = e.timeMs, about = e.session, now = true) }
    assertTrue(inHook.await(5, TimeUnit.SECONDS))
    val main = Thread { sessions.user() }.also { it.start() }
    main.join(1_000)
    val waited = main.isAlive
    release.countDown()
    main.join()
    p.outbox.close()
    worker.close()
    assertFalse("the app's thread waited for the hook", waited)
  }

  @Test
  fun aSpansErrorIsSanitisedAndTheHookSeesIt() {
    val seen = ArrayList<String>()
    val r = Rig(tmp.root, beforeSend = { r -> r.also { if (it.type == "span") seen.add(it.body) } }).launch()
    val t = Tracer(r.pipeline, r.clock) { it }
    t.start("x").apply {
      status(2, "failed https://a.test/p?token=canary1")
      end()
    }
    r.sent()
    assertEquals(listOf("failed https://a.test/p?token=REDACTED"), seen)
    val raw = r.collector.requests.joinToString { GZIPInputStream(it.body.inputStream()).readBytes().toString(Charsets.ISO_8859_1) }
    assertTrue(raw.contains("token=REDACTED"))
    assertFalse(raw.contains("canary1"))
    r.kill()
  }

  /** The URLs an app or an OpenTelemetry instrumentation records are cleaned like the SDK's own, and the app's hook sees each once. */
  @Test
  fun everyUrlIsSanitisedWhoeverRecordedIt() {
    val r = Rig(tmp.root).launch()
    val t = Tracer(r.pipeline, r.clock) { it }
    t.start("own", mapOf("url.full" to "https://a.test/p?token=canary1")).end()
    t.start("late").apply {
      set("http.url", "https://u:canary2@a.test/p")
      end()
    }
    t.request("GET", "https://a.test/p?token=canary3").end()
    r.pipeline.event("e", mapOf("url.full" to "https://a.test/p?token=canary4"))
    r.sent()
    val raw = r.collector.requests.joinToString { GZIPInputStream(it.body.inputStream()).readBytes().toString(Charsets.ISO_8859_1) }
    assertTrue(raw.contains("token=REDACTED"))
    assertTrue(raw.contains("REDACTED:REDACTED@a.test"))
    assertFalse(raw.contains("canary"))
    r.kill()
  }

  /** A denial that waits for the queue when a shutdown closes it: it still deletes, and its thread goes on. */
  @Test
  fun aDenialSurvivesTheQueueBeingClosed() {
    val dir = File(tmp.root, "o").apply { mkdirs() }
    val box = Outbox(dir, "http://c/t", "http://c/l", "", FakeCollector().apply { status = 503 }, DropCounter(), 1 shl 20, Logger.NONE)
    box.put("log", ByteArray(10), 1, false)
    val busy = CountDownLatch(1)
    val hold = CountDownLatch(1)
    box.drain {
      busy.countDown()
      runCatching { hold.await() }
    }
    assertTrue(busy.await(5, TimeUnit.SECONDS))
    val t = Thread { box.clear() }.apply { isDaemon = true; start() }
    while (t.state != Thread.State.WAITING) Thread.sleep(1)
    box.close()
    t.join(5_000)
    assertFalse("waits for ever", t.isAlive)
    assertEquals(0, dir.listFiles()!!.size)
  }
}
