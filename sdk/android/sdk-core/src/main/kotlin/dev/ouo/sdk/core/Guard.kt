package dev.ouo.sdk.core

import dev.ouo.replay.core.Logger
import java.util.concurrent.atomic.AtomicInteger

/**
 * The wall between the SDK and the app (spec ERR-1, ERR-6): everything the SDK runs on an app's
 * thread or timer runs inside [run], which swallows and counts what is thrown. At [threshold]
 * internal errors the SDK disables itself: [onDisable] removes its hooks, and nothing runs again.
 */
class Guard(private val threshold: Int = 20, private val logger: Logger = Logger.NONE) {
  private val errors = AtomicInteger()

  @Volatile var disabled = false
    private set

  @Volatile var onDisable: (() -> Unit)? = null

  /** Fault injection (tests): called with the seam's name, may throw. */
  @Volatile var fault: ((String) -> Unit)? = null

  val errorCount: Int get() = errors.get()

  /** Runs [block]; null when it threw or the SDK disabled itself. Allocates nothing on the way through. */
  inline fun <T> run(seam: String, block: () -> T): T? {
    if (disabled) return null
    return try {
      fault?.invoke(seam)
      block()
    } catch (t: Throwable) {
      failed(seam, t)
      null
    }
  }

  /** Runs the app's code (a hook): what it throws is the app's mistake, caught but not counted. */
  inline fun <T> host(seam: String, block: () -> T): T? =
    try {
      block()
    } catch (t: Throwable) {
      hostFailed(seam, t)
      null
    }

  fun failed(seam: String, t: Throwable) {
    try {
      logger.warn("internal error in $seam: ${t.javaClass.name}")
      if (errors.incrementAndGet() < threshold) return
      synchronized(this) {
        if (disabled) return
        disabled = true
      }
      logger.warn("too many internal errors: the SDK disabled itself")
      onDisable?.invoke()
    } catch (ignored: Throwable) {
      // Out of memory, or a logger that throws: the app goes on.
    }
  }

  fun hostFailed(seam: String, t: Throwable) {
    try {
      logger.warn("the app's $seam threw ${t.javaClass.name}, ignored")
    } catch (ignored: Throwable) {
    }
  }
}
