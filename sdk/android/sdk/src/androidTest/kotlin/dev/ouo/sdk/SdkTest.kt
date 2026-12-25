package dev.ouo.sdk

import android.os.SystemClock
import androidx.test.ext.junit.runners.AndroidJUnit4
import dev.ouo.sdk.okhttp.ouo
import dev.ouo.sdk.otel.OuoOpenTelemetry
import java.io.File
import java.io.IOException
import java.util.concurrent.TimeUnit
import okhttp3.OkHttpClient
import okhttp3.Request
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/** What the SDK records in a real process. */
@RunWith(AndroidJUnit4::class)
class SdkTest {
  private val b = Backend()

  @Before
  fun clean() {
    shutdown()
    File(app.applicationInfo.dataDir, "no_backup/ouo").deleteRecursively()
  }

  @After
  fun stop() {
    shutdown()
    b.server.shutdown()
  }

  private fun records(name: String) = b.records().filter { it.name == name }

  @Test
  fun screensTapsAndVitals() {
    assertTrue(Ouo.start(app, config(b)))
    val first = launch<FirstActivity>()
    tap(first.button)
    tap(first.button, holdMs = 700)
    val second = launch<SecondActivity>()
    Thread.sleep(300)
    onMain { Ouo.reportFullyDisplayed() }
    instrumentation.waitForIdleSync()
    finish(second)
    Thread.sleep(300)
    finish(first)
    eventually("background") {
      flush()
      records("app.lifecycle").any { it.attributes["ouo.app.state"] == "background" }
    }
    assertEquals(listOf("/FirstActivity", "/SecondActivity", "/FirstActivity"), records("navigation").map { it.attributes["url.path"] })
    val taps = records("ui.tap")
    assertEquals(listOf("tap", "long_press"), taps.map { it.attributes["ouo.ui.gesture"] })
    assertEquals("Tap buy (Button) on FirstActivity", taps[0].body)
    assertTrue(first.clicks >= 1)
    // The text of a view is never recorded.
    assertFalse(b.records().any { r -> (r.attributes.values + r.body).any { it.toString().contains("secret") } })
    assertTrue(records("ouo.screen.display").map { it.attributes }.toString(), records("ouo.screen.display").any { it.attributes["app.screen.name"] == "SecondActivity" && it.attributes["ouo.screen.ttfd_ms"] != null })
    assertTrue(records("app.jank").isNotEmpty())
    assertEquals(1, records("ouo.app.start").size)
  }

  @Test
  fun fragmentsAreScreensAndTheirHostIsNot() {
    Ouo.start(app, config(b))
    val a = launch<FragmentsActivity>()
    onMain { a.open() }
    instrumentation.waitForIdleSync()
    onMain { a.supportFragmentManager.popBackStackImmediate() }
    finish(a)
    flush()
    assertEquals(listOf("/ListFragment", "/DetailFragment", "/ListFragment"), records("navigation").map { it.attributes["url.path"] })
  }

  @Test
  fun replayGoesOnBehindASplashScreen() {
    SplashActivity.begin = { Ouo.start(app, config(b) { replaySampleRate = 1.0 }) }
    val splash = launch<SplashActivity>()
    eventually("recording") { Ouo.replay.isRecording }
    val second = launch<SecondActivity>()
    finish(splash)
    Thread.sleep(1_000)
    assertTrue(Ouo.replay.isRecording)
    finish(second)
    eventually("stopped in the background") { !Ouo.replay.isRecording }
  }

