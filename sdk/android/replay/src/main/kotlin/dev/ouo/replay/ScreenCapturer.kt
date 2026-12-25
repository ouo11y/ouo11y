package dev.ouo.replay

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.os.Build
import android.os.Handler
import android.view.PixelCopy
import dev.ouo.replay.core.Box
import dev.ouo.replay.core.Frame
import dev.ouo.replay.core.FrameReason
import dev.ouo.replay.core.Patch
import dev.ouo.replay.core.PixelFrames
import dev.ouo.replay.core.TileDiffer
import java.io.ByteArrayOutputStream
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * Copies a window into an RGB_565 bitmap at the frame size and turns it into a frame.
 *
 * - [copy] (main thread): `PixelCopy` (a `Window` from Android 8, a popup's root view from Android
 *   14): the GPU reads the window's surface and scales it into the bitmap, so the main thread only
 *   issues the request. RGB_565 is half the memory and half the bytes to hash of ARGB_8888. Before
 *   that the view tree is drawn into the bitmap in software.
 * - [flatten] (compose thread): the masks of each window, and the windows above drawn over the frame.
 * - [compose] (compose thread): paints the masks black, hashes the 64 px tiles against the last
 *   frame sent and encodes a full JPEG or one JPEG per changed rectangle (ADR-0014).
 */
internal class ScreenCapturer(maxLongestSide: Int, jpegQuality: Int) {
  // `Bitmap.compress` throws on a quality outside 0..100 (on the compose thread, which crashed the app).
  private val jpegQuality = PixelFrames.jpegQuality(jpegQuality)
  private val maxLongestSide = maxLongestSide.coerceIn(64, 4096)

  private var bitmap: Bitmap? = null
  private var pixels = ByteArray(0)

  /** Size of the masked frame [pixels] holds; 0 while it holds none. */
  private var pixelsWidth = 0
  private var pixelsHeight = 0
  private val black = Paint().apply { color = 0xFF000000.toInt() }
  private val smooth = Paint(Paint.FILTER_BITMAP_FLAG)

  /** Frame pixels per window pixel for a window of [w] x [h]. */
  fun scale(w: Int, h: Int): Float = minOf(1f, maxLongestSide.toFloat() / max(w, h))

  /** The bitmap a copy of a [w] x [h] window lands in, reused while the size stays. */
  fun bitmapFor(w: Int, h: Int): Bitmap {
    val s = scale(w, h)
    val fw = max(1, (w * s).roundToInt())
    val fh = max(1, (h * s).roundToInt())
    bitmap?.let { if (it.width == fw && it.height == fh) return it }
    bitmap?.recycle()
    return Bitmap.createBitmap(fw, fh, Bitmap.Config.RGB_565).also { bitmap = it }
  }

  /** The next frame gets a bitmap of its own: the last one may still be written to. */
  fun forgetBitmap() {
    bitmap = null
  }

  /** A bitmap for a window above the frame's, at the frame's [scale]. It keeps its transparency. */
  fun layerBitmap(w: Int, h: Int, scale: Float): Bitmap =
    Bitmap.createBitmap(max(1, (w * scale).roundToInt()), max(1, (h * scale).roundToInt()), Bitmap.Config.ARGB_8888)

