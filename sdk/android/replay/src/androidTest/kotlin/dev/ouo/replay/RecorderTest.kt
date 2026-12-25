package dev.ouo.replay

import android.app.Activity
import android.app.AlertDialog
import android.app.Dialog
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.Window
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.PopupWindow
import android.widget.ScrollView
import android.widget.TextView
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import dev.ouo.replay.ReplayLab.Companion.BLOCKS
import dev.ouo.replay.ReplayLab.Companion.SECRET
import dev.ouo.replay.ReplayLab.Companion.assertHidden
import dev.ouo.replay.ReplayLab.Companion.assertSeen
import dev.ouo.replay.ReplayLab.Companion.showing
import dev.ouo.replay.core.ReplayRecorderMode
import java.io.File
import java.lang.ref.WeakReference
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/** A blue screen; each test puts its own content on it. */
class LabActivity : Activity() {
  lateinit var root: FrameLayout

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    root = FrameLayout(this).apply { setBackgroundColor(Color.BLUE) }
    setContentView(root)
  }

  fun secret() = TextView(this).apply {
    text = BLOCKS
    textSize = 32f
    setTextColor(SECRET)
  }
}

/** The recorder end to end on a device: what the frames it queues show, a crash, and what it leaves behind. */
@RunWith(AndroidJUnit4::class)
class RecorderTest {
  private val instrumentation = InstrumentationRegistry.getInstrumentation()

  @After
  fun stop() = OuoReplay.stop()

  /** Any id of the app's own package. */
  private val TAG_ID = 0x7f0a0001

  private fun onMain(block: () -> Unit) = instrumentation.runOnMainSync(block)

  private fun <T> screen(block: (LabActivity) -> T): T =
    ActivityScenario.launch(LabActivity::class.java).use { s ->
      var a: LabActivity? = null
      s.onActivity { a = it }
      ReplayLab.awaitShown(a!!)
      block(a!!)
    }

  /** The detector works: an unmasked secret is seen, a masked one is not. */
  @Test
  fun aSecretIsSeenOnlyWhenUnmasked() = screen { a ->
    onMain { a.root.addView(a.secret()) }
    assertHidden(ReplayLab().record(a, 500))
    assertSeen(ReplayLab { it.copy(maskText = false) }.record(a, 500, showing(SECRET)), SECRET, "the unmasked text")
  }

  @Test
  fun aDialogIsInTheFrameWithItsOwnMasks() = screen { a ->
    val lab = ReplayLab()
    lab.start(a)
    Thread.sleep(700)
    var dialog: Dialog? = null
    onMain {
      dialog = Dialog(a).apply {
        setContentView(LinearLayout(a).apply {
          orientation = LinearLayout.VERTICAL
          setBackgroundColor(Color.GREEN)
          addView(a.secret())
          addView(View(a), LinearLayout.LayoutParams(400, 400))
        })
        show()
      }
    }
    Thread.sleep(2_500)
    val shots = lab.finish(showing(Color.GREEN))
    onMain { dialog!!.dismiss() }
    assertHidden(shots)
    assertSeen(shots, Color.GREEN, "the dialog")
  }

  @Test
  fun anAlertAndAPopupOverIt() = screen { a ->
    val lab = ReplayLab()
    lab.start(a)
    var popup: PopupWindow? = null
    var alert: AlertDialog? = null
    onMain {
      alert = AlertDialog.Builder(a).setView(a.secret()).setPositiveButton("ok", null).show()
      popup = PopupWindow(
        LinearLayout(a).apply {
          orientation = LinearLayout.VERTICAL
          setBackgroundColor(Color.GREEN)
          addView(a.secret())
          addView(View(a), LinearLayout.LayoutParams(300, 300))
        },
        WRAP_CONTENT, WRAP_CONTENT,
      ).apply { showAtLocation(a.root, 0, 50, 200) }
    }
    Thread.sleep(2_500)
    val shots = lab.finish(showing(Color.GREEN))
    onMain {
      popup!!.dismiss()
      alert!!.dismiss()
    }
    assertHidden(shots)
    assertSeen(shots, Color.GREEN, "the popup")
  }