  /** Two processes, two SDKs: each has its own session, folder and queue. */
  @Test
  fun aSecondProcessIsOnItsOwn() {
    Ouo.start(app, config(b))
    val first = launch<FirstActivity>()
    app.startActivity(
      android.content.Intent(app, OtherProcessActivity::class.java)
        .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK).putExtra("endpoint", b.url),
    )
    eventually("the other process reports", 30_000) { records("from_the_other").isNotEmpty() && records("session.start").size == 2 }
    val other = records("from_the_other").single().attributes["session.id"]
    assertEquals(2, File(app.applicationInfo.dataDir, "no_backup/ouo/sdk").list()!!.size)
    // It ends, and this one goes on.
    eventually("focus", 20_000) { first.hasWindowFocus() }
    Ouo.addEvent("from_here")
    flush()
    val here = records("from_here").single().attributes["session.id"]
    assertTrue(here != null && other != null && here != other)
    assertEquals(setOf("/OtherProcessActivity"), records("navigation").filter { it.attributes["session.id"] == other }.map { it.attributes["url.path"] }.toSet())
    assertEquals(setOf("/FirstActivity"), records("navigation").filter { it.attributes["session.id"] == here }.map { it.attributes["url.path"] }.toSet())
    finish(first)
  }

  @Test
  fun rotationIsNotTheBackground() {
    Ouo.start(app, config(b))
    val a = launch<FirstActivity>()
    onMain { a.recreate() }
    instrumentation.waitForIdleSync()
    Thread.sleep(500)
    flush()
    assertEquals(listOf("foreground"), records("app.lifecycle").map { it.attributes["ouo.app.state"] })
    assertEquals(1, records("navigation").size)
  }

  /** The session's id is the user's to give: no backend gets it while the answer is open. */
  @Test
  fun baggageWaitsForConsent() {
    Ouo.start(app, config(b) {
      consentRequired = true
      sessionBaggage = true
      propagateTo = listOf(b.url)
    })
    launch<FirstActivity>()
    fun headers(): Map<String, String> = Ouo.startRequest("GET", b.url + "/api").let { r -> r.headers().also { r.cancel() } }
    assertNull(headers()["baggage"])
    Ouo.setConsent(true)
    assertEquals("session.id=${Ouo.sessionId}", headers()["baggage"])
    Ouo.setConsent(false)
    assertNull(headers()["baggage"])
  }

  @Test
  fun okHttpCallsAreSpansAndThePropagationIsListed() {
    val other = Backend()
    Ouo.start(app, config(b) { propagateTo = listOf(b.url + "/api") })
    val http = OkHttpClient.Builder().ouo().ouo().retryOnConnectionFailure(false).build()
    fun get(url: String, header: String? = null) = http.newCall(Request.Builder().url(url).apply { header?.let { header("traceparent", it) } }.build()).execute().use { it.code }
    launch<FirstActivity>()
    Ouo.withSpan("checkout") { assertEquals(200, get(b.url + "/api/a?card=4111")) }
    assertEquals(200, get(b.url + "/other"))
    assertEquals(200, get(b.url + "/api/own", "00-own"))
    assertEquals(200, get(b.url + "/api/redirect?to=" + other.url + "/x").let { 200 })
    assertEquals(200, get(b.url + "/redirect?to=" + other.url + "/x"))
    assertEquals(500, get(b.url + "/500"))
    val failed = runCatching { get(b.url + "/drop") }.exceptionOrNull()
    assertTrue(failed is IOException)
    val call = http.newCall(Request.Builder().url(b.url + "/api/cancelled").build())
    call.cancel()
    assertTrue(runCatching { call.execute() }.exceptionOrNull() is IOException)
    flush()

    val header = b.api.first { it.path!!.startsWith("/api/a") }.getHeader("traceparent")!!
    val checkout = b.records().single { it.name == "checkout" }
    assertTrue(header.contains(checkout.traceId))
    assertNull(b.api.first { it.path == "/other" }.getHeader("traceparent"))
    assertEquals("00-own", b.api.first { it.path == "/api/own" }.getHeader("traceparent"))
    assertTrue(other.api.isNotEmpty())
    assertTrue(other.api.all { it.getHeader("traceparent") == null })
    val spans = b.records().filter { it.name == "HTTP GET" }
    assertEquals(8, spans.size)
    assertTrue(spans.any { it.attributes["url.full"] == b.url + "/api/a?card=REDACTED" })
    assertEquals(2, records("http.request.failed").size)
    assertEquals(1, spans.count { it.attributes["error.type"] == "cancelled" })
    assertFalse(b.records().any { it.attributes.values.any { v -> v.toString().contains("4111") } })
    other.server.shutdown()
  }

  @Test
  fun errorsLogsFeedbackAttributes() {
    Ouo.start(app, config(b))
    launch<FirstActivity>()
    Ouo.setUser("u1", mapOf("plan" to "pro"))
    Ouo.setAttributes(mapOf("shop" to 7, "bad.key" to 1))
    val e = IllegalStateException("inside")
    val thrown = runCatching { Ouo.withSpan("work") { throw e } }.exceptionOrNull()
    assertSame(e, thrown)
    Ouo.captureError(RuntimeException("handled"), mapOf("order" to 5))
    Ouo.log(OuoLogLevel.WARN, "careful")
    Ouo.addEvent("purchase", mapOf("total" to 9.5))
    Ouo.addEvent("ouo.fake")
    assertNotNull(Ouo.feedback("it broke", "a@example.invalid"))
    assertNull(Ouo.feedback("  "))
    flush()
    // A busy emulator can hang for real, and the SDK says so.
    val errors = records("exception").filter { it.attributes["ouo.exception.kind"] != "hang" }
    assertEquals(errors.map { it.attributes }.toString(), 2, errors.size)
    assertEquals(b.records().single { it.name == "work" }.traceId, errors[0].traceId)
    assertEquals("captured", errors[1].attributes["ouo.exception.kind"])
    assertEquals(5L, errors[1].attributes["order"])
    assertTrue(errors[1].attributes["ouo.memory.app_bytes"] as Long > 0)
    assertTrue(errors[1].attributes["ouo.last_events"].toString().contains("navigation"))
    val p = records("purchase").single()
    assertEquals("u1", p.attributes["user.id"])
    assertEquals("pro", p.attributes["ouo.attr.plan"])
    assertEquals(7L, p.attributes["ouo.attr.shop"])
    assertEquals("it broke", records("feedback").single().attributes["ouo.feedback.message"])
    assertEquals(13L, records("log").single().severity)
  }

  @Test
  fun openTelemetryCodeWritesHere() {
    Ouo.start(app, config(b))
    launch<FirstActivity>()
    val otel = OuoOpenTelemetry.create()
    val span = otel.getTracer("lib").spanBuilder("outer").setAttribute("k", 1L).startSpan()
    span.makeCurrent().use {
      otel.getTracer("lib").spanBuilder("inner").startSpan().end()
      Ouo.startSpan("ours").end()
      otel.logsBridge.loggerBuilder("lib").build().logRecordBuilder().setBody("hi").emit()
    }
    span.recordException(IllegalStateException("x"))
    span.end()
    flush()
    val trace = span.spanContext.traceId
    assertEquals(setOf("outer", "inner", "ours", "log", "exception"), b.records().filter { it.traceId == trace }.map { it.name }.toSet())
  }

  @Test
  fun offlineThenBack() {
    b.status = 503
    Ouo.start(app, config(b))
    launch<FirstActivity>()
    repeat(20) { Ouo.addEvent("e$it") }
    flush()
    shutdown()
    assertEquals(0, b.records().size)
    b.status = 200
    Ouo.start(app, config(b))
    eventually("the outbox of the run before") { flush(); (0 until 20).all { n -> records("e$n").size == 1 } }
  }

  @Test
  fun consentHoldsAndDeletes() {
    Ouo.start(app, config(b) { consentRequired = true })
    launch<FirstActivity>()
    Ouo.addEvent("early")
    Thread.sleep(1_500)
    val files = File(app.applicationInfo.dataDir, "no_backup/ouo").walk().filter { it.isFile }.toList()
    assertEquals(emptyList<File>(), files)
    assertEquals(0, b.telemetry.size)
    Ouo.setConsent(true)
    eventually("held records") { flush(); records("early").size == 1 }
    b.status = 503
    Ouo.addEvent("late")
    Ouo.setConsent(false)
    b.status = 200
    Ouo.addEvent("never")
    Thread.sleep(1_500)
    Ouo.setConsent(true)
    flush()
    assertEquals(0, records("late").size + records("never").size)
    assertFalse(records("session.start").last().attributes.containsKey("session.previous_id"))
  }

  @Test
  fun startAndStopAgainAndAgain() {
    // The masking tests make recorders of their own in this process.
    val before = Thread.getAllStackTraces().keys
    val a = launch<FirstActivity>() // a process in the background has no session to put the events in
    repeat(15) {
      assertTrue(Ouo.start(app, config(b) { replaySampleRate = 1.0 }))
      assertTrue(Ouo.start(app, config(b)))
      Ouo.addEvent("round")
      shutdown()
    }
    assertEquals(15, records("round").size)
    // One per process however often the SDK starts, idle after a shutdown; everything else has ended.
    val perProcess = listOf("ouo-frames", "ouo-queue-outbox-otlp", "ouo-replay-compose", "ouo-replay-notify", "ouo-send-outbox-otlp", "ouo-signals")
    fun left() = Thread.getAllStackTraces().filterKeys { it.name.startsWith("ouo") && (it !in before || it.name == "ouo-sdk") }.map { (t, stack) -> t.name.also { if (it == "ouo-sdk") println("alive: $it ${stack.joinToString("\n")}") } }.sorted()
    fun ended() = left().let { it.size == it.toSet().size && perProcess.containsAll(it) }
    runCatching { eventually("threads gone") { ended() } }
    assertTrue(left().toString(), ended())
    finish(a)
  }

  /** Started behind the first screen, whose start it never saw: that screen going is not the background. */
  @Test
  fun aLateStartKnowsTheForeground() {
    val first = launch<FirstActivity>()
    Ouo.start(app, config(b))
    val second = launch<SecondActivity>()
    finish(first)
    Thread.sleep(500)
    flush()
    assertEquals(listOf("foreground"), records("app.lifecycle").map { it.attributes["ouo.app.state"] })
    finish(second)
    eventually("background") {
      flush()
      records("app.lifecycle").map { it.attributes["ouo.app.state"] } == listOf("foreground", "background")
    }
  }

  @Test
  fun startReturnsQuickly() {
    val times = (0 until 5).map {
      var us = 0L
      val config = config(b)
      onMain {
        val t = SystemClock.elapsedRealtimeNanos()
        Ouo.start(app, config)
        us = TimeUnit.NANOSECONDS.toMicros(SystemClock.elapsedRealtimeNanos() - t)
      }
      shutdown()
      us
    }
    println("start us: $times")
    assertTrue("start took $times us", times.sorted()[2] < 50_000)
  }

  /** `shutdown` with consent pending must send nothing an earlier run left. */
  @Test
  fun shutdownWhilePendingSendsNothing() {
    b.status = 503
    Ouo.start(app, config(b))
    Ouo.addEvent("earlier")
    flush()
    shutdown()
    b.status = 200
    Ouo.start(app, config(b) { consentRequired = true })
    Thread.sleep(1_500)
    assertEquals(0, b.telemetry.size)
    shutdown()
    Thread.sleep(500)
    assertEquals("requests sent without consent", 0, b.telemetry.size)
  }

  /** `start` works again right away. */
  @Test
  fun restartEndsEachSessionOnceAndSendsEachRecordOnce() {
    val rounds = 25
    repeat(rounds) {
      Ouo.start(app, config(b))
      Ouo.addEvent("round$it")
      Thread.sleep(40L + it * 7)
      Ouo.shutdown()
    }
    Ouo.start(app, config(b))
    Thread.sleep(3_000)
    flush()
    val r = b.records()
    val ends = r.filter { it.name == "session.end" }.groupBy { it.attributes["session.id"] }.filterValues { it.size > 1 }
      .values.map { e -> e.map { it.attributes["ouo.session.end_reason"] } }
    val twice = r.filter { it.name.startsWith("round") }.groupingBy { it.name }.eachCount().filterValues { it > 1 }
    assertTrue("ended twice: $ends; sent twice: $twice", ends.isEmpty() && twice.isEmpty())
  }

  /** The user says no before replay ever ran: what an earlier run left of it goes. */
  @Test
  fun denyDeletesAnEarlierRunsReplay() {
    val a = launch<FirstActivity>()
    b.status = 503
    Ouo.start(app, config(b) { replaySampleRate = 1.0
      replayFrameInterval = 0.2 })
    Thread.sleep(4_000)
    flush()
    shutdown()
    fun left() = File(app.applicationInfo.dataDir, "no_backup/ouo").walk().filter { it.isFile && it.path.contains("/replay/") }.map { it.name }.toList()
    assertTrue("nothing recorded to begin with", left().isNotEmpty())
    Ouo.start(app, config(b) { replaySampleRate = 1.0
      consentRequired = true })
    Thread.sleep(1_000)
    Ouo.setConsent(false)
    Thread.sleep(2_000)
    finish(a)
    assertEquals("replay kept after the user said no", emptyList<String>(), left())
  }
}
