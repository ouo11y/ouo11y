package dev.ouo.sdk

import android.app.Activity
import android.view.Window
import androidx.test.ext.junit.runners.AndroidJUnit4
import dev.ouo.sdk.okhttp.ouo
import java.io.File
import java.lang.ref.WeakReference
import java.util.concurrent.CopyOnWriteArrayList
import okhttp3.OkHttpClient
import okhttp3.Request
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/** The golden rule: the app behaves as it does without the SDK, whatever happens inside it. */
@RunWith(AndroidJUnit4::class)
class HarmlessTest {
  private val b = Backend()
  private val folder = File(app.applicationInfo.dataDir, "no_backup/ouo")

  @Before
  fun clean() {
    shutdown()
    folder.deleteRecursively()
  }

  @After
  fun stop() {
    shutdown()
    folder.deleteRecursively()
    b.server.shutdown()
  }

  /** Everything an app does with the SDK, with the results it relies on. */
  private fun useTheApp() {
    val a = launch<FirstActivity>()
    tap(a.button)
    instrumentation.waitForIdleSync()
    assertEquals(1, a.clicks)
    val http = OkHttpClient.Builder().ouo().build()
    assertEquals("ok", http.newCall(Request.Builder().url(b.url + "/api/x").build()).execute().use { it.body!!.string() })
    assertEquals(5, Ouo.withSpan("w") { 5 })
    val e = IllegalStateException()
    assertSame(e, runCatching { Ouo.withSpan("w") { throw e } }.exceptionOrNull())
    Ouo.setUser("u", mapOf("a" to 1))
    Ouo.setAttributes(mapOf("a" to 1))
    Ouo.addEvent("x", mapOf("a" to Any()))
    Ouo.captureError(e)
    Ouo.log(OuoLogLevel.INFO, "x")
    Ouo.trackScreen("S")
    Ouo.trackTap("t")
    Ouo.feedback("f", screenshot = true)
    Ouo.startSpan("s").setAttribute("k", "v").setError("e").end()
    Ouo.startRequest("GET", b.url).also { it.headers() }.end(200)
    Ouo.replay.hideScreen()
    Ouo.replay.showScreen()
    Ouo.replay.pause()
    Ouo.replay.resume()
    Ouo.replay.capture()
    Ouo.restartSession()
    Ouo.recordActivity()
    Ouo.reportFullyDisplayed()
    val second = launch<SecondActivity>()
    finish(second)
    finish(a)
    flush()
  }

  @Test
  fun aFaultAtEverySeamChangesNothing() {
    // First the names of all seams, then a fault at each one alone, then at all of them.
    val seams = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()
    fun run(fault: (String) -> Unit) {
      assertTrue(Ouo.start(app, config(b) {
        replaySampleRate = 1.0
        selfDisableThreshold = 10_000
      }))
      Ouo.instance!!.guard.fault = fault
      useTheApp()
      shutdown()
    }
    run { seams.add(it) }
    assertTrue("seams: $seams", seams.size > 30)
    for (s in seams) run { if (it == s) throw IllegalStateException("injected at $it") }
    run { throw OutOfMemoryError("injected at $it") }
  }

  @Test
  fun itTurnsItselfOff() {
    assertTrue(Ouo.start(app, config(b) { selfDisableThreshold = 5 }))
    val handler = Thread.getDefaultUncaughtExceptionHandler()
    Ouo.instance!!.guard.fault = { throw IllegalStateException("injected") }
    repeat(6) { Ouo.addEvent("x") }
    assertFalse(Ouo.isRunning)
    eventually("hooks removed") { Thread.getDefaultUncaughtExceptionHandler() !== handler }
    useTheApp()
    // And it can be started again.
    assertTrue(Ouo.start(app, config(b)))
    assertTrue(Ouo.isRunning)
  }

