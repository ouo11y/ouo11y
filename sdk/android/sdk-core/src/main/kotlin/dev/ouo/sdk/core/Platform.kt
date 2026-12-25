package dev.ouo.sdk.core

import java.io.File
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/** Wall time for what is recorded, monotonic time for what is measured: the user can move the wall clock. */
interface Clock {
  /** Epoch ms. */
  fun now(): Long

  /** Ms that only go forward, sleep included. */
  fun mono(): Long
}

/** The SDK's one thread: files, encoding and every timer. The app's threads only hand work over. */
interface Worker {
  /**
   * Queues [task]; false when the queue is full or the worker is closed. Never blocks. [record]: one
   * of the many telemetry records, refused at the bound; the SDK's own few tasks are always taken.
   */
  fun post(record: Boolean = false, task: () -> Unit): Boolean

  /** Runs [task] after [delayMs]; the returned function cancels it. */
  fun schedule(delayMs: Long, task: () -> Unit): () -> Unit

  val isCurrent: Boolean

  /** Runs [task] behind what is queued and waits up to [timeoutMs]; false when it did not finish in time. */
  fun await(timeoutMs: Long, task: () -> Unit): Boolean

  fun close()
}

class ThreadWorker(private val guard: Guard, private val maxQueued: Int = 2048, onThreadStart: () -> Unit = {}) : Worker {
  @Volatile private var thread: Thread? = null
  private val queued = AtomicInteger()
  private val executor = ScheduledThreadPoolExecutor(1) { r ->
    Thread({
      runCatching(onThreadStart)
      r.run()
    }, "ouo-sdk").apply { isDaemon = true }.also { thread = it }
  }.apply {
    removeOnCancelPolicy = true
    executeExistingDelayedTasksAfterShutdownPolicy = false
  }

  override val isCurrent: Boolean get() = Thread.currentThread() === thread

  override fun post(record: Boolean, task: () -> Unit): Boolean {
    if (queued.incrementAndGet() > maxQueued && record) {
      queued.decrementAndGet()
      return false
    }
    return try {
      executor.execute {
        queued.decrementAndGet()
        guard.run("worker", task)
      }
      true
    } catch (e: Throwable) {
      queued.decrementAndGet()
      false
    }
  }

  override fun schedule(delayMs: Long, task: () -> Unit): () -> Unit =
    try {
      val f = executor.schedule({ guard.run("timer", task) }, maxOf(0, delayMs), TimeUnit.MILLISECONDS)
      ({ f.cancel(false) })
    } catch (e: Throwable) {
      ({})
    }

  override fun await(timeoutMs: Long, task: () -> Unit): Boolean =
    try {
      if (isCurrent) {
        guard.run("worker", task)
        true
      } else {
        executor.submit { guard.run("worker", task) }.get(timeoutMs, TimeUnit.MILLISECONDS)
        true
      }
    } catch (e: Throwable) {
      false
    }

  /** Whether everything it had to do is over, after [close]; waits for it. */
  fun awaitEnd(timeoutMs: Long): Boolean = executor.awaitTermination(timeoutMs, TimeUnit.MILLISECONDS)

  /** Behind what is queued; timers do not run any more. */
  override fun close() {
    // `shutdown` at once would drop the queue too: to this executor a task is a timer of 0 ms.
    try {
      executor.execute { executor.shutdown() }
    } catch (e: Throwable) {
      executor.shutdown()
    }
  }
}

/**
 * Small named texts on disk, each replaced atomically, read and written on the worker only. While
 * telemetry consent is pending nothing is written ([hold]); [allow] writes what was held (PRV-1).
 */
class Store(val directory: File) {
  private var held: LinkedHashMap<String, String?>? = null

  fun read(name: String): String? {
    held?.let { if (it.containsKey(name)) return it[name] }
    return try {
      File(directory, name).takeIf { it.length() in 1..MAX_BYTES }?.readText()
    } catch (e: Exception) {
      null
    }
  }

  /** False when the disk refused it. */
  fun write(name: String, text: String): Boolean {
    held?.let {
      it[name] = text
      return true
    }
    return try {
      directory.mkdirs()
      val tmp = File(directory, "$name.tmp")
      tmp.writeText(text)
      tmp.renameTo(File(directory, name)).also { if (!it) tmp.delete() }
    } catch (e: Exception) {
      false
    }
  }

  fun delete(name: String) {
    held?.let {
      it[name] = null
      return
    }
    File(directory, name).delete()
  }

  fun hold() {
    if (held == null) held = LinkedHashMap()
  }

  fun allow() {
    val h = held ?: return
    held = null
    for ((name, text) in h) if (text == null) delete(name) else write(name, text)
  }

  /** Consent denied: every text is deleted, held or on disk. */
  fun clear(names: List<String>) {
    held?.clear()
    for (n in names) File(directory, n).delete()
  }

  private companion object {
    const val MAX_BYTES = 1L shl 20
  }
}
