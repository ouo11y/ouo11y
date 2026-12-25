package dev.ouo.replay.core

import java.io.File
import java.nio.file.Files
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class DeliveryAndPacingTest {
  private class Recording(var answers: MutableList<HttpAnswer>) : Transport {
    val requests = mutableListOf<HttpRequest>()

    @Synchronized
    override fun send(request: HttpRequest): HttpAnswer {
      requests.add(request)
      return if (answers.size > 1) answers.removeAt(0) else answers[0]
    }
  }

  private fun queue(dir: File, t: Transport?, retry: (Int) -> Long = { 3_600_000 }) =
    DiskQueue(dir, DiskQueue.Config(maxBytes = 1 shl 20, retryDelayMs = retry), t) { e, body -> HttpRequest("http://x", mapOf("tag" to e.tag), body) }

  private fun drain(q: DiskQueue) {
    val done = CountDownLatch(1)
    q.drain { done.countDown() }
    assertTrue(done.await(5, TimeUnit.SECONDS))
  }

  private fun dir(): File = Files.createTempDirectory("ouo-outbox").toFile()

  @Test
  fun base64MatchesTheJdk() {
    for (n in 0..40) {
      val bytes = ByteArray(n) { (it * 37 + 11).toByte() }
      assertEquals(java.util.Base64.getEncoder().encodeToString(bytes), base64(bytes))
    }
    assertEquals("Basic ZGVtbzpwdF9kZXY=", basicAuthorization("demo", "pt_dev"))
  }

  @Test
  fun retriesOutagesAndDropsRejections() {
    val d = dir()
    val t = Recording(mutableListOf(HttpAnswer(503, "0"), HttpAnswer(0)))
    val q = queue(d, t)
    q.put(byteArrayOf(1), "a")
    drain(q)
    assertEquals("an outage keeps the entry on disk", 1, q.count)
    q.close()
    // The next process sends it; a 400 removes it without a retry.
    val t2 = Recording(mutableListOf(HttpAnswer(400)))
    val q2 = queue(d, t2)
    drain(q2)
    assertEquals(1, t2.requests.size)
    assertEquals(0, q2.count)
    assertEquals(1, q2.rejected)
    q2.close()
  }

  /** TRN-8: neither a new entry nor a drain (every trip to the background is one) sends before `Retry-After` is over. */
  @Test
  fun aRetryAfterBindsPutAndDrain() {
    val t = Recording(mutableListOf(HttpAnswer(429, "1"), HttpAnswer(200)))
    val q = queue(dir(), t)
    q.put(byteArrayOf(1), "a")
    drain(q)
    q.put(byteArrayOf(2), "b")
    drain(q)
    assertEquals(1, t.requests.size)
    assertEquals(2, q.count)
    val end = System.nanoTime() + 5_000_000_000
    while (q.count > 0 && System.nanoTime() < end) Thread.sleep(20)
    assertEquals(listOf("a", "a", "b"), t.requests.map { it.headers["tag"] })
    q.close()
  }

  /** N55: only 429, 502, 503 and 504 are retried; a 500 is final, so it does not block what is behind it. */
  @Test
  fun aFiveHundredIsFinalAndDoesNotBlock() {
    assertTrue(listOf(429, 502, 503, 504).all { DiskQueue.retryable(it) })
    assertTrue(listOf(304, 400, 408, 500, 501, 505).none { DiskQueue.retryable(it) })
    val t = Recording(mutableListOf(HttpAnswer(500), HttpAnswer(200)))
    val q = queue(dir(), t) { 0 }
    q.put(byteArrayOf(1), "a")
    q.put(byteArrayOf(2), "b")
    drain(q)
    assertEquals(listOf("a", "b"), t.requests.map { it.headers["tag"] })
    assertEquals(1, q.rejected)
    assertEquals(0, q.count)
    q.close()
  }

  @Test
  fun aQueueWithoutATransportHoldsUntilItsEntriesMove() {
    val d = dir()
    val t = Recording(mutableListOf(HttpAnswer(200)))
    val held = queue(File(d, "held"), null)
    val sending = queue(d, t)
    for (tag in listOf("a", "b", "c")) held.put(byteArrayOf(1), tag)
    drain(held)
    assertEquals(0, t.requests.size)
    for (e in held.entries()) if (e.tag == "c") held.remove(e) else held.move(e, sending)
    drain(sending)
    assertEquals(listOf("a", "b"), t.requests.map { it.headers["tag"] })
    assertEquals(0, held.count)
    held.close()
    sending.close()
  }

  @Test
  fun queueBoundDropsTheOldest() {
    val d = dir()
    var clock = 5_000L
    val q = DiskQueue(d, DiskQueue.Config(maxBytes = 25), transport = null, now = { clock }) { _, _ -> null }
    q.put(ByteArray(10), "a")
    q.put(ByteArray(10), "b")
    // The clock moved back a day: the name still sorts after the newest, and nothing expires.
    clock -= 24 * 3600 * 1000L
    q.put(ByteArray(10), "c")
    assertEquals(listOf("b", "c"), q.entries().map { it.tag })
    clock += 10 * 24 * 3600 * 1000L
    assertEquals(listOf("b", "c"), q.entries().map { it.tag })
    q.close()
  }

  @Test
  fun pacerNeedsADrawAndKeepsTheInterval() {
    val p = CapturePacer(ReplayMode.SESSION, 1.0)
    p.requestFrame(FrameReason.RESUME, 0.0)
    assertEquals(CapturePacer.Decision.Capture(FrameReason.RESUME), p.decide(0.0, dirty = false))
    assertEquals("nothing drew: no frame", CapturePacer.Decision.Wait, p.decide(5.0, dirty = false))
    assertEquals(CapturePacer.Decision.Capture(FrameReason.TIMER), p.decide(5.0, dirty = true))
    assertEquals("within the interval", CapturePacer.Decision.Wait, p.decide(5.5, dirty = true))
    assertEquals(6.0, p.wakeAt(5.5, dirty = true)!!, 1e-9)
    // A 300 ms capture overdraws the 100 ms bank: the next frame waits until it is refilled.
    p.spent(0.3, 6.0)
    assertEquals(CapturePacer.Decision.Wait, p.decide(7.0, dirty = true))
    assertEquals(CapturePacer.Decision.Capture(FrameReason.TIMER), p.decide(8.01, dirty = true))
  }

  @Test
  fun navigationModeCapturesScreensAndRetriesDrops() {
    val p = CapturePacer(ReplayMode.NAVIGATION, 1.0)
    assertEquals(null, p.wakeAt(0.0, dirty = true))
    p.screenDidChange(10.0)
    assertEquals(CapturePacer.Decision.Wait, p.decide(10.2, dirty = true))
    assertEquals(CapturePacer.Decision.Capture(FrameReason.NAVIGATION), p.decide(10.4, dirty = false))
    p.dropped(FrameReason.NAVIGATION, 10.5)
    p.motion(10.5)
    // The retry (0.5 s) is later than the settle time (0.25 s) after the motion.
    assertEquals(11.0, p.wakeAt(10.5, dirty = false)!!, 1e-9)
    assertEquals(CapturePacer.Decision.Capture(FrameReason.NAVIGATION), p.decide(11.0, dirty = false))
    assertEquals(ReplayMode.NAVIGATION, ReplayMode.AUTO.resolved(3L shl 30))
    assertEquals(ReplayMode.SESSION, ReplayMode.AUTO.resolved(8L shl 30))
  }
}