  /** Popups that open, move and close while frames are taken. */
  @Test
  fun aMovingPopupNeverLeaks() = screen { a ->
    val lab = ReplayLab()
    lab.start(a)
    val main = Handler(Looper.getMainLooper())
    var on = true
    onMain {
      val p = PopupWindow(a.secret(), WRAP_CONTENT, WRAP_CONTENT).apply { showAtLocation(a.root, 0, 0, 100) }
      var y = 100
      main.post(object : Runnable {
        override fun run() {
          if (!on) return p.dismiss()
          y = 100 + (y + 37) % 900
          p.update(0, y, -1, -1)
          main.postDelayed(this, 90)
        }
      })
    }
    Thread.sleep(4_000)
    onMain { on = false }
    Thread.sleep(700)
    assertHidden(lab.finish())
  }

  @Test
  fun aScrollNeverLeaks() = screen { a ->
    lateinit var scroll: ScrollView
    onMain {
      scroll = ScrollView(a)
      scroll.addView(LinearLayout(a).apply {
        orientation = LinearLayout.VERTICAL
        repeat(120) { i -> addView(a.secret(), LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = 30 + i % 7 * 10 }) }
      })
      a.root.addView(scroll)
    }
    val lab = ReplayLab()
    lab.start(a)
    repeat(8) {
      onMain { scroll.fling(4_000) }
      Thread.sleep(500)
    }
    Thread.sleep(700)
    assertHidden(lab.finish())
  }

  /** A still screen sends nothing, but the one the user wrote feedback about is always there. */
  @Test
  fun aFeedbackFrameIsKeptWhenNothingChanged() = screen { a ->
    val lab = ReplayLab()
    lab.start(a)
    lab.await { lab.shots().isNotEmpty() }
    Thread.sleep(1_000)
    OuoReplay.frameForFeedback()
    lab.await { lab.lines().any { it.optString("reason") == "feedback" } }
    OuoReplay.stop()
    assertEquals("frame", lab.lines().single { it.optString("reason") == "feedback" }.getString("type"))
  }

  @Test
  fun aMaskUnderTheTagIdLeavesTheViewsOwnTagAlone() = screen { a ->
    onMain {
      a.root.addView(View(a).apply {
        setBackgroundColor(SECRET)
        tag = "the app's"
        setTag(TAG_ID, "ouo-mask")
      }, FrameLayout.LayoutParams(400, 400))
    }
    assertSeen(ReplayLab().record(a, 500, showing(SECRET)), SECRET, "a coloured view")
    assertHidden(ReplayLab { it.copy(maskTagId = TAG_ID) }.record(a, 500))
  }

  /** C8.3: on a still screen the last thing stored is the screen at the crash, and the main thread may be the one that crashes. */
  @Test
  fun aCrashOnTheMainThreadStoresTheScreenOfThatMoment() = screen { a ->
    // Video needs API 26.
    for (mode in if (Build.VERSION.SDK_INT < 26) listOf(ReplayRecorderMode.PIXEL_FRAMES) else listOf(ReplayRecorderMode.PIXEL_FRAMES, ReplayRecorderMode.PIXEL_VIDEO)) {
      val lab = ReplayLab(mode)
      lab.start(a)
      lab.await { lab.requests.isNotEmpty() }
      // Nothing draws from here on.
      Thread.sleep(4_000)
      var at = 0L
      var took = 0L
      var stored = false
      onMain {
        at = System.currentTimeMillis()
        // Longer than the default: the software encoder of a loaded emulator, not the code, is slow.
        stored = OuoReplay.crashed(10_000)
        took = System.currentTimeMillis() - at
        // On disk (or already sent) before the call returns.
        assertTrue("$mode stored", stored)
      }
      android.util.Log.i("ouo", "crash $mode took $took ms")
      lab.flush()
      val end = when (mode) {
        ReplayRecorderMode.PIXEL_VIDEO -> lab.requests.mapNotNull(::videoEnd).max()
        else -> lab.lines().maxOf { it.getLong("t") }
      }
      OuoReplay.stop()
      assertTrue("$mode ends ${at - end} ms before the crash", at - end in -1_000..1_500)
    }
  }

  private fun videoEnd(request: ByteArray): Long? =
    Regex("\"type\":\"video\",\"end\":(\\d+)").find(String(request, Charsets.ISO_8859_1))?.groupValues?.get(1)?.toLong()

  @Test
  fun aCrashOffTheMainThreadDoesNotWaitForABlockedMainThread() = screen { a ->
    val lab = ReplayLab()
    lab.start(a)
    lab.await { lab.requests.isNotEmpty() }
    val release = CountDownLatch(1)
    Handler(Looper.getMainLooper()).post { release.await(10, TimeUnit.SECONDS) }
    Thread.sleep(100)
    val from = System.nanoTime()
    val stored = OuoReplay.crashed(1_000)
    val took = (System.nanoTime() - from) / 1_000_000
    release.countDown()
    assertTrue("stored in $took ms", stored && took < 1_000)
  }

  @Test
  fun nothingOfADestroyedScreenIsKept() {
    var ref: WeakReference<Activity>? = null
    screen { a ->
      ref = WeakReference(a)
      ReplayLab().record(a, 1_000)
    }
    assertGone(ref!!)
    // While it records, too.
    screen { a ->
      ref = WeakReference(a)
      ReplayLab().start(a)
      Thread.sleep(1_000)
    }
    assertGone(ref!!)
  }

  private fun assertGone(ref: WeakReference<Activity>) {
    val until = System.currentTimeMillis() + 10_000
    while (ref.get() != null && System.currentTimeMillis() < until) {
      Runtime.getRuntime().gc()
      System.runFinalization()
      Thread.sleep(200)
    }
    assertNull("the activity is still held", ref.get())
  }

  @Test
  fun theWindowCallbackIsGivenBackOnlyWhenItIsStillOurs() = screen { a ->
    val own = a.window.callback
    ReplayLab().record(a, 800)
    Thread.sleep(200)
    assertSame("restored", own, a.window.callback)

    ReplayLab().start(a)
    Thread.sleep(800)
    var heard = 0
    val ours = a.window.callback
    assertFalse(ours === own)
    val theirs = object : Window.Callback by ours {
      override fun dispatchTouchEvent(event: MotionEvent?): Boolean {
        heard++
        return ours.dispatchTouchEvent(event)
      }
    }
    onMain { a.window.callback = theirs }
    OuoReplay.stop()
    Thread.sleep(300)
    assertSame("another SDK's wrapper stays", theirs, a.window.callback)
    // A second start does not add one more to the chain, and touches are recorded through the old one.
    val lab = ReplayLab()
    lab.start(a)
    Thread.sleep(800)
    assertSame(theirs, a.window.callback)
    onMain {
      val now = android.os.SystemClock.uptimeMillis()
      a.window.callback.dispatchTouchEvent(MotionEvent.obtain(now, now, MotionEvent.ACTION_DOWN, 40f, 60f, 0))
      a.window.callback.dispatchTouchEvent(MotionEvent.obtain(now, now + 10, MotionEvent.ACTION_UP, 40f, 60f, 0))
    }
    lab.finish()
    assertEquals(2, heard)
    assertEquals(2, lab.lines().count { it.has("phase") })
  }

  @Test
  fun theOldUploadPathsFilesAreDeleted() = screen { a ->
    val dir = OuoReplayConfig.directory(a)
    val outbox = File(dir, "outbox/held").apply { mkdirs() }
    File(outbox, "1.json.gz").writeText("x")
    File(dir, "open-chunk.jsonl").writeText("x")
    File(dir, "seq.json").writeText("{}")
    OuoReplay.legacyDeleted.set(false)
    ReplayLab().record(a, 800)
    assertEquals(emptyList<String>(), dir.list()!!.filter { it in setOf("outbox", "open-chunk.jsonl", "seq.json") })
  }

  /** The window list of a screen behind a full-screen dialog-themed activity and system overlays keeps its order. */
  @Test
  fun theFrameIsTheActivityAndThenWhatIsAboveIt() = screen { a ->
    var popup: PopupWindow? = null
    onMain { popup = PopupWindow(ColorDrawableView(a), 200, 200).apply { showAtLocation(a.root, 0, 0, 0) } }
    Thread.sleep(500)
    onMain {
      val targets = WindowSpy.targets(a)
      assertEquals(2, targets.size)
      assertSame(a.window.decorView, targets[0].root)
      assertSame(a.window, targets[0].window)
      assertNull(targets[1].window)
      popup!!.dismiss()
      assertEquals(1, WindowSpy.targets(a).size)
    }
  }

  private class ColorDrawableView(c: android.content.Context) : View(c) {
    init {
      background = ColorDrawable(Color.GREEN)
    }
  }
}
