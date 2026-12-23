package dev.ouo.flutter

import dev.ouo.replay.core.EpochMillis
import dev.ouo.replay.core.ReplayLook
import dev.ouo.replay.core.ReplayOTLPOptions
import dev.ouo.replay.core.Touch
import dev.ouo.replay.core.TouchPhase

/** What Dart passed, read without trusting it: a value of another type is null, never a throw. */
internal class Args(raw: Any?) {
  private val map = raw as? Map<*, *> ?: emptyMap<Any?, Any?>()

  operator fun get(key: String): Any? = map[key]

  fun string(key: String): String? = map[key] as? String

  fun bool(key: String): Boolean? = map[key] as? Boolean

  fun number(key: String): Double? = ReplayOTLPOptions.number(map[key])

  /** A whole number a double holds exactly. */
  fun long(key: String): Long? = number(key)?.takeIf { it == Math.rint(it) && Math.abs(it) <= MAX_EXACT }?.toLong()

  fun time(key: String): EpochMillis? = number(key)?.takeIf { it in 0.0..MAX_EXACT }?.toLong()

  private companion object {
    const val MAX_EXACT = 9_007_199_254_740_992.0
  }
}

/** One finished, already masked picture from Dart: RGBA, 8 bits each, premultiplied. */
internal class Picture private constructor(
  val pixels: ByteArray,
  val width: Int,
  val height: Int,
  /** Picture pixels per logical pixel. */
  val scale: Double,
  /** The frame's `reason` on the wire. A string: `FrameReason` of sdk/android has no `feedback`. */
  val reason: String,
  val at: EpochMillis,
  val keyframe: Boolean,
) : ReplayLook {
  companion object {
    const val MAX_SIDE = 4096L
    const val FEEDBACK = "feedback"
    private val REASONS = setOf("timer", "touch", "navigation", "resume", FEEDBACK)

    /** Null when anything does not fit: a wrong byte count read as an image would show garbage. */
    fun of(args: Args): Picture? {
      val pixels = args["pixels"] as? ByteArray ?: return null
      val w = args.long("width")?.takeIf { it in 1..MAX_SIDE } ?: return null
      val h = args.long("height")?.takeIf { it in 1..MAX_SIDE } ?: return null
      if (pixels.size.toLong() != w * h * 4) return null
      val scale = args.number("scale")?.takeIf { it > 0 && it <= 100 } ?: return null
      val reason = (args.string("reason") ?: return null).takeIf { it in REASONS } ?: "timer"
      val at = args.time("timestampMs") ?: return null
      val keyframe = args.bool("keyframe") ?: return null
      return Picture(pixels, w.toInt(), h.toInt(), scale, reason, at, keyframe || reason == FEEDBACK)
    }
  }
}

internal fun touchOf(args: Args): Touch? {
  val phase = TouchPhase.entries.firstOrNull { it.wire == args.string("phase") } ?: return null
  val x = args.number("x") ?: return null
  val y = args.number("y") ?: return null
  return Touch(args.time("timestampMs") ?: return null, x, y, phase)
}
