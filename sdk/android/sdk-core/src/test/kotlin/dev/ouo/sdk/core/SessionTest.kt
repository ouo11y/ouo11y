package dev.ouo.sdk.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class SessionTest {
  @get:Rule val tmp = TemporaryFolder()

  private val MINUTE = 60_000L

  private fun List<Received>.ends() = filter { it.name == "session.end" }.map { it.attributes["ouo.session.end_reason"] }

  @Test
  fun aSessionHasItsIdAtOnceAndIsPersistedBeforeItsFirstRecord() {
    val r = Rig(tmp.root)
    r.sessions.start(true)
    val id = r.sessions.last()!!.id
    assertTrue(Regex("[0-9a-f]{32}").matches(id))
    r.launch()
    assertTrue(java.io.File(tmp.root, "state/session.json").readText().contains(id))
    val start = r.sent().single()
    assertEquals("session.start", start.name)
    assertEquals(id, start.attributes["session.id"])
    r.kill()
  }

  @Test
  fun aBackgroundLaunchStartsNone() {
    val r = Rig(tmp.root).launch(foreground = false)
    r.pipeline.event("x", emptyMap())
    assertEquals(emptyList<Received>(), r.sent())
    r.sessions.foreground()
    assertEquals(listOf("session.start"), r.sent().map { it.name })
    r.kill()
  }

  /** The main thread was held up while the SDK started. */
  @Test
  fun aSessionStartedAfterTheWorkerResolvedIsOnRecord() {
    val r = Rig(tmp.root).launch(foreground = false)
    r.sessions.start(true)
    assertEquals(listOf("session.start"), r.sent().map { it.name })
    r.kill()
  }

  @Test
  fun inactivityBackgroundAndDurationEndIt() {
    val r = Rig(tmp.root).launch()
    val first = r.sessions.last()!!
    r.worker.advance(31 * MINUTE)
    assertNull(r.sessions.active())
    // Telemetry never starts one, activity does, linked.
    r.pipeline.event("x", emptyMap())
    r.sessions.touch()
    val second = r.sessions.active()!!
    assertEquals(first.id, second.previousId)
    r.sessions.background()
    r.worker.advance(14 * MINUTE)
    assertEquals(second.id, r.sessions.active()?.id)
    r.worker.advance(2 * MINUTE)
    assertNull(r.sessions.active())
    r.sessions.foreground()
    repeat(50) {
      r.worker.advance(5 * MINUTE)
      r.sessions.touch()
    }
    val ends = r.sent().ends()
    assertEquals(listOf("inactivity", "background", "max_duration"), ends)
    val end = r.sent().first { it.name == "session.end" }
    assertEquals(30 * MINUTE, end.attributes["ouo.session.duration_ms"])
    assertEquals(first.startedAt + 30 * MINUTE, end.timeMs)
    r.kill()
  }

  @Test
  fun movingTheClockChangesNothing() {
    val r = Rig(tmp.root).launch()
    val id = r.sessions.last()!!.id
    r.clock.wall += 100L * 24 * 3_600_000
    assertEquals(id, r.sessions.active()?.id)
    r.clock.wall -= 400L * 24 * 3_600_000
    assertEquals(id, r.sessions.active()?.id)
    r.worker.advance(29 * MINUTE)
    assertEquals(id, r.sessions.active()?.id)
    r.kill()
  }

  @Test
  fun aColdStartEndsThePreviousRun() {
    val a = Rig(tmp.root).launch()
    val id = a.sessions.last()!!.id
    a.sessions.setUser(User("u1", mapOf("plan" to "pro")))
    a.worker.run()
    a.kill()
    val b = Rig(tmp.root, clock = FakeClock(a.clock.wall + 1_000)).launch()
    val sent = b.sent()
    assertEquals(listOf("session.end", "session.start"), sent.map { it.name })
    assertEquals("terminated", sent[0].attributes["ouo.session.end_reason"])
    assertEquals(id, sent[1].attributes["session.previous_id"])
    // The user is kept across launches, with their attributes.
    assertEquals("u1", sent[1].attributes["user.id"])
    assertEquals("pro", sent[1].attributes["ouo.attr.plan"])
    b.kill()
  }

  @Test
  fun aCrashEndsItsSession() {
    val a = Rig(tmp.root).launch()
    val s = a.sessions.last()!!
    a.kill()
    val b = Rig(tmp.root, clock = FakeClock(a.clock.wall + 5_000)).launch(crash = CrashMarker(s.id, s.startedAt + 700, s.startedAt))
    assertEquals("crash", b.sent().first().attributes["ouo.session.end_reason"])
    assertEquals(700L, b.sent().first().attributes["ouo.session.duration_ms"])
    b.kill()
  }

  @Test
  fun aCrashBeforeTheSessionReachedTheDiskIsRebuilt() {
    val b = Rig(tmp.root)
    val lost = newId()
    b.launch(crash = CrashMarker(lost, b.clock.wall - 100, b.clock.wall - 400))
    val sent = b.sent()
    assertEquals(listOf("session.start", "session.end", "session.start"), sent.map { it.name })
    assertEquals(lost, sent[0].attributes["session.id"])
    assertEquals(300L, sent[1].attributes["ouo.session.duration_ms"])
    assertEquals(lost, sent[2].attributes["session.previous_id"])
    b.kill()
  }

  @Test
  fun corruptFilesAreAFirstLaunch() {
    java.io.File(tmp.root, "state").mkdirs()
    for (garbage in listOf("", "{", "[]", "{\"id\":\"../../x\"}", "{\"id\":5}", "\u0000".repeat(100))) {
      java.io.File(tmp.root, "state/session.json").writeText(garbage)
      java.io.File(tmp.root, "state/user.json").writeText(garbage)
      val r = Rig(tmp.root).launch()
      assertEquals(0, r.guard.errorCount)
      assertNull(r.sessions.last()!!.previousId)
      r.kill()
      java.io.File(tmp.root, "outbox").deleteRecursively()
    }
  }

  @Test
  fun restartShutdownForget() {
    val r = Rig(tmp.root).launch()
    val one = r.sessions.last()!!.id
    r.sessions.restart()
    val two = r.sessions.last()!!.id
    assertNotEquals(one, two)
    r.sessions.forget()
    r.sessions.touch()
    assertNull(r.sessions.active())
    r.sessions.resume(foreground = true)
    assertNull(r.sessions.active()!!.previousId)
    r.sessions.shutdown()
    r.sessions.touch()
    assertNull(r.sessions.active())
    r.worker.run()
    assertEquals(listOf("manual", "shutdown"), r.sent().ends())
    assertFalse(r.guard.disabled)
    r.kill()
  }
}
