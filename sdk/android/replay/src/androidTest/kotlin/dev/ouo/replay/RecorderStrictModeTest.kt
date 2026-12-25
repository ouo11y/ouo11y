package dev.ouo.replay

import android.os.StrictMode
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.filters.SdkSuppress
import androidx.test.platform.app.InstrumentationRegistry
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/** Its own class: the listener's argument is a class of API 28, and a test class that names it does not load below. */
@RunWith(AndroidJUnit4::class)
@SdkSuppress(minSdkVersion = 28)
class RecorderStrictModeTest {
  private fun onMain(block: () -> Unit) = InstrumentationRegistry.getInstrumentation().runOnMainSync(block)

  @Test
  fun nothingTouchesTheDiskOnTheMainThread() {
    ActivityScenario.launch(LabActivity::class.java).use { s ->
      var shown: LabActivity? = null
      s.onActivity { shown = it }
      ReplayLab.awaitShown(shown!!)
      check(shown!!)
    }
  }

  private fun check(a: LabActivity) {
    val violations = CopyOnWriteArrayList<String>()
    val executor = Executors.newSingleThreadExecutor()
    var before: StrictMode.ThreadPolicy? = null
    onMain {
      before = StrictMode.getThreadPolicy()
      StrictMode.setThreadPolicy(
        StrictMode.ThreadPolicy.Builder().detectDiskReads().detectDiskWrites().detectNetwork().penaltyListener(executor) { v ->
          val stack = v.stackTraceToString()
          if (stack.contains("dev.ouo.replay")) violations += stack
        }.build()
      )
    }
    val lab = ReplayLab()
    onMain { lab.start(a) }
    Thread.sleep(1_500)
    onMain {
      OuoReplay.screenDidChange()
      OuoReplay.setViewId("0123456789abcdef")
      OuoReplay.diagnostics()
      OuoReplay.pause()
      OuoReplay.resume()
      OuoReplay.sessionDidRotate("fedcba9876543210fedcba9876543210")
    }
    Thread.sleep(700)
    onMain { OuoReplay.stop() }
    Thread.sleep(500)
    onMain { StrictMode.setThreadPolicy(before) }
    executor.shutdown()
    assertTrue(executor.awaitTermination(5, TimeUnit.SECONDS))
    assertTrue(violations.joinToString("\n\n"), violations.isEmpty())
  }
}
