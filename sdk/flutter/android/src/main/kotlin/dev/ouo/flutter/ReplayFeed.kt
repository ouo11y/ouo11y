package dev.ouo.flutter

import dev.ouo.replay.core.FileReplayStateStore
import dev.ouo.replay.core.Logger
import dev.ouo.replay.core.ReplayDelivery
import dev.ouo.replay.core.ReplayEndReason
import dev.ouo.replay.core.ReplayFormatAdapter
import dev.ouo.replay.core.ReplayOTLPOptions
import dev.ouo.replay.core.ReplayStream
import dev.ouo.replay.core.ReplayStreamStats
import dev.ouo.replay.core.ReplayTrigger
import dev.ouo.replay.core.Touch
import dev.ouo.replay.core.basicAuthorization
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/** The main thread's timer, replaced in tests. */
internal interface Ticker {
  fun start(everyMs: Long, tick: () -> Unit)

  fun stop()
}

/**
 * The replay of this process: finished pictures from Dart go into one [ReplayStream] (`ouo-frames/3`)
 * and on to the disk queue of [ReplayDelivery]. What `OtlpPipeline` (sdk/android) does around its
 * capture loop, without the capture.
 *
 * Called on the main thread. The stream, the encoder and the disk are only touched on [queue] (one
 * thread), in the order of the calls; the main thread reads published state and never waits. What a
 * queued block throws is counted, never rethrown.
 */