  /** Copies [target] into [dest]; [done] runs on [handler] with whether it worked. */
  fun copy(target: WindowSpy.Target, dest: Bitmap, handler: Handler, done: (Boolean) -> Unit) {
    val window = target.window
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && window != null) {
      try {
        PixelCopy.request(window, dest, { result -> done(result == PixelCopy.SUCCESS) }, handler)
        return
      } catch (e: IllegalArgumentException) {
        // The window has no surface yet (being created or torn down): drop this frame.
        handler.post { done(false) }
        return
      }
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      try {
        val request = PixelCopy.Request.Builder.ofWindow(target.root).setDestinationBitmap(dest).build()
        PixelCopy.request(request, { handler.post(it) }) { result -> done(result.status == PixelCopy.SUCCESS) }
      } catch (e: IllegalArgumentException) {
        handler.post { done(false) }
      }
      return
    }
    val ok = runCatching {
      dest.eraseColor(0)
      val canvas = Canvas(dest)
      canvas.scale(dest.width.toFloat() / target.root.width, dest.height.toFloat() / target.root.height)
      target.root.draw(canvas)
    }.isSuccess
    handler.post { done(ok) }
  }

  sealed class Result {
    class Made(val frame: Frame) : Result()

    object Unchanged : Result()

    object Failed : Result()
  }

  /** Masks, diffs and encodes [bmp]. [rects] are in window pixels; [scale] is frame per window pixel. */
  fun compose(bmp: Bitmap, rects: List<Box>, scale: Float, differ: TileDiffer, forceFull: Boolean, ts: Long, reason: FrameReason): Result {
    paintMasks(bmp, rects, scale)
    val size = bmp.rowBytes * bmp.height
    if (pixels.size != size) pixels = ByteArray(size)
    pixelsWidth = 0
    bmp.copyPixelsToBuffer(java.nio.ByteBuffer.wrap(pixels))
    pixelsWidth = bmp.width
    pixelsHeight = bmp.height
    val frame = when (val d = differ.diff(pixels, bmp.width, bmp.height, bmp.rowBytes, 2, forceFull)) {
      TileDiffer.Decision.Unchanged -> return Result.Unchanged
      TileDiffer.Decision.Full -> Frame.full(ts, jpeg(bmp) ?: return Result.Failed, reason)
      is TileDiffer.Decision.Patches -> {
        val patches = d.rects.map { r ->
          val tile = Bitmap.createBitmap(bmp, r.x, r.y, r.w, r.h)
          val bytes = jpeg(tile)
          if (tile !== bmp) tile.recycle()
          Patch(r, bytes ?: return Result.Failed)
        }
        Frame.patches(ts, patches, reason)
      }
    }
    differ.commit()
    return Result.Made(frame)
  }

  /** The last frame [compose] saw, masked, as a full image at [ts], with its size; null when there is none. Compose thread, or under the same lock. */
  fun lastFrame(ts: Long): Triple<Frame, Int, Int>? {
    if (pixelsWidth <= 0) return null
    val bmp = Bitmap.createBitmap(pixelsWidth, pixelsHeight, Bitmap.Config.RGB_565)
    try {
      if (bmp.rowBytes * bmp.height != pixels.size) return null
      bmp.copyPixelsFromBuffer(java.nio.ByteBuffer.wrap(pixels))
      return Triple(Frame.full(ts, jpeg(bmp) ?: return null, FrameReason.TIMER), bmp.width, bmp.height)
    } finally {
      bmp.recycle()
    }
  }

  /**
   * Makes the bitmap of [look] what the screen showed, masked: the masks of the frame's window, then
   * every window above it, each with its own masks painted on its own copy first, so that a mask
   * under a dialog does not hide the dialog. A window without a copy is a black rectangle.
   */
  fun flatten(look: PixelLook) {
    paintMasks(look.bitmap, look.rects, look.windowScale, look.windowScaleY)
    if (look.layers.isEmpty()) return
    val canvas = Canvas(look.bitmap)
    val sx = look.windowScale
    val sy = look.windowScaleY
    for (layer in look.layers) {
      val at = RectF(layer.at.left * sx, layer.at.top * sy, layer.at.right * sx, layer.at.bottom * sy)
      val bmp = layer.bitmap
      if (bmp == null) {
        canvas.drawRect(floor(at.left), floor(at.top), ceil(at.right), ceil(at.bottom), black)
        continue
      }
      paintMasks(bmp, layer.rects, layer.scale, layer.scaleY)
      canvas.drawBitmap(bmp, null, at, smooth)
    }
  }

  /**
   * Paints [rects] (window pixels) black on [bmp] at [scale] frame pixels per window pixel across and [scaleY] down. Every
   * pixel recorder masks with this, so `pixel/frames` and `pixel/video` hide the same pixels.
   * Outwards to whole pixels: what is masked shows in every frame pixel it touches.
   */
  fun paintMasks(bmp: Bitmap, rects: List<Box>, scale: Float, scaleY: Float = scale) {
    if (rects.isEmpty()) return
    val canvas = Canvas(bmp)
    for (r in rects) canvas.drawRect(floor(r.left * scale), floor(r.top * scaleY), ceil(r.right * scale), ceil(r.bottom * scaleY), black)
  }

  private fun jpeg(bmp: Bitmap): ByteArray? {
    val out = ByteArrayOutputStream(64 * 1024)
    return if (bmp.compress(Bitmap.CompressFormat.JPEG, jpegQuality, out)) out.toByteArray() else null
  }
}
