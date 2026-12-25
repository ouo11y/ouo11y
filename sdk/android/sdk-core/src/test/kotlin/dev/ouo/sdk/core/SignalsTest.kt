package dev.ouo.sdk.core

import dev.ouo.signals.core.Exit
import dev.ouo.signals.core.Report
import dev.ouo.signals.core.RunState
import dev.ouo.signals.core.Termination
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SignalsTest {
  @Test
  fun aCrashReportBecomesAnException() {
    val cause = IllegalStateException("inner")
    val t = RuntimeException("outer", cause)
    val r = CrashReport.parse(Report("jvm", 5_000, "a".repeat(32), 1_000, "java.lang.RuntimeException", "outer", true, Report.frames(t.stackTrace), causes = Report.causes(t)).toJson())!!
    val a = r.attributes()
    assertEquals("java.lang.RuntimeException", a["exception.type"])
    assertEquals("outer", a["exception.message"])
    assertEquals(true, a["ouo.exception.fatal"])
    assertEquals(false, a["ouo.exception.handled"])
    assertEquals("native", a["ouo.exception.kind"])
    val stack = a["exception.stacktrace"] as String
    assertTrue(stack, stack.startsWith("java.lang.RuntimeException: outer\nThread (main thread) crashed:\n    at dev.ouo.sdk.core.SignalsTest.aCrashReportBecomesAnException(SignalsTest.kt:"))
    assertTrue(stack, stack.contains("\nCaused by: java.lang.IllegalStateException: inner"))
    assertEquals(CrashMarker("a".repeat(32), 5_000, 1_000), r.marker)
    for (bad in listOf(null, "", "{}", "[]", "{\"mechanism\":\"x\",\"timestamp_ms\":1}")) assertNull(CrashReport.parse(bad))
  }

  @Test
  fun aTerminationHasACause() {
    val previous = RunState.parse(RunState(42, "b".repeat(32), 1_000).toJson())!!
    val json = Termination.decide(previous, Exit(42, 3, 100, 0, 9_000), crashReported = false)?.toJson()
    val a = CrashReport.parse(json)!!.attributes()
    assertEquals("termination", a["ouo.exception.kind"])
    assertEquals("memory", a["ouo.termination.cause"])
    assertFalse(a.containsKey("exception.stacktrace"))
  }

  @Test
  fun gestures() {
    assertEquals("tap", Gestures.of(100, 3.0, 4.0))
    assertEquals("long_press", Gestures.of(600, 0.0, 0.0))
    assertEquals("swipe", Gestures.of(600, 10.0, 0.0))
    assertEquals("Tap buy (button) on Cart", Gestures.body("tap", "buy", "button", "Cart"))
  }

  @Test
  fun frustration() {
    val clock = FakeClock()
    val worker = FakeWorker(clock)
    val out = ArrayList<Attrs>()
    val f = Frustration(clock, worker) { a, _ -> out.add(a) }
    repeat(5) {
      f.tap("x", mapOf("ouo.ui.target" to "buy"), clock.wall)
      worker.advance(100)
    }
    worker.advance(2_000)
    assertEquals(5L, out.single()["ouo.user_action.frustration.click_count"])
    out.clear()
    repeat(5) { f.tap("k$it", emptyMap(), clock.wall) }
    worker.advance(500)
    f.error()
    f.error()
    assertEquals("error", out.single()["ouo.user_action.frustration.type"])
    out.clear()
    f.tap("x", emptyMap(), clock.wall)
    worker.advance(2_100)
    f.error()
    assertEquals(0, out.size)
  }

  @Test
  fun vitals() {
    val clock = FakeClock()
    val worker = FakeWorker(clock)
    val out = ArrayList<Triple<String, Attrs, Long>>()
    var pending = ArrayList<(Long) -> Unit>()
    var frames = mapOf("total" to 0.0, "slow" to 0.0, "frozen" to 0.0, "delayMs" to 0.0, "expectedFrameMs" to 16.0)
    fun frame() {
      val p = pending
      pending = ArrayList()
      p.forEach { it(clock.now()) }
    }
    val v = Vitals({ n, a, t -> out.add(Triple(n, a, t)) }, clock, worker, { frames }, { pending.add(it) })
    v.launched("cold", clock.wall - 400)
    v.navigated("Home")
    worker.advance(100)
    frame()
    assertEquals("ouo.app.start", out.single().first)
    assertEquals(500.0, out.single().second["ouo.app.start.duration_ms"])
    assertEquals("Home", out.single().second["app.screen.name"])
    worker.advance(200)
    v.fullyDisplayed()
    frame()
    val home = out.last()
    assertEquals("ouo.screen.display", home.first)
    assertEquals(500.0, home.second["ouo.screen.ttid_ms"])
    assertEquals(700.0, home.second["ouo.screen.ttfd_ms"])
    frames = frames + mapOf("total" to 100.0, "slow" to 3.0, "frozen" to 1.0, "delayMs" to 900.0)
    v.navigated("Cart", clock.wall - 50)
    val jank = out.last()
    assertEquals("app.jank", jank.first)
    assertEquals(4L, jank.second["app.jank.frame_count"])
    assertEquals("Home", jank.second["app.screen.name"])
    frame()
    out.clear()
    worker.advance(31_000)
    assertEquals(50.0, out.single().second["ouo.screen.ttid_ms"])
    assertNull(out.single().second["ouo.screen.ttfd_ms"])
    v.navigated("Cart")
    v.background()
    v.foreground()
    v.navigated("Home")
    // Left before it was drawn: no time to report.
    v.navigated("Cart")
    frame()
    assertFalse(out.any { it.second["app.screen.name"] == "Home" && it.first == "ouo.screen.display" })
    // Reported as full, and left before the next frame.
    worker.advance(70)
    v.fullyDisplayed()
    v.navigated("Done")
    val cart = out.last { it.first == "ouo.screen.display" }.second
    assertEquals("Cart", cart["app.screen.name"])
    assertEquals(70.0, cart["ouo.screen.ttfd_ms"])
  }

  private class FakeRecorder : Recorder {
    val calls = ArrayList<String>()
    override var recording = false

    override fun start(sessionId: String, buffer: Boolean) {
      calls.add(if (buffer) "buffer" else "start")
      recording = true
    }

    override fun rotate(sessionId: String) = calls.add("rotate").let {}

    override fun stop(sessionEnd: Boolean) {
      calls.add("stop")
      recording = false
    }

    override fun pause() = calls.add("pause").let {}

    override fun resume() = calls.add("resume").let {}

    override fun capture(trigger: String) = calls.add("capture:$trigger").let {}

    override fun frameForFeedback() = calls.add("feedback").let {}

    override fun screen(viewId: String, frame: Boolean) = calls.add("screen:$frame").let {}

    override fun discard() {
      calls.add("discard")
      recording = false
    }

    fun take() = calls.toList().also { calls.clear() }
  }

  @Test
  fun replayFollowsTheSessionTheScreenAndTheConsent() {
    val clock = FakeClock()
    val worker = FakeWorker(clock)
    val rec = FakeRecorder()
    val hidden = ArrayList<String>()
    val p = ReplayPlan(rec, worker, 1.0, 0.0, setOf("Pay*")) { hidden.add(it) }
    p.session(Session("a", 1, "1", true))
    assertEquals(emptyList<String>(), rec.take())
    p.allow(true)
    p.screen("Home")
    assertEquals(listOf("start", "screen:true"), rec.take())
    p.screen("PayCard")
    assertEquals(listOf("pause", "screen:false"), rec.take())
    assertEquals(listOf("screen"), hidden)
    p.screen("Home")
    // Not before the transition is over.
    assertFalse(rec.take().contains("resume"))
    worker.advance(600)
    assertEquals(listOf("resume"), rec.take())
    p.hideScreen(true)
    p.pause(true)
    p.hideScreen(false)
    worker.advance(600)
    assertEquals(listOf("pause"), rec.take())
    p.pause(false)
    assertEquals(listOf("resume"), rec.take())
    p.session(Session("b", 1, "1", true))
    assertEquals(listOf("rotate"), rec.take())
    p.session(null)
    assertEquals(listOf("stop"), rec.take())
    p.session(Session("c", 1, "1", false))
    assertEquals(emptyList<String>(), rec.take())
    p.session(Session("d", 1, "1", true))
    p.allow(false)
    assertEquals(listOf("start", "discard"), rec.take())
    // The user says no before replay ever ran: what an earlier run left goes too.
    ReplayPlan(rec, worker, 1.0, 0.0, emptySet()) {}.allow(false)
    assertEquals(listOf("discard"), rec.take())
    p.session(Session("e", 1, "1", true))
    assertEquals(emptyList<String>(), rec.take())
  }

  @Test
  fun aHiddenScreenIsNotRecordedFromTheStart() {
    val clock = FakeClock()
    val worker = FakeWorker(clock)
    val rec = FakeRecorder()
    val p = ReplayPlan(rec, worker, 1.0, 0.0, setOf("Pay")) {}
    p.screen("Pay")
    p.session(Session("a", 1, "1", true))
    p.allow(true)
    assertEquals(emptyList<String>(), rec.take())
    p.screen("Home")
    worker.advance(600)
    assertEquals(listOf("start"), rec.take())
  }

  @Test
  fun aBufferIsSentOnce() {
    val rec = FakeRecorder()
    val p = ReplayPlan(rec, FakeWorker(FakeClock()), 0.0, 1.0, emptySet()) {}
    p.allow(true)
    p.session(Session("a", 1, "1", true))
    p.capture("error")
    p.capture("error")
    assertEquals(listOf("buffer", "capture:error"), rec.take())
  }
}
