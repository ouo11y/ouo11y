package dev.ouo.sdk

import android.app.Activity
import android.app.Dialog
import android.graphics.Color
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.Choreographer
import android.view.View
import android.view.ViewTreeObserver
import android.widget.FrameLayout
import android.widget.ProgressBar
import android.widget.TextView
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.graphics.Color as ComposeColor
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.unit.sp
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import dev.ouo.replay.OuoReplay
import dev.ouo.replay.ReplayLab
import dev.ouo.sdk.compose.ComposeActivity
import dev.ouo.sdk.compose.ComposeIntegration
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Text that leaves a screen with a spinner. The RenderThread draws the spinner without the app, and
 * when it did so before the app's frame of the same vsync, that frame is on the surface only at a
 * later one: a copy in between still shows the text, where the view tree has it no more. The change
 * is made late in a frame, and a capture asked for right after its draw. About 1 in 20 of them
 * showed the text before the recorder waited for the frame.
 */
@RunWith(AndroidJUnit4::class)
class LeavingTextTest {
  private val main = Handler(Looper.getMainLooper())

  @After fun stop() = OuoReplay.stop()

  private fun commitCallback(on: Boolean) =
    Class.forName("dev.ouo.replay.ReplayRecorder").getDeclaredField("commitCallback").apply { isAccessible = true }.setBoolean(null, on)

  private lateinit var stage: FrameLayout

  /** A text that stays, so there is always a mask, a spinner, and [leaving] above them. */
  private fun show(a: Activity, leaving: View) {
    stage = FrameLayout(a).apply { addView(leaving, FrameLayout.LayoutParams(-2, -2)) }
    a.setContentView(FrameLayout(a).apply {
      setBackgroundColor(Color.BLUE)
      addView(stage, FrameLayout.LayoutParams(-1, 900).apply { topMargin = 60 })
      addView(text(a), FrameLayout.LayoutParams(-2, -2).apply { topMargin = 1000 })
      addView(ProgressBar(a), FrameLayout.LayoutParams(200, 200).apply { topMargin = 1300 })
    })
  }

  private fun text(a: Activity) = TextView(a).apply { text = ReplayLab.BLOCKS; textSize = 32f; setTextColor(ReplayLab.SECRET) }

  private val recorder: Any get() = OuoReplay::class.java.getDeclaredField("recorder").apply { isAccessible = true }.get(OuoReplay)!!

  /** Until no capture runs: a loaded emulator may take long for one. */
  private fun awaitCaptured() {
    val inFlight = recorder.javaClass.getDeclaredField("inFlight").apply { isAccessible = true }
    val end = System.nanoTime() + 5_000_000_000
    var busy = true
    while (busy && System.nanoTime() < end) {
      Thread.sleep(20)
      onMain { busy = inFlight.getBoolean(recorder) }
    }
  }

  /** A capture now, whatever the pacer thinks. */
  private fun capture() {
    OuoReplay.frameForFeedback()
    recorder.javaClass.getDeclaredMethod("captureIfDue").apply { isAccessible = true }.invoke(recorder)
  }

  /**
   * [test] on an activity that is on screen. On Android 7 the main thread draws the spinner: it is
   * never idle, and the scenario waits for that to close. So the spinner goes first, pass or fail.
   */
  private fun onScreen(test: (Activity) -> Unit) {
    ComposeIntegration.install()
    ActivityScenario.launch(ComposeActivity::class.java).use { s ->
      lateinit var a: Activity
      s.onActivity { a = it; it.setContentView(View(it)) }
      try {
        ReplayLab.awaitShown(a)
        test(a)
      } finally {
        onMain { a.setContentView(View(a)) }
      }
    }
  }

  private fun afterDraw(root: View, then: () -> Unit) {
    val o = root.viewTreeObserver
    lateinit var l: ViewTreeObserver.OnDrawListener
    var once = false
    l = ViewTreeObserver.OnDrawListener {
      if (once) return@OnDrawListener
      once = true
      main.postAtFrontOfQueue(then)
      main.post { if (o.isAlive) o.removeOnDrawListener(l) }
    }
    o.addOnDrawListener(l)
  }