  @Test
  fun aStartThatFailsHalfWayLeavesNothing() {
    val handler = Thread.getDefaultUncaughtExceptionHandler()
    // The last thing `start` installs fails, after the crash handler.
    val broken = object : android.app.Application() {
      init {
        attachBaseContext(app)
      }

      override fun getApplicationContext() = this

      override fun registerActivityLifecycleCallbacks(callback: ActivityLifecycleCallbacks?): Unit = throw IllegalStateException("injected")
    }
    assertFalse(Ouo.start(broken, config(b)))
    assertFalse(Ouo.isRunning)
    assertTrue(Thread.getDefaultUncaughtExceptionHandler() === handler)
    useTheApp()
    assertTrue(Ouo.start(app, config(b)))
    // `useTheApp` left the screen: in the background there is no session, and an event without one is dropped.
    val a = launch<FirstActivity>()
    assertNotNull(Ouo.sessionId)
    Ouo.addEvent("after")
    flush()
    assertTrue(b.records().any { it.name == "after" })
    finish(a)
  }

  @Test
  fun appHooksThatThrowAreTheAppsProblemOnly() {
    Ouo.start(app, config(b) {
      beforeSend = OuoBeforeSend { error("app") }
      urlSanitizer = OuoUrlSanitizer { error("app") }
      screenNamer = OuoScreenNamer { error("app") }
      selfDisableThreshold = 1
    })
    useTheApp()
    assertTrue(Ouo.isRunning)
    assertTrue(b.records().any { it.name == "x" })
  }

  @Test
  fun anotherCrashReporterKeepsItsPlace() {
    val system = Thread.getDefaultUncaughtExceptionHandler()
    val got = CopyOnWriteArrayList<String>()
    var written = false
    try {
      Thread.setDefaultUncaughtExceptionHandler { _, e ->
        // `crash-early.json` when the start was not through yet. Written by now: the usual handler ends the process.
        if (e.message == "one") written = folder.walk().any { it.name.startsWith("crash") }
        got.add("before:${e.message}")
      }
      Ouo.start(app, config(b))
      val ours = Thread.getDefaultUncaughtExceptionHandler()!!
      Thread.setDefaultUncaughtExceptionHandler { t, e ->
        got.add("after:${e.message}")
        ours.uncaughtException(t, e)
      }
      val theirs = Thread.getDefaultUncaughtExceptionHandler()
      Thread { throw IllegalStateException("one") }.also { it.start() }.join()
      assertEquals(listOf("after:one", "before:one"), got)
      assertTrue(written)
      // It leaves without taking out who came after it.
      shutdown()
      assertSame(theirs, Thread.getDefaultUncaughtExceptionHandler())
      Thread { throw IllegalStateException("two") }.also { it.start() }.join()
      assertEquals("before:two", got.last())
    } finally {
      Thread.setDefaultUncaughtExceptionHandler(system)
    }
  }

  @Test
  fun anotherSdksWindowCallbackSurvives() {
    Ouo.start(app, config(b) { replaySampleRate = 1.0 })
    val a = launch<FirstActivity>()
    var seen = 0
    onMain {
      val inner = a.window.callback
      a.window.callback = object : Window.Callback by inner {
        override fun dispatchTouchEvent(e: android.view.MotionEvent?): Boolean {
          seen++
          return inner.dispatchTouchEvent(e)
        }
      }
    }
    tap(a.button)
    shutdown()
    tap(a.button)
    instrumentation.waitForIdleSync()
    assertEquals(4, seen)
    assertEquals(2, a.clicks)
  }

  @Test
  fun noActivityIsKept() {
    Ouo.start(app, config(b) { replaySampleRate = 1.0 })
    val refs = ArrayList<WeakReference<Activity>>()
    repeat(4) {
      val a = launch<FirstActivity>()
      tap(a.button)
      refs.add(WeakReference(a))
      finish(a)
    }
    val last = launch<SecondActivity>()
    eventually("activities collected", 15_000) {
      Runtime.getRuntime().gc()
      Runtime.getRuntime().runFinalization()
      refs.count { it.get() != null } <= 1
    }
    finish(last)
  }

