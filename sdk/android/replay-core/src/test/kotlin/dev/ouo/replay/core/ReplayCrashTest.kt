package dev.ouo.replay.core

import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** `ReplayStream.crashed` (mobile SDK spec C8.3): the last chunk ends at the crash, and the crash waits for nothing for long. */
class ReplayCrashTest {
  private val scope = ReplayScope(listOf("service.name" to "test"))

  /** Repeats its last look at a crash, as the pixel formats do. */
  private class Still(private val stub: StubAdapter = StubAdapter()) : ReplayFormatAdapter by stub {
    override fun atCrash(t: EpochMillis): List<ReplayEvent> = listOf(ReplayEvent(t, true, "{\"t\":$t,\"type\":\"key\"}"))
  }

  private fun stream(sink: ReplaySink, store: ReplayStateStore? = null, config: ReplayStreamConfig = ReplayStreamConfig(), adapter: ReplayFormatAdapter = Still()) =
    ReplayStream("sess-1", null, scope, config, adapter, sink, store, now = { 1_000L })

  @Test
  fun aStillScreenEndsAtTheCrashAndTheNextLaunchEndsTheStream() {
    val sink = MemorySink()
    val store = FileReplayStateStore(java.io.File(TestFiles.dir(), "open-stream.json"))
    val s = stream(sink, store)
    s.look(StubLook("a"), 1_000)
    s.tick(6_000)
    assertEquals(1, sink.chunks.size)
    // Nothing drew for 24 s.
    assertTrue(s.crashed(30_000, onScreen = true, timeoutMs = 100))
    val last = sink.chunks.last()
    assertEquals(listOf(1, 0), listOf(last.sequence, last.segment))
    assertEquals(30_000L, last.long("ouo.replay.end_time"))
    // Not ended here: the next launch does it, with every chunk counted.
    assertTrue(sink.ended.isEmpty())
    assertTrue(ReplayStream.endOpenStream(store, sink, ReplayEndReason.CRASH))
    assertEquals(1L, sink.ended.single().long("ouo.replay.last_sequence"))
    assertEquals("crash", sink.ended.single().string("ouo.replay.end_reason"))
  }

  @Test
  fun theOpenChunkIsStoredAndTheStreamGoesOn() {
    val sink = MemorySink()
    val s = stream(sink)
    s.look(StubLook("a"), 1_000)
    s.look(StubLook("b"), 2_000)
    assertTrue(s.crashed(2_500, onScreen = true, timeoutMs = 100))
    assertEquals(3, sink.chunks.single().lines.size)
    // The process survived (another handler swallowed the exception).
    s.look(StubLook("c"), 3_000)
    s.flush()
    assertEquals(listOf(0, 1), sink.chunks.map { it.sequence })
    // In the background there is no screen to repeat.
    assertTrue(s.crashed(60_000, onScreen = false, timeoutMs = 100))
    assertEquals(2, sink.chunks.size)
  }

  @Test
  fun aCrashSendsAWaitingBuffer() {
    val sink = MemorySink()
    val s = stream(sink, config = ReplayStreamConfig(ReplayCaptureMode.BUFFER))
    s.look(StubLook("a"), 1_000)
    s.tick(7_000)
    assertTrue(sink.requests.isEmpty())
    assertTrue(s.crashed(8_000, onScreen = true, timeoutMs = 100))
    assertEquals(listOf("crash"), sink.chunks.map { it.string("ouo.replay.trigger") }.distinct())
    assertEquals(8_000L, sink.chunks.last().long("ouo.replay.end_time"))
    assertEquals(listOf(0, 1), sink.chunks.map { it.sequence })
  }

  @Test
  fun aHeldLockCostsTheTimeoutAndNoMore() {
    val entered = CountDownLatch(1)
    val release = CountDownLatch(1)
    val slow = object : ReplayFormatAdapter by StubAdapter() {
      override fun events(look: ReplayLook, t: EpochMillis): List<ReplayEvent> {
        entered.countDown()
        release.await(10, TimeUnit.SECONDS)
        return emptyList()
      }
    }
    val s = stream(MemorySink(), adapter = slow)
    val encoding = thread { s.look(StubLook("a"), 1_000) }
    entered.await()
    val from = System.nanoTime()
    assertFalse(s.crashed(2_000, onScreen = true, timeoutMs = 200))
    assertTrue((System.nanoTime() - from) / 1_000_000 in 150..2_000)
    release.countDown()
    encoding.join()
  }

  @Test
  fun aCrashFromInsideTheStreamDoesNotDeadlock() {
    var s: ReplayStream? = null
    var answer: Boolean? = null
    val adapter = object : ReplayFormatAdapter by StubAdapter() {
      override fun events(look: ReplayLook, t: EpochMillis): List<ReplayEvent> {
        answer = s!!.crashed(t, onScreen = true, timeoutMs = 5_000)
        return emptyList()
      }
    }
    s = stream(MemorySink(), adapter = adapter)
    s.look(StubLook("a"), 1_000)
    assertEquals(false, answer)
  }

  @Test
  fun aFailingFormatStillStoresTheOpenChunk() {
    val sink = MemorySink()
    val adapter = object : ReplayFormatAdapter by StubAdapter() {
      override fun atCrash(t: EpochMillis): List<ReplayEvent> = throw IllegalStateException("no encoder")
    }
    val s = stream(sink, adapter = adapter)
    s.look(StubLook("a"), 1_000)
    assertTrue(s.crashed(1_500, onScreen = true, timeoutMs = 100))
    assertEquals(1, sink.chunks.size)
  }
}