  private fun leaves(tries: Int, make: (Activity) -> View, beforeDraw: Boolean = false, leave: () -> Unit) {
    onScreen { a ->
      val lab = ReplayLab { it.copy(frameInterval = 60.0) }
      lab.start(a)
      Thread.sleep(500)
      repeat(tries) { n ->
        onMain { show(a, make(a)) }
        Thread.sleep(250)
        awaitCaptured()
        val asked = CountDownLatch(1)
        main.post {
          Choreographer.getInstance().postFrameCallback {
            Thread.sleep(n % 25L)
            leave()
            if (beforeDraw) { capture(); asked.countDown() } else afterDraw(a.window.decorView) { capture(); asked.countDown() }
          }
        }
        assertTrue("no draw", asked.await(20, TimeUnit.SECONDS))
        awaitCaptured()
      }
      lab.flush()
      var frames = 0
      var readable = 0
      for (shot in lab.decoded()) { frames++; if (ReplayLab.count(shot, ReplayLab.SECRET) > 0) readable++ }
      Log.i("ouo", "leaving text: $tries captures asked for, $frames frames, $readable readable")
      assertTrue("$frames frames of $tries: a spinner must not stop replay", frames >= tries / 2)
      assertEquals("readable of $frames frames", 0, readable)
    }
  }

  @Test fun aRemovedTextIsNeverReadable() = leaves(120, ::text) { stage.removeAllViews() }

  /** The way of Android 8 and 9, which runs on every later version too. */
  @Test fun aRemovedTextIsNeverReadableWithoutTheCommitCallback() {
    commitCallback(false)
    try {
      leaves(120, ::text) { stage.removeAllViews() }
    } finally {
      commitCallback(Build.VERSION.SDK_INT >= 29)
    }
  }

  /** The tree has changed and is not drawn yet: the surface shows the text for certain. */
  @Test fun aTextRemovedInTheSamePassIsNeverReadable() = leaves(20, ::text, beforeDraw = true) { stage.removeAllViews() }

  /** The window under it draws nothing for that: the capture asks for a draw itself. */
  @Test fun aDismissedDialogIsNeverReadable() {
    lateinit var dialog: Dialog
    leaves(60, { a -> dialog = Dialog(a).apply { setContentView(text(a)); show() }; View(a) }, beforeDraw = true) { dialog.dismiss() }
  }

  @Test fun aRemovedComposeTextIsNeverReadable() {
    val shown = mutableStateOf(true)
    leaves(120, { a ->
      shown.value = true
      ComposeView(a).apply { setContent { if (shown.value) Text(ReplayLab.BLOCKS, color = ComposeColor.Magenta, fontSize = 32.sp) } }
    }) { shown.value = false }
  }

  /**
   * At the recorder's own pace, one frame a second. The RenderThread draws the first spinner without
   * the app, so something else has to change there; Compose draws the second one in every frame.
   */
  @Test fun aScreenWithASpinnerGetsItsFrames() = getsFrames { a ->
    View(a).apply {
      minimumWidth = 200
      minimumHeight = 200
      var n = 0
      post(object : Runnable {
        override fun run() {
          setBackgroundColor(intArrayOf(Color.RED, Color.GREEN, Color.YELLOW, Color.CYAN, Color.WHITE)[n++ % 5])
          if (isAttachedToWindow) postDelayed(this, 300)
        }
      })
    }
  }

  @Test fun aScreenWithAComposeSpinnerGetsItsFrames() = getsFrames { a -> ComposeView(a).apply { setContent { CircularProgressIndicator() } } }

  private fun getsFrames(make: (Activity) -> View) {
    onScreen { a ->
      onMain { show(a, make(a)) }
      Thread.sleep(1000)
      val lab = ReplayLab { it.copy(frameInterval = 1.0) }
      lab.start(a)
      Thread.sleep(20_000)
      lab.flush()
      val frames = lab.decoded().count()
      Log.i("ouo", "endless spinner: $frames frames in 20 s")
      // More time for a loaded emulator, not fewer frames.
      lab.await { lab.decoded().count() >= 15 }
      assertTrue("$frames frames in 20 s, ${lab.decoded().count()} at the end", lab.decoded().count() >= 15)
    }
  }
}
