package dev.ouo.sdk

import android.os.StrictMode
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.filters.SdkSuppress
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/** A class of its own: Android 9 (API 28) brought the listener, and an older one cannot load a class that names it. */
@RunWith(AndroidJUnit4::class)
@SdkSuppress(minSdkVersion = 28)
class StrictModeTest {
  private val b = Backend()

  @After
  fun stop() {
    shutdown()
    b.server.shutdown()
  }

  @Test
  fun noStrictModeViolationIsOurs() {
    val violations = CopyOnWriteArrayList<Throwable>()
    val listener = java.util.concurrent.Executor { it.run() }
    var thread: StrictMode.ThreadPolicy? = null
    val vm = StrictMode.getVmPolicy()
    onMain {
      thread = StrictMode.getThreadPolicy()
      StrictMode.setThreadPolicy(StrictMode.ThreadPolicy.Builder().detectAll().penaltyListener(listener) { violations.add(it) }.build())
    }
    StrictMode.setVmPolicy(StrictMode.VmPolicy.Builder().detectActivityLeaks().detectLeakedClosableObjects().detectLeakedRegistrationObjects().detectUntaggedSockets().penaltyListener(listener) { violations.add(it) }.build())
    try {
      onMain { assertTrue(Ouo.start(app, config(b) { replaySampleRate = 1.0 })) }
      val a = launch<FirstActivity>()
      tap(a.button)
      onMain {
        Ouo.addEvent("x")
        Ouo.captureError(IllegalStateException())
        Ouo.setUser("u")
        Ouo.setConsent(true)
        Ouo.feedback("f", screenshot = true)
      }
      Thread.sleep(2_500)
      finish(a)
      onMain { Ouo.shutdown() }
      // The detector works: the test's own read on the main thread is seen.
      onMain { File(app.applicationInfo.dataDir, "control").exists() }
      shutdown()
      Runtime.getRuntime().gc()
      Thread.sleep(500)
    } finally {
      onMain { StrictMode.setThreadPolicy(thread) }
      StrictMode.setVmPolicy(vm)
    }
    // Whoever made the call that Android objects to: the test calls the SDK, so both are on the stack.
    fun Throwable.caller() = stackTrace.firstOrNull { it.className.startsWith("dev.ouo.") }?.className.orEmpty()
    val tests = listOf("StrictModeTest", "Host", "Backend", "FirstActivity").map { "dev.ouo.sdk.$it" }
    val (theirs, ours) = violations.filter { it.caller().isNotEmpty() }.partition { v -> tests.any { v.caller().startsWith(it) } }
    assertTrue("the control: ${theirs.map { it.caller() }}", theirs.any { it.caller().startsWith("dev.ouo.sdk.StrictModeTest") })
    assertEquals(ours.joinToString("\n") { it.stackTraceToString() }, 0, ours.size)
  }
}
