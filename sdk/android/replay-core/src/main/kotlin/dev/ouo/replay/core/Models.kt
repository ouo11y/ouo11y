package dev.ouo.replay.core

/** Epoch milliseconds in the device clock. */
typealias EpochMillis = Long

/** Why a frame was captured (docs/specs/mobile-replay.md): informational free text on the wire. */
enum class FrameReason(val wire: String) {
  TIMER("timer"),
  NAVIGATION("navigation"),
  RESUME("resume"),
  FEEDBACK("feedback"),
}

enum class TouchPhase(val wire: String) {
  BEGAN("began"),
  MOVED("moved"),
  ENDED("ended"),
}

/** A rectangle in frame pixels, origin top-left. */
data class PixelRect(val x: Int, val y: Int, val w: Int, val h: Int) {
  val area: Int get() = w * h
}

/** A rectangle of a patch frame in pixels of the full image before it, with its own JPEG (base64). */
data class Patch(val x: Int, val y: Int, val w: Int, val h: Int, val jpeg: String) {
  constructor(rect: PixelRect, jpegBytes: ByteArray) : this(rect.x, rect.y, rect.w, rect.h, base64(jpegBytes))
}

/**
 * One captured screen (ADR-0014): exactly one of [jpeg] (a full image, base64) and [patches]
 * (rectangles drawn over the frame before it).
 */
data class Frame(val ts: EpochMillis, val jpeg: String?, val patches: List<Patch>?, val reason: FrameReason) {
  companion object {
    fun full(ts: EpochMillis, jpegBytes: ByteArray, reason: FrameReason) = Frame(ts, base64(jpegBytes), null, reason)

    fun patches(ts: EpochMillis, patches: List<Patch>, reason: FrameReason): Frame {
      require(patches.isNotEmpty()) { "a patch frame needs at least one patch" }
      return Frame(ts, null, patches, reason)
    }
  }
}

/** One touch sample in points (dp on Android) of the unscaled viewport. */
data class Touch(val ts: EpochMillis, val x: Double, val y: Double, val phase: TouchPhase)

private val ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".toCharArray()

/**
 * Standard base64 with padding and no line breaks. Hand-written because `java.util.Base64` needs
 * Android 8 (API 26) and `android.util.Base64` is not on the JVM the core's tests run on.
 */
fun base64(bytes: ByteArray): String {
  val out = CharArray((bytes.size + 2) / 3 * 4)
  var i = 0
  var o = 0
  while (i + 3 <= bytes.size) {
    val n = (bytes[i].toInt() and 0xff shl 16) or (bytes[i + 1].toInt() and 0xff shl 8) or (bytes[i + 2].toInt() and 0xff)
    out[o++] = ALPHABET[n ushr 18 and 63]
    out[o++] = ALPHABET[n ushr 12 and 63]
    out[o++] = ALPHABET[n ushr 6 and 63]
    out[o++] = ALPHABET[n and 63]
    i += 3
  }
  val rest = bytes.size - i
  if (rest > 0) {
    val n = (bytes[i].toInt() and 0xff shl 16) or (if (rest == 2) bytes[i + 1].toInt() and 0xff shl 8 else 0)
    out[o++] = ALPHABET[n ushr 18 and 63]
    out[o++] = ALPHABET[n ushr 12 and 63]
    out[o++] = if (rest == 2) ALPHABET[n ushr 6 and 63] else '='
    out[o] = '='
  }
  return String(out)
}