  @Test
  fun badDisksAndFiles() {
    // A file where the folder belongs: nothing can be written.
    folder.parentFile!!.mkdirs()
    folder.writeText("not a folder")
    Ouo.start(app, config(b) { replaySampleRate = 1.0 })
    useTheApp()
    eventually("sent from memory") { b.records().any { it.name == "x" } }
    shutdown()
    folder.delete()
    // Garbage in every file a run leaves.
    Ouo.start(app, config(b) { replaySampleRate = 1.0 })
    useTheApp()
    shutdown()
    folder.walk().filter { it.isFile }.forEach { it.writeBytes(ByteArray(50) { i -> (i * 7).toByte() }) }
    Ouo.start(app, config(b) { replaySampleRate = 1.0 })
    useTheApp()
    assertEquals(0, Ouo.instance!!.guard.errorCount)
  }

  @Test
  fun callsFromEverywhereWhileItStartsAndStops() {
    val stop = java.util.concurrent.atomic.AtomicBoolean()
    val failed = CopyOnWriteArrayList<Throwable>()
    val threads = List(8) { n ->
      Thread {
        try {
          while (!stop.get()) {
            Ouo.addEvent("e$n")
            Ouo.withSpan("s") { Ouo.log(OuoLogLevel.INFO, "x") }
            Ouo.setUser("u$n")
            Ouo.setConsent(n % 2 == 0)
            Ouo.captureError(IllegalStateException())
            Ouo.restartSession()
          }
        } catch (t: Throwable) {
          failed.add(t)
        }
      }.also { it.start() }
    }
    repeat(20) {
      Ouo.start(app, config(b) { replaySampleRate = 1.0 })
      Thread.sleep(50)
      Ouo.shutdown()
    }
    stop.set(true)
    threads.forEach { it.join(10_000) }
    assertEquals(emptyList<Throwable>(), failed)
    assertTrue(threads.none { it.isAlive })
  }

  @Test
  fun nothingWorksWithoutStartAndNothingBreaks() {
    assertNull(Ouo.sessionId)
    useTheApp()
    assertEquals(0, b.telemetry.size)
    assertFalse(Ouo.start(app, OuoConfig("nonsense", "", "", "")))
    assertFalse(Ouo.isRunning)
  }

  /** A handler of the app that lets the process live on after an uncaught exception. */
  @Test
  fun anErrorTheAppsHandlerSwallowsIsNoEnd() {
    val before = Thread.getDefaultUncaughtExceptionHandler()
    Thread.setDefaultUncaughtExceptionHandler { _, _ -> }
    val a = launch<FirstActivity>() // a process in the background has no session to end
    try {
      Ouo.start(app, config(b))
      Ouo.addEvent("ready")
      flush()
      repeat(2) { n -> Thread { error("swallowed $n") }.apply { start() }.join() }
      flush()
      val errors = b.records().filter { it.name == "exception" }
      assertEquals(listOf("swallowed 0", "swallowed 1"), errors.map { it.attributes["exception.message"] })
      assertEquals(setOf<Any?>("uncaught"), errors.map { it.attributes["ouo.exception.kind"] }.toSet())
      assertEquals(listOf<Any?>(false, false), errors.map { it.attributes["ouo.exception.fatal"] })
      assertFalse(File(app.applicationInfo.dataDir, "no_backup/ouo").walk().any { it.name == "crash.json" })
      shutdown()
      assertEquals(listOf<Any?>("shutdown"), b.records().filter { it.name == "session.end" }.map { it.attributes["ouo.session.end_reason"] })
    } finally {
      Thread.setDefaultUncaughtExceptionHandler(before)
      finish(a)
    }
  }

  /** Java has no null checks: a call without what it needs does nothing, and never counts against the SDK. */
  @Test
  fun nullsFromJavaDoNothing() {
    Ouo.start(app, config(b) { selfDisableThreshold = 1 })
    for (m in Ouo::class.java.methods) {
      if (!java.lang.reflect.Modifier.isStatic(m.modifiers) || m.parameterTypes.isEmpty() || m.name in setOf("start", "withSpan", "shutdown") || '$' in m.name) continue
      val args = m.parameterTypes.map { if (it == Boolean::class.javaPrimitiveType) true else null }.toTypedArray()
      runCatching { m.invoke(null, *args) }.exceptionOrNull()?.let { throw AssertionError("${m.name} threw", it.cause ?: it) }
    }
    flush()
    assertTrue(Ouo.isRunning)
  }
}
