package dev.ouo.replay

import android.app.Activity
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.animation.Animation
import android.view.animation.TranslateAnimation
import android.view.animation.AlphaAnimation
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import dev.ouo.replay.ReplayLab.Companion.assertHidden
import org.junit.After
import org.junit.Test
import org.junit.runner.RunWith

/** What Android draws elsewhere than the layout says, or draws by itself, stays covered. */
@RunWith(AndroidJUnit4::class)
class MovedViewsTest {
  private val ins = InstrumentationRegistry.getInstrumentation()
  @After fun stop() = OuoReplay.stop()

  private fun own() = ReplayLab { it.copy(coverOwnDrawing = true) }

  private fun screen(block: (LabActivity) -> Unit) = ActivityScenario.launch(LabActivity::class.java).use { s ->
    var a: LabActivity? = null
    s.onActivity { a = it }
    ReplayLab.awaitShown(a!!)
    block(a!!)
  }

  /** A fragment's `slide_in`: the view is drawn where its Animation says, not where its layout is. */
  @Test fun viewAnimation() = screen { a ->
    val lab = ReplayLab()
    lab.start(a)
    ins.runOnMainSync {
      val t = a.secret()
      a.root.addView(t, FrameLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT))
      t.startAnimation(TranslateAnimation(0f, 0f, 0f, 1200f).apply { duration = 5_000 })
    }
    Thread.sleep(5_500)
    assertHidden(lab.finish())
  }

  /** Faded out the old way: gone at once, drawn until the animation ends. */
  @Test fun goneButFading() = screen { a ->
    val t = a.secret()
    ins.runOnMainSync { a.root.addView(t, FrameLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT)) }
    val lab = ReplayLab()
    lab.start(a)
    Thread.sleep(600)
    ins.runOnMainSync {
      t.startAnimation(AlphaAnimation(1f, 0.8f).apply { duration = 4_000 })
      t.visibility = View.GONE
    }
    Thread.sleep(4_500)
    assertHidden(lab.finish())
  }

  /** A removed view that animates out is drawn by its old parent, which no longer lists it. */
  @Test fun disappearingChild() = screen { a ->
    val t = a.secret()
    ins.runOnMainSync { a.root.addView(t, FrameLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT)) }
    val lab = ReplayLab()
    lab.start(a)
    Thread.sleep(600)
    ins.runOnMainSync {
      t.startAnimation(AlphaAnimation(1f, 0.8f).apply { duration = 4_000 })
      a.root.removeView(t)
    }
    Thread.sleep(4_500)
    assertHidden(lab.finish())
  }

  /** android.transition and androidx.transition put a leaving view in the overlay. */
  @Test fun overlayView() = screen { a ->
    val t = a.secret()
    ins.runOnMainSync { a.root.addView(t, FrameLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT)) }
    val lab = ReplayLab()
    lab.start(a)
    Thread.sleep(600)
    ins.runOnMainSync { a.root.overlay.add(t) }
    Thread.sleep(1_000)
    assertHidden(lab.finish())
  }

  /** Android 12 stretches a list pulled past its end. */
  @Test fun overscrollStretch() = screen { a ->
    lateinit var scroll: ScrollView
    ins.runOnMainSync {
      scroll = ScrollView(a)
      scroll.addView(LinearLayout(a).apply {
        orientation = LinearLayout.VERTICAL
        repeat(60) { addView(a.secret(), LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = 60 }) }
      })
      a.root.addView(scroll)
    }
    val lab = ReplayLab()
    lab.start(a)
    val t0 = SystemClock.uptimeMillis()
    var y = 500f
    ins.sendPointerSync(MotionEvent.obtain(t0, t0, MotionEvent.ACTION_DOWN, 500f, y, 0))
    repeat(60) { y += 18f; ins.sendPointerSync(MotionEvent.obtain(t0, SystemClock.uptimeMillis(), MotionEvent.ACTION_MOVE, 500f, y, 0)); Thread.sleep(16) }
    repeat(20) { y += 0.6f; ins.sendPointerSync(MotionEvent.obtain(t0, SystemClock.uptimeMillis(), MotionEvent.ACTION_MOVE, 500f, y, 0)); Thread.sleep(150) }
    ins.sendPointerSync(MotionEvent.obtain(t0, SystemClock.uptimeMillis(), MotionEvent.ACTION_UP, 500f, y, 0))
    Thread.sleep(500)
    assertHidden(lab.finish())
  }

  private class Balance(c: Activity) : View(c) {
    private val p = Paint().apply { color = ReplayLab.SECRET; textSize = 90f }
    override fun onDraw(canvas: Canvas) = canvas.drawText(ReplayLab.BLOCKS, 0f, 100f, p)
  }

  /** "If the SDK cannot tell what a region shows, it covers it." */
  @Test fun customViewThatDrawsText() = screen { a ->
    ins.runOnMainSync { a.root.addView(Balance(a), FrameLayout.LayoutParams(700, 200)) }
    assertHidden(own().record(a, 800))
  }

  /** A date of birth on a spinner. The wheel draws its text itself. */
  @Test fun numberPicker() = screen { a ->
    ins.runOnMainSync {
      a.root.addView(android.widget.NumberPicker(a).apply {
        minValue = 0; maxValue = 2; displayedValues = arrayOf(ReplayLab.BLOCKS, ReplayLab.BLOCKS, ReplayLab.BLOCKS)
        if (android.os.Build.VERSION.SDK_INT >= 29) { textColor = ReplayLab.SECRET; textSize = 80f }
      }, FrameLayout.LayoutParams(700, 700))
    }
    assertHidden(ReplayLab().record(a, 800))
  }

  /** The rows a list recycles stay attached without being drawn: they must not cover the list. */
  @Test fun aScrolledListIsNotCovered() = screen { a ->
    lateinit var list: android.widget.ListView
    ins.runOnMainSync {
      list = android.widget.ListView(a)
      list.adapter = object : android.widget.BaseAdapter() {
        override fun getCount() = 200

        override fun getItem(i: Int) = i

        override fun getItemId(i: Int) = i.toLong()

        override fun getView(i: Int, old: View?, parent: android.view.ViewGroup): View = old ?: LinearLayout(a).apply {
          addView(a.secret())
          addView(View(a).apply { setBackgroundColor(Color.GREEN) }, 150, 150)
        }
      }
      a.root.addView(list, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
    }
    val lab = ReplayLab()
    lab.start(a)
    Thread.sleep(600)
    repeat(4) {
      ins.runOnMainSync { list.scrollListBy(1_500) }
      Thread.sleep(400)
    }
    val shots = lab.finish(ReplayLab.showing(Color.GREEN))
    assertHidden(shots)
    ReplayLab.assertSeen(shots, Color.GREEN, "the list")
  }

  /** Gone sooner than two walks are apart. */
  @Test fun leavesBeforeItWasEverSeen() = screen { a ->
    val lab = ReplayLab()
    lab.start(a)
    Thread.sleep(600)
    // Laid out and shown for a frame or two, less than the time between two walks.
    val t = a.secret()
    ins.runOnMainSync { a.root.addView(t, FrameLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT)) }
    Thread.sleep(50)
    ins.runOnMainSync {
      check(t.width > 0)
      t.startAnimation(AlphaAnimation(1f, 0.8f).apply { duration = 3_000 })
      a.root.removeView(t)
    }
    Thread.sleep(3_500)
    assertHidden(lab.finish())
  }

  /** A finger that holds a pulled list still sends no events, and the list stays stretched. */
  @Test fun overscrollHeldStill() = screen { a ->
    ins.runOnMainSync {
      a.root.addView(ScrollView(a).apply {
        addView(LinearLayout(a).apply {
          orientation = LinearLayout.VERTICAL
          repeat(60) { addView(a.secret(), LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = 60 }) }
        })
      })
      // Something on the screen changes, so frames keep coming.
      a.root.addView(android.widget.ProgressBar(a), FrameLayout.LayoutParams(80, 80))
    }
    val lab = ReplayLab()
    lab.start(a)
    val t0 = SystemClock.uptimeMillis()
    var y = 400f
    ins.sendPointerSync(MotionEvent.obtain(t0, t0, MotionEvent.ACTION_DOWN, 500f, y, 0))
    repeat(60) { y += 20f; ins.sendPointerSync(MotionEvent.obtain(t0, SystemClock.uptimeMillis(), MotionEvent.ACTION_MOVE, 500f, y, 0)); Thread.sleep(16) }
    Thread.sleep(8_000)
    ins.sendPointerSync(MotionEvent.obtain(t0, SystemClock.uptimeMillis(), MotionEvent.ACTION_UP, 500f, y, 0))
    val shots = lab.finish()
    // A progress bar that turns keeps Android 7 from ever being idle, and the activity from closing.
    ins.runOnMainSync { a.root.removeAllViews() }
    assertHidden(shots)
  }
}
