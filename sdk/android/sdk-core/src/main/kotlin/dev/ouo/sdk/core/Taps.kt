package dev.ouo.sdk.core

import kotlin.math.hypot

/** What a touch hit: never its text. */
data class TapTarget(
  /** The label the app gave it, else its resource name, else its type. */
  val target: String,
  /** The labels or types from the target up, joined with ` > `. */
  val path: String,
  /** `button`, `Switch`, `RecyclerView`. */
  val viewType: String,
  /** The same for two touches on one element. */
  val key: Any,
)

object Gestures {
  const val LONG_PRESS_MS = 500L
  const val SWIPE_DP = 10.0

  fun of(durationMs: Long, dxDp: Double, dyDp: Double): String =
    if (hypot(dxDp, dyDp) >= SWIPE_DP) "swipe" else if (durationMs >= LONG_PRESS_MS) "long_press" else "tap"

  private val WORDS = mapOf("tap" to "Tap", "long_press" to "Long press", "swipe" to "Swipe")

  /** `Tap add-to-cart (button) on Products`. */
  fun body(gesture: String, target: String, viewType: String?, screen: String): String =
    "${WORDS[gesture]} $target${if (viewType != null && viewType != target) " ($viewType)" else ""}${if (screen.isEmpty()) "" else " on $screen"}"
}

/**
 * Frustration on top of the taps, with the browser SDK's rules (spec SIG-13): `rage` is four or more
 * taps on one element within a second, reported once when the burst ends; `error` is a tap followed
 * by an unhandled error within two seconds.
 */
class Frustration(private val clock: Clock, private val worker: Worker, private val emit: (Attrs, Long) -> Unit) {
  private class Burst(val key: Any, val attributes: Attrs, val first: Long, val firstMono: Long) {
    var count = 1
    var cancel: () -> Unit = {}
  }

  private var burst: Burst? = null
  private var last: Triple<Attrs, Long, Long>? = null

  @Synchronized
  fun tap(key: Any, attributes: Attrs, timeMs: Long) {
    val now = clock.mono()
    last = Triple(attributes, timeMs, now)
    val b = burst
    if (b != null && b.key == key && now - b.firstMono <= RAGE_WINDOW_MS) {
      b.count++
      return
    }
    endBurst()
    burst = Burst(key, attributes, timeMs, now).also { n -> n.cancel = worker.schedule(RAGE_WINDOW_MS + 50) { synchronized(this) { if (burst === n) endBurst() } } }
  }

  @Synchronized
  fun error() {
    val (attributes, at, mono) = last ?: return
    if (clock.mono() - mono > ERROR_WINDOW_MS) return
    last = null
    emit(attributes + ("ouo.user_action.frustration.type" to "error"), at)
  }

  @Synchronized
  fun endBurst() {
    val b = burst ?: return
    burst = null
    b.cancel()
    if (b.count >= RAGE_TAPS) emit(b.attributes + mapOf("ouo.user_action.frustration.type" to "rage", "ouo.user_action.frustration.click_count" to b.count.toLong()), b.first)
  }

  private companion object {
    const val RAGE_TAPS = 4
    const val RAGE_WINDOW_MS = 1_000L
    const val ERROR_WINDOW_MS = 2_000L
  }
}
