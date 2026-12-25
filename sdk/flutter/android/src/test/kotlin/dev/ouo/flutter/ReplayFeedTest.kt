package dev.ouo.flutter

import dev.ouo.replay.core.HttpAnswer
import dev.ouo.replay.core.ReplayDelivery
import dev.ouo.replay.core.ReplayEndReason
import dev.ouo.replay.core.Transport
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ReplayFeedTest {
  private val directory = File.createTempFile("ouo", "replay").apply { delete() }
  private val sent = CopyOnWriteArrayList<ByteArray>()
  @Volatile private var status = 200
  private val queue = Executors.newSingleThreadExecutor()
  private val ticker = object : Ticker {
    override fun start(everyMs: Long, tick: () -> Unit) {}

    override fun stop() {}
  }
  private var feed = newFeed()

  private fun newFeed() = ReplayFeed(
    directory, queue, ticker,
    newAdapter = { PictureAdapter { p, rect -> byteArrayOf((rect?.x ?: 0).toByte(), p.width.toByte()) } },
    makeDelivery = { url, auth, dir, log ->
      ReplayDelivery(url, auth, dir, transport = Transport { sent.add(it.body); HttpAnswer(status) }, logger = log)
    },
  )

  @After
  fun clean() {
    queue.shutdownNow()
    directory.deleteRecursively()
  }

  private val options = mapOf(
    "sessionId" to "s1", "projectId" to "p", "projectToken" to "t", "logsUrl" to "http://localhost:4318/v1/logs",
    "resource" to mapOf("service.name" to "app"), "schemaUrl" to "", "scopeVersion" to "1", "debug" to false,
  )

  private fun raw(w: Int, h: Int, shade: Int = 200, keyframe: Boolean = false): Map<String, Any?> = mapOf(
    "pixels" to ByteArray(w * h * 4) { shade.toByte() }, "width" to w, "height" to h, "scale" to 2.0,
    "reason" to "timer", "timestampMs" to System.currentTimeMillis(), "keyframe" to keyframe,
  )

  private fun picture(shade: Int = 200, keyframe: Boolean = false, w: Int = 90, h: Int = 70) = Picture.of(Args(raw(w, h, shade, keyframe)))!!

  private fun count(text: String) = sent.count { String(it, Charsets.ISO_8859_1).contains(text) }

  private fun flush() {
    val done = CountDownLatch(1)
    feed.flush { done.countDown() }
    assertTrue(done.await(5, TimeUnit.SECONDS))
  }

  @Test
  fun `a picture that does not fit is refused`() {
    val good = raw(2, 2)
    assertNotNull(Picture.of(Args(good)))
    for ((key, bad) in listOf(
      "pixels" to ByteArray(15), "pixels" to null, "pixels" to "x", "width" to "2", "width" to 4097, "height" to 0, "height" to -1,
      "scale" to 0.0, "scale" to Double.NaN, "timestampMs" to -1, "timestampMs" to 1e300, "keyframe" to 1, "reason" to null,
    )) assertNull("$key = $bad", Picture.of(Args(good + (key to bad))))
    assertNull(Picture.of(Args(null)))
    assertNull(Picture.of(Args("x")))
  }

  @Test
  fun `a full frame says its reason and an unknown one is timer`() {
    for ((asked, wire) in listOf("feedback" to "feedback", "navigation" to "navigation", "x\"y" to "timer")) {
      val p = Picture.of(Args(raw(90, 70) + ("reason" to asked)))!!
      val o = org.json.JSONObject(String(PictureAdapter { _, _ -> byteArrayOf(1, 2) }.events(p, 5).single().json))
      assertEquals(wire, o.getString("reason"))
      assertEquals(listOf(5, 90, 70, "AQI="), listOf(o.getInt("t"), o.getInt("w"), o.getInt("h"), o.getString("jpeg")))
    }
  }

  @Test
  fun `a feedback frame is a full frame and never dropped`() {
    feed.start(Args(options))
    val block = CountDownLatch(1)
    queue.execute { block.await() }
    feed.frame(picture())
    assertTrue(feed.frame(Picture.of(Args(raw(90, 70) + ("reason" to "feedback")))!!))
    block.countDown()
    flush()
    assertEquals(0, feed.diagnostics()["replay.frames_dropped"])
    assertEquals("a new segment, although nothing changed", 2, feed.diagnostics()["replay.chunks"])
  }

  @Test
  fun `a crash puts the open chunk on disk and never waits long`() {
    status = 503
    feed.start(Args(options + ("bufferSeconds" to 60)))
    feed.frame(picture())
    feed.crashed(5_000)
    assertEquals(1, File(directory, ReplayDelivery.DIRECTORY_NAME).walk().count { it.name.contains(".chunk.") })
    val block = CountDownLatch(1)
    queue.execute { block.await() }
    val from = System.nanoTime()
    feed.crashed(50)
    assertTrue(System.nanoTime() - from < 2_000_000_000)
    block.countDown()
  }

  @Test
  fun `bad options do not start`() {
    for (key in listOf("sessionId", "projectId", "projectToken", "logsUrl")) assertFalse(key, feed.start(Args(options + (key to 7))))
    assertFalse(feed.start(Args(null)))
    assertFalse(feed.frame(picture()))
  }

  @Test
  fun `frames become one chunk and the end says why`() {
    assertTrue(feed.start(Args(options)))
    assertTrue(feed.frame(picture(keyframe = true)))
    flush()
    feed.end(ReplayEndReason.SESSION_END)
    flush()
    assertEquals(1, count("ouo-frames/3"))
    assertEquals(1, count("session_end"))
    assertEquals(1, feed.diagnostics()["replay.chunks"])
    assertEquals(2, feed.diagnostics()["replay.accepted"])
  }

  @Test
  fun `a keyframe is a full frame although nothing changed`() {
    feed.start(Args(options))
    feed.frame(picture(keyframe = true))
    flush()
    feed.frame(picture())
    flush()
    assertEquals(1, feed.diagnostics()["replay.chunks"])
    feed.frame(picture(keyframe = true))
    flush()
    assertEquals(2, feed.diagnostics()["replay.chunks"])
  }

  @Test
  fun `a frame while one waits is dropped and counted, and its keyframe is owed`() {
    feed.start(Args(options))
    val block = CountDownLatch(1)
    queue.execute { block.await() }
    assertTrue(feed.frame(picture()))
    assertTrue(feed.frame(picture(keyframe = true)))
    block.countDown()
    flush()
    assertEquals(1, feed.diagnostics()["replay.frames_dropped"])
    feed.frame(picture())
    flush()
    assertEquals("the owed keyframe is sent although nothing changed", 2, feed.diagnostics()["replay.chunks"])
  }

  @Test
  fun `discard sends no end record and empties the queue`() {
    status = 0
    feed.start(Args(options))
    feed.frame(picture(keyframe = true))
    flush()
    val done = CountDownLatch(1)
    feed.discard { done.countDown() }
    assertTrue(done.await(5, TimeUnit.SECONDS))
    assertEquals(0, count("ouo.replay.ended"))
    assertEquals(0, File(directory, "outbox-otlp").list()?.size ?: 0)
    assertFalse(File(directory, "open-stream.json").exists())
    assertFalse(feed.frame(picture()))
  }

  @Test
  fun `a rotation ends the old session and records the new one`() {
    feed.start(Args(options))
    feed.frame(picture(keyframe = true))
    flush()
    feed.rotate("s2")
    feed.frame(picture())
    flush()
    assertEquals(1, count("session_end"))
    assertEquals(1, count("s2"))
    assertEquals(2, feed.diagnostics()["replay.chunks"])
  }

  @Test
  fun `a buffer sends nothing until the trigger`() {
    feed.start(Args(options + ("bufferSeconds" to 30)))
    feed.frame(picture(keyframe = true))
    flush()
    assertEquals(0, sent.size)
    feed.capture("error")
    flush()
    assertEquals(1, count("ouo.replay.trigger"))
  }

  @Test
  fun `the stream of a killed run is ended by the next start`() {
    feed.start(Args(options))
    feed.frame(picture(keyframe = true))
    flush()
    feed = newFeed()
    feed.start(Args(options + mapOf("sessionId" to "s2", "previousExit" to "crash")))
    flush()
    assertEquals(1, count("partial"))
  }
}
