package dev.ouo.replay

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.util.Base64
import androidx.test.platform.app.InstrumentationRegistry
import dev.ouo.replay.core.HttpAnswer
import dev.ouo.replay.core.HttpRequest
import dev.ouo.replay.core.ReplayMode
import dev.ouo.replay.core.ReplayOTLPOptions
import dev.ouo.replay.core.ReplayRecorderMode
import dev.ouo.replay.core.ReplayScope
import dev.ouo.replay.core.Transport
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.zip.GZIPInputStream
import org.json.JSONObject
import org.junit.Assert.assertTrue

/**
 * Runs the real recorder against a transport that keeps what it is given, and decodes the frames as
 * a player would. Shared by the instrumented tests of this module and of the SDK (its Compose
 * masks). What must never be seen is drawn in [SECRET], so a leak is a pixel of that colour in any
 * frame, wherever it is.
 */
class ReplayLab(recorder: ReplayRecorderMode = ReplayRecorderMode.PIXEL_FRAMES, configure: (OuoReplayConfig) -> OuoReplayConfig = { it }) {
  class Shot(val t: Long, val image: Bitmap)

  val context: Context = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext
  val directory = File(context.cacheDir, "replay-lab-${System.nanoTime()}")
  val requests = CopyOnWriteArrayList<ByteArray>()
  private val transport = object : Transport {
    override fun send(request: HttpRequest): HttpAnswer {
      requests.add(request.body)
      return HttpAnswer(200)
    }
  }
  private val config = configure(
    OuoReplayConfig(
      "p", "t", { "0123456789abcdef0123456789abcdef" },
      otlp = ReplayOTLPOptions("http://collector.test/v1/logs", ReplayScope(listOf("service.name" to "test"), "1.0.0", ""), cadence = ReplayMode.SESSION, recorder = recorder),
      frameInterval = 0.2,
      jpegQuality = 90,
      directory = directory,
      debug = true,
      transport = transport,
    )
  )

  fun start(activity: android.app.Activity) = OuoReplay.start(context, config, activity)

  /** Records [activity] for [ms] at least, and on until the frames are what [until] waits for (a slow emulator may need long for one). */
  fun record(activity: android.app.Activity, ms: Long, until: (List<Shot>) -> Boolean = { it.isNotEmpty() }): List<Shot> {
    start(activity)
    Thread.sleep(ms)
    return finish(until)
  }

  fun finish(until: (List<Shot>) -> Boolean = { it.isNotEmpty() }): List<Shot> {
    await { until(shots()) }
    OuoReplay.stop()
    return shots()
  }

  /** Sends what is recorded until [done], for 60 s at most. The caller asserts. */
  fun await(done: () -> Boolean) {
    val end = System.nanoTime() + 60_000_000_000
    flush()
    while (!done() && System.nanoTime() < end) {
      Thread.sleep(500)
      flush()
    }
  }

  fun flush() {
    val done = CountDownLatch(1)
    OuoReplay.flush { done.countDown() }
    assertTrue("flushed", done.await(20, TimeUnit.SECONDS))
  }

  /** The gzip body inside each request, as lines of JSON. */
  fun lines(): List<JSONObject> = requests.mapNotNull(::gunzip).flatMap { it.trim().lines() }.map(::JSONObject)

  fun shots(): List<Shot> = decoded().toList()

  /** One at a time: a long recording has too many frames to hold. */
  fun decoded(): Sequence<Shot> = sequence {
    var screen: Bitmap? = null
    for (e in lines().filter { it.optString("type") == "frame" || it.optString("type") == "patch" }.sortedBy { it.getLong("t") }) {
      if (e.getString("type") == "frame") {
        screen = decode(e.getString("jpeg")).copy(Bitmap.Config.ARGB_8888, true)
      } else {
        val next = (screen ?: continue).copy(Bitmap.Config.ARGB_8888, true)
        val patches = e.getJSONArray("patches")
        for (i in 0 until patches.length()) {
          val p = patches.getJSONObject(i)
          Canvas(next).drawBitmap(decode(p.getString("jpeg")), p.getInt("x").toFloat(), p.getInt("y").toFloat(), null)
        }
        screen = next
      }
      yield(Shot(e.getLong("t"), screen))
    }
  }

  private fun decode(jpeg: String): Bitmap = Base64.decode(jpeg, Base64.DEFAULT).let { BitmapFactory.decodeByteArray(it, 0, it.size) }

  private fun gunzip(request: ByteArray): String? {
    for (i in 0 until request.size - 3) {
      if (request[i] == 0x1f.toByte() && request[i + 1] == 0x8b.toByte() && request[i + 2] == 8.toByte()) {
        return GZIPInputStream(request.inputStream(i, request.size - i)).readBytes().toString(Charsets.UTF_8)
      }
    }
    return null
  }

  companion object {
    /** Waits until [activity] is on screen: a launch may take seconds on a slow emulator. */
    fun awaitShown(activity: android.app.Activity) {
      val end = System.nanoTime() + 60_000_000_000
      var shown = false
      while (!shown && System.nanoTime() < end) {
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
          val root = WindowSpy.captureTarget(activity)?.root
          shown = root === activity.window.peekDecorView() && root != null && (!root.isLayoutRequested && !root.isDirty)
        }
        if (!shown) Thread.sleep(100)
      }
      assertTrue("the activity is not on screen", shown)
    }

    const val SECRET = Color.MAGENTA

    /** A line of solid blocks: no thin glyph the JPEG could wash out. */
    const val BLOCKS = "\u2588\u2588\u2588\u2588\u2588\u2588"

    private fun near(c: Int, color: Int) =
      kotlin.math.abs(Color.red(c) - Color.red(color)) < 70 && kotlin.math.abs(Color.green(c) - Color.green(color)) < 70 && kotlin.math.abs(Color.blue(c) - Color.blue(color)) < 70

    /** The frame a failure is about, for a person to look at. */
    private fun save(shot: Shot) {
      val f = File(InstrumentationRegistry.getInstrumentation().targetContext.getExternalFilesDir(null), "failed-${shot.t}.png")
      f.outputStream().use { shot.image.compress(Bitmap.CompressFormat.PNG, 100, it) }
      android.util.Log.w("ouo", "saved $f")
    }

    /** Pixels of [color] in the frame. */
    fun count(shot: Shot, color: Int): Int {
      val b = shot.image
      val px = IntArray(b.width * b.height)
      b.getPixels(px, 0, b.width, 0, 0, b.width, b.height)
      return px.count { near(it, color) }
    }

    /** For `until`: the last frame shows [color]. */
    fun showing(color: Int): (List<Shot>) -> Boolean = { it.isNotEmpty() && count(it.last(), color) > 50 }

    fun assertHidden(shots: List<Shot>) {
      assertTrue("no frame was taken", shots.isNotEmpty())
      android.util.Log.i("ouo", "checked ${shots.size} frames over ${shots.last().t - shots.first().t} ms")
      val worst = shots.maxOf { count(it, SECRET) }
      if (worst > 0) save(shots.maxBy { count(it, SECRET) })
      assertTrue("$worst pixels of a secret in a frame of ${shots.size}", worst == 0)
    }

    fun assertSeen(shots: List<Shot>, color: Int, what: String) {
      assertTrue("no frame was taken", shots.isNotEmpty())
      val n = count(shots.last(), color)
      if (n <= 50) save(shots.last())
      assertTrue("$what is not in the last of ${shots.size} frames ($n pixels)", n > 50)
    }
  }
}