internal class ReplayFeed(
  private val directory: File,
  private val queue: Executor,
  private val ticker: Ticker,
  private val logger: (Boolean) -> Logger = { Logger.NONE },
  private val newAdapter: () -> ReplayFormatAdapter = { PictureAdapter() },
  private val makeDelivery: (String, String, File, Logger) -> ReplayDelivery = { url, authorization, dir, log -> ReplayDelivery(url, authorization, dir, logger = log) },
) {
  /** One stream and what the main thread knows about its frames. */
  private class Live(val stream: ReplayStream) {
    /** At most one frame waits for the queue, beside the one being encoded. */
    val waiting = AtomicBoolean()

    /** Consent withdrawn: what is still queued for this stream is not encoded any more. */
    @Volatile var discarded = false

    /** A dropped keyframe is still owed. Main thread. */
    var owesKeyframe = false
  }

  @Volatile private var live: Live? = null
  private var makeStream: ((String) -> ReplayStream)? = null

  /** One per process: two on one folder would send the same files. */
  private var delivery: ReplayDelivery? = null
  private var ticking = false
  private var log = Logger.NONE

  /** Counters outlive their stream, so what Dart reads only grows. */
  private val countLock = Any()
  private val counters = HashMap<String, Int>()
  private val counted = ArrayList<ReplayStream>()

  private val outbox get() = File(directory, ReplayDelivery.DIRECTORY_NAME)
  private val store get() = FileReplayStateStore(File(directory, FileReplayStateStore.FILE_NAME))

  // ---- lifecycle ----

  /** Starts a stream; one that is open ends first with reason `stop`. False when the options cannot be used. */
  fun start(args: Args): Boolean {
    end(ReplayEndReason.STOP)
    val sessionId = args.string("sessionId")
    if (sessionId.isNullOrEmpty()) {
      // `session.id` is required on every chunk (RPL-13).
      count("replay.no_session")
      return false
    }
    val project = args.string("projectId")
    val token = args.string("projectToken")
    if (project.isNullOrEmpty() || token.isNullOrEmpty()) {
      count("replay.option_problems")
      return false
    }
    log = logger(args.bool("debug") ?: false)
    val log = log
    val raw = mapOf(
      "otlp" to listOf("logsUrl", "resource", "schemaUrl", "scopeVersion", "previousExit").associateWith { args[it] },
      "buffer" to args["bufferSeconds"]?.let { mapOf("seconds" to it) },
    )
    val options = when (val parsed = ReplayOTLPOptions.parse(raw)) {
      is ReplayOTLPOptions.Parsed.Otlp -> {
        note(parsed.problems)
        parsed.options
      }
      is ReplayOTLPOptions.Parsed.Off -> {
        note(parsed.problems)
        return false
      }
      ReplayOTLPOptions.Parsed.Legacy -> return false
    }

    val authorization = basicAuthorization(project, token)
    val delivery = this.delivery?.also { it.retarget(options.logsUrl, authorization) }
      ?: makeDelivery(options.logsUrl, authorization, outbox, log).also { this.delivery = it }
    val store = store
    // The stream a kill left open ends first (RPL-20), then what earlier runs queued is sent. On
    // the queue, so before any chunk of this stream and after the end of the one before it.
    post {
      ReplayStream.endOpenStream(store, delivery, options.previousExit)
      delivery.drain {}
    }
    delivery.onLoss = { streamId -> synchronized(countLock) { counted.toList() }.forEach { it.chunkLost(streamId) } }
    makeStream = { session -> ReplayStream(session, null, options.scope, options.streamConfig, newAdapter(), delivery, store, log) }
    return open(sessionId)
  }

  /** Ends the stream with `ouo.replay.ended`. */
  fun end(reason: ReplayEndReason) {
    stopTicking()
    val stream = live?.stream ?: return
    live = null
    finish(stream, reason)
  }

  /** A new session is a new replay (spec 11.1): the stream ends with `session_end` and a new one starts. */
  fun rotate(sessionId: String) {
    val old = live?.stream ?: return
    if (sessionId.isEmpty() || sessionId == old.sessionId) return
    open(sessionId)
    finish(old, ReplayEndReason.SESSION_END)
  }

  /** Consent withdrawn (PRV-4): no end record, and everything not yet accepted is deleted. [completion] runs on the queue. */
  fun discard(completion: () -> Unit) {
    stopTicking()
    val live = live
    this.live = null
    live?.discarded = true
    val delivery = delivery
    post(finally = completion) {
      live?.stream?.abandon()
      if (delivery != null) delivery.discardPending() else ReplayDelivery.discardPending(outbox)
      store.clear()
      if (live != null) retire(live.stream)
    }
  }

  // ---- input ----

  /** False when no stream records (it ended on its own, or none was started): Dart stops capturing. */
  fun frame(picture: Picture): Boolean {
    val live = recording() ?: return false
    startTicking()
    // The screen of a user's feedback is rare and wanted: it does not need the slot.
    val slot = picture.reason != Picture.FEEDBACK
    if (slot && !live.waiting.compareAndSet(false, true)) {
      count("replay.frames_dropped")
      if (picture.keyframe) live.owesKeyframe = true
      return true
    }
    val keyframe = picture.keyframe || live.owesKeyframe
    live.owesKeyframe = false
    post {
      if (slot) live.waiting.set(false)
      if (!live.discarded) {
        if (keyframe) live.stream.markGap()
        live.stream.look(picture, picture.at)
      }
    }
    return true
  }

  fun touch(touch: Touch) = onStream { it.touch(touch) }

  /** Capture paused: the chunk closes and what comes next starts a new segment (RPL-8, RPL-9). */
  fun gap() {
    stopTicking()
    onStream(drain = true) { it.background() }
  }

  fun capture(trigger: String) {
    val known = ReplayTrigger.of(trigger)
    if (known == null) count("replay.unknown_trigger")
    onStream(drain = true) { it.capture(known ?: ReplayTrigger.MANUAL) }
  }

  fun setViewId(id: String) = onStream { it.setViewId(id) }

  /** [completion] runs, on another thread, once the open chunk was cut and a send was tried. */
  fun flush(completion: () -> Unit) {
    val stream = live?.stream
    val delivery = delivery
    val asked = AtomicBoolean()
    post(finally = { if (!asked.get()) completion() }) {
      stream?.flush()
      if (delivery != null) {
        asked.set(true)
        delivery.drain(completion)
      }
    }
  }

  /** The process is about to die, on any thread: puts the open chunk on disk, the buffered ones too. Waits at most [timeoutMs]. */
  fun crashed(timeoutMs: Long) {
    val live = live ?: return
    val done = CountDownLatch(1)
    post(finally = { done.countDown() }) {
      if (live.discarded) return@post
      live.stream.capture(ReplayTrigger.CRASH)
      live.stream.flush()
    }
    done.await(timeoutMs, TimeUnit.MILLISECONDS)
  }

  // ---- diagnostics ----

  /** The counters of `replayDiagnostics()` in the native recorders, under the same names. */
  fun diagnostics(): Map<String, Int> {
    val out = HashMap<String, Int>()
    add(ReplayStreamStats(), out)
    synchronized(countLock) {
      for ((k, v) in counters) out[k] = (out[k] ?: 0) + v
      for (stream in counted) add(stream.stats, out)
    }
    val sent = delivery?.stats ?: ReplayDelivery.Stats()
    out["replay.accepted"] = sent.accepted
    out["replay.partial_rejected"] = sent.partialRejected
    out["replay.rejected_status"] = sent.rejectedStatus
    out["replay.evicted"] = sent.evicted
    return out
  }

  private fun add(s: ReplayStreamStats, out: HashMap<String, Int>) {
    fun plus(key: String, n: Int) {
      out[key] = (out[key] ?: 0) + n
    }
    plus("replay.frames_dropped", s.framesDropped)
    plus("replay.events_dropped", s.eventsDropped)
    plus("replay.errors", s.errors)
    plus("replay.chunks", s.chunks)
    plus("replay.chunk_splits", s.splits)
    plus("replay.ring_evicted_segments", s.ringEvictedSegments)
    plus("replay.store_refused", s.refused)
    plus("replay.chunks_lost", s.lost)
    plus("replay.state_failures", s.stateFailures)
  }

  fun count(key: String, n: Int = 1) {
    synchronized(countLock) { counters[key] = (counters[key] ?: 0) + n }
  }

  private fun note(problems: List<String>) {
    if (problems.isEmpty()) return
    count("replay.option_problems", problems.size)
    problems.forEach { log.warn("option: $it") }
  }

  // ---- internals ----

  private fun open(sessionId: String): Boolean {
    val stream = makeStream?.invoke(sessionId) ?: return false
    synchronized(countLock) { counted.add(stream) }
    live = Live(stream)
    startTicking()
    log.log("replay started: session=$sessionId replay=${stream.replayId} stream=${stream.streamId}")
    return true
  }

  private fun finish(stream: ReplayStream, reason: ReplayEndReason) {
    val delivery = delivery
    post {
      stream.end(reason)
      delivery?.drain {}
      retire(stream)
    }
  }

  /** The stream produces nothing more: its numbers move into the totals. */
  private fun retire(stream: ReplayStream) {
    synchronized(countLock) { if (counted.remove(stream)) add(stream.stats, counters) }
  }

  /** The stream that records. One that ended on its own (the store refused a chunk, too many errors) is let go. */
  private fun recording(): Live? {
    val live = live ?: return null
    if (live.stream.isActive) return live
    log.warn("replay stream ended: capture stops")
    stopTicking()
    this.live = null
    retire(live.stream)
    return null
  }

  private fun onStream(drain: Boolean = false, body: (ReplayStream) -> Unit) {
    val live = recording() ?: return
    val delivery = delivery
    post {
      if (live.discarded) return@post
      body(live.stream)
      if (drain) delivery?.drain {}
    }
  }

  /** Once a second while frames come ([gap] stops it): closes a chunk that is old enough. */
  private fun startTicking() {
    if (ticking) return
    ticking = true
    ticker.start(1000) { onStream { it.tick() } }
  }

  private fun stopTicking() {
    if (ticking) ticker.stop()
    ticking = false
  }

  private fun post(finally: () -> Unit = {}, body: () -> Unit) {
    try {
      queue.execute {
        try {
          body()
        } catch (e: Throwable) {
          failed(e)
        }
        try {
          finally()
        } catch (e: Throwable) {
          failed(e)
        }
      }
    } catch (e: Throwable) {
      failed(e)
      finally()
    }
  }

  private fun failed(e: Throwable) {
    count("replay.errors")
    log.warn("replay failed: ${e.javaClass.simpleName}")
  }
}
