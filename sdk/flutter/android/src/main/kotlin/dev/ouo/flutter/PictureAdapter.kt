package dev.ouo.flutter

import android.graphics.Bitmap
import dev.ouo.replay.core.EpochMillis
import dev.ouo.replay.core.Frame
import dev.ouo.replay.core.FrameReason
import dev.ouo.replay.core.Patch
import dev.ouo.replay.core.PixelFrames
import dev.ouo.replay.core.PixelRect
import dev.ouo.replay.core.ReplayEvent
import dev.ouo.replay.core.ReplayFormatAdapter
import dev.ouo.replay.core.ReplayFormatError
import dev.ouo.replay.core.ReplayJSON
import dev.ouo.replay.core.ReplayLook
import dev.ouo.replay.core.TileDiffer
import dev.ouo.replay.core.base64
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer

/**
 * `ouo-frames/3` from a finished picture: what `PixelFormatAdapter` and `ScreenCapturer.compose` of
 * sdk/android do for a window copy (an RGB_565 bitmap still to be masked). The masks are painted by
 * Dart, so [masked] is a fact here. The stream calls it under its lock, on the replay thread.
 */
internal class PictureAdapter(private val jpeg: (Picture, PixelRect?) -> ByteArray? = JpegEncoder()::encode) : ReplayFormatAdapter {
  override val formatId: String = PixelFrames.FORMAT
  override val masked: Boolean = true
  private val differ = TileDiffer()

  override fun requestKeyframe() = differ.reset()

  override fun events(look: ReplayLook, t: EpochMillis): List<ReplayEvent> {
    val p = look as? Picture ?: throw ReplayFormatError(ReplayFormatError.Kind.WRONG_LOOK)
    // The bytes are compared as they came: an unchanged picture never becomes a bitmap.
    val event = when (val d = differ.diff(p.pixels, p.width, p.height, p.width * 4, 4, false)) {
      TileDiffer.Decision.Unchanged -> return emptyList()
      TileDiffer.Decision.Full -> full(p, t)
      is TileDiffer.Decision.Patches -> PixelFrames.event(Frame.patches(t, d.rects.map { Patch(it, encoded(p, it)) }, FrameReason.entries.firstOrNull { it.wire == p.reason } ?: FrameReason.TIMER), p.width, p.height, p.scale)
    }
    differ.commit()
    return listOf(event)
  }

  /** `PixelFrames.event` for a full image, with a reason its enum does not have. */
  private fun full(p: Picture, t: EpochMillis): ReplayEvent {
    val jpeg = base64(encoded(p, null))
    return ReplayEvent(t, true, "{\"t\":$t,\"type\":\"frame\",\"w\":${p.width},\"h\":${p.height},\"scale\":${ReplayJSON.number(p.scale)},\"reason\":\"${p.reason}\",\"jpeg\":\"$jpeg\"}")
  }

  private fun encoded(p: Picture, rect: PixelRect?): ByteArray =
    jpeg(p, rect) ?: throw ReplayFormatError(ReplayFormatError.Kind.ENCODING_FAILED)
}

/** JPEG quality 50, what the native recorders use. Keeps one bitmap and one copy of the last picture's pixels in it. */
internal class JpegEncoder {
  private var bitmap: Bitmap? = null
  private var held: Picture? = null

  fun encode(p: Picture, rect: PixelRect?): ByteArray? {
    val full = bitmapOf(p)
    if (rect == null) return jpeg(full)
    val tile = Bitmap.createBitmap(full, rect.x, rect.y, rect.w, rect.h)
    return try {
      jpeg(tile)
    } finally {
      if (tile !== full) tile.recycle()
    }
  }

  private fun bitmapOf(p: Picture): Bitmap {
    val b = bitmap?.takeIf { it.width == p.width && it.height == p.height }
      ?: Bitmap.createBitmap(p.width, p.height, Bitmap.Config.ARGB_8888).also {
        // The picture is opaque; a JPEG has no alpha.
        it.setHasAlpha(false)
        bitmap?.recycle()
        bitmap = it
        held = null
      }
    if (held !== p) {
      // ARGB_8888 is R, G, B, A in memory, premultiplied: Dart's layout.
      b.copyPixelsFromBuffer(ByteBuffer.wrap(p.pixels))
      held = p
    }
    return b
  }

  private fun jpeg(b: Bitmap): ByteArray? {
    val out = ByteArrayOutputStream(64 * 1024)
    return if (b.compress(Bitmap.CompressFormat.JPEG, 50, out)) out.toByteArray() else null
  }
}
