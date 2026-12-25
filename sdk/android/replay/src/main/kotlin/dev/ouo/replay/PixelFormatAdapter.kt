package dev.ouo.replay

import android.graphics.Bitmap
import dev.ouo.replay.core.Box
import dev.ouo.replay.core.EpochMillis
import dev.ouo.replay.core.FrameReason
import dev.ouo.replay.core.PixelFrames
import dev.ouo.replay.core.ReplayEvent
import dev.ouo.replay.core.ReplayFormatAdapter
import dev.ouo.replay.core.ReplayFormatError
import dev.ouo.replay.core.ReplayLook
import dev.ouo.replay.core.TileDiffer

/**
 * A window above the one the frame shows (a dialog, a sheet, a popup, a menu), copied on its own
 * with the masks of its own view tree. [bitmap] is null when the window could not be copied or its
 * masks not computed: its place is painted black.
 */
internal class PixelLayer(
  val bitmap: Bitmap?,
  /** In pixels of this window. */
  val rects: List<Box>,
  /** Bitmap pixels per window pixel, across. */
  val scale: Float,
  /** Where the window is, in window pixels of the frame's window. */
  val at: Box,
  /** The same down: each side of the bitmap is rounded to whole pixels, which shifts the masks of a tall window. */
  val scaleY: Float = scale,
)

/**
 * One look of the pixel format: the window as it was copied (unredacted), the rectangles the
 * redaction plan wants painted (window pixels), the scales of the bitmap, and the windows above it,
 * bottom first. The raw image never leaves the adapter.
 */
internal class PixelLook(
  val bitmap: Bitmap,
  val rects: List<Box>,
  /** Bitmap pixels per window pixel (the frame is downscaled to `maxLongestSide`). */
  val windowScale: Float,
  /** Bitmap pixels per point (dp): the `scale` of the frame event. */
  val scale: Double,
  val reason: FrameReason,
  val layers: List<PixelLayer> = emptyList(),
  /** [windowScale] down: each side of the bitmap is rounded to whole pixels. */
  val windowScaleY: Float = windowScale,
) : ReplayLook

/**
 * The pixel format, `ouo-frames/3` ([PixelFrames]): masked JPEG full frames and tile patches as
 * newline-delimited JSON events. The Android twin of the Swift `PixelFormatAdapter`.
 *
 * Masking: the rectangles are painted black on the bitmap before anything is hashed or encoded
 * ([ScreenCapturer.flatten]); when that or the encoding fails the look throws and the frame is
 * dropped (PRV-8). The recorder has already dropped a look whose masks moved while the GPU copied.
 * Compose thread only (the stream calls it under its lock).
 */
internal class PixelFormatAdapter(private val capturer: ScreenCapturer, override val masked: Boolean = true) : ReplayFormatAdapter {
  override val formatId: String = PixelFrames.FORMAT
  private val differ = TileDiffer()

  /** Pixels per point of the last frame made; 0 before the first. */
  private var scale = 0.0

  /** The differ forgets the last frame sent, so the next one is a full image even when unchanged. */
  override fun requestKeyframe() = differ.reset()

  override fun events(look: ReplayLook, t: EpochMillis): List<ReplayEvent> {
    val l = look as? PixelLook ?: throw ReplayFormatError(ReplayFormatError.Kind.WRONG_LOOK)
    if (l.bitmap.isRecycled || l.bitmap.width <= 0 || l.bitmap.height <= 0 || !l.scale.isFinite() || l.scale <= 0) throw ReplayFormatError(ReplayFormatError.Kind.ENCODING_FAILED)
    // Kept even when nothing changed: it is what the user was looking at.
    if (l.reason == FrameReason.FEEDBACK) differ.reset()
    val result = try {
      capturer.flatten(l)
      capturer.compose(l.bitmap, emptyList(), l.windowScale, differ, false, t, l.reason)
    } catch (e: Throwable) {
      // Whether the masks were painted is not known: nothing of this bitmap is sent (PRV-8). Counted as an error (ERR-6).
      throw ReplayFormatError(ReplayFormatError.Kind.ENCODING_FAILED)
    }
    return when (result) {
      is ScreenCapturer.Result.Made -> listOf(PixelFrames.event(result.frame, l.bitmap.width, l.bitmap.height, l.scale)).also { scale = l.scale }
      ScreenCapturer.Result.Unchanged -> emptyList()
      ScreenCapturer.Result.Failed -> throw ReplayFormatError(ReplayFormatError.Kind.ENCODING_FAILED)
    }
  }

  /** The last masked frame again, whole, at [t]: the screen as it was when the process died. */
  override fun atCrash(t: EpochMillis): List<ReplayEvent> {
    if (scale <= 0) return emptyList()
    val (frame, width, height) = capturer.lastFrame(t) ?: return emptyList()
    return listOf(PixelFrames.event(frame, width, height, scale))
  }
}
