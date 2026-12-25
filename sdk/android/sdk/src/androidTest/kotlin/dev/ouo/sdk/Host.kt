package dev.ouo.sdk

import android.app.Activity
import android.app.Application
import android.os.Bundle
import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.fragment.app.Fragment
import androidx.fragment.app.FragmentActivity
import androidx.test.platform.app.InstrumentationRegistry
import dev.ouo.sdk.core.Decode
import dev.ouo.sdk.core.Received
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.zip.GZIPInputStream
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest

open class FirstActivity : Activity() {
  var clicks = 0
  lateinit var button: Button

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    setContentView(LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(0, 300, 0, 0)
      addView(TextView(context).apply { text = "secret text" })
      addView(Button(context).apply {
        text = "secret label"
        contentDescription = "buy"
        setOnClickListener { clicks++ }
        button = this
      }, LinearLayout.LayoutParams(600, 200))
    })
  }
}

class SecondActivity : FirstActivity()

/** A splash screen: starts the SDK, and is not showing yet when the SDK asks what is. */
class SplashActivity : FirstActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    begin()
  }

  override fun onStart() {
    super.onStart()
    Thread.sleep(500)
  }

  companion object {
    var begin: () -> Unit = {}
  }
}

/** The same SDK in the app's second process, against the same collector. */
class OtherProcessActivity : FirstActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    Ouo.start(application, OuoConfig(intent.getStringExtra("endpoint")!!, "demo", "token", "shop-other"))
    Ouo.addEvent("from_the_other")
    // By itself: a key press sent from the test can come before this window has the focus.
    button.postDelayed(::finish, 3_000)
  }

  override fun onDestroy() {
    super.onDestroy()
    Ouo.flush { android.os.Process.killProcess(android.os.Process.myPid()) }
  }
}

class ListFragment : Fragment() {
  override fun onCreateView(i: android.view.LayoutInflater, c: android.view.ViewGroup?, s: Bundle?): View = View(requireContext())
}

class DetailFragment : Fragment() {
  override fun onCreateView(i: android.view.LayoutInflater, c: android.view.ViewGroup?, s: Bundle?): View = View(requireContext())
}

class FragmentsActivity : FragmentActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    setContentView(FrameLayout(this).apply { id = 4711 })
    supportFragmentManager.beginTransaction().add(4711, ListFragment()).commitNow()
  }

  fun open() = supportFragmentManager.beginTransaction().replace(4711, DetailFragment()).addToBackStack(null).commit()
}

/** The collector and the app's backend on the device. */
class Backend {
  val server = MockWebServer()
  @Volatile var status = 200
  val telemetry = CopyOnWriteArrayList<RecordedRequest>()
  val api = CopyOnWriteArrayList<RecordedRequest>()

  init {
    server.dispatcher = object : Dispatcher() {
      override fun dispatch(request: RecordedRequest): MockResponse {
        val path = request.path ?: ""
        if (path.startsWith("/v1/")) {
          if (status == 200) telemetry.add(request)
          return MockResponse().setResponseCode(status)
        }
        api.add(request)
        return when {
          path.startsWith("/redirect") -> MockResponse().setResponseCode(302).setHeader("Location", path.substringAfter("to="))
          path.startsWith("/500") -> MockResponse().setResponseCode(500)
          path.startsWith("/drop") -> MockResponse().setSocketPolicy(okhttp3.mockwebserver.SocketPolicy.DISCONNECT_AFTER_REQUEST)
          else -> MockResponse().setBody("ok")
        }
      }
    }
    server.start()
  }

  val url: String = server.url("/").toString().trimEnd('/')

  private val decoded = java.util.WeakHashMap<RecordedRequest, List<Received>>()

  /** Replay's requests are not gzip. */
  fun records(): List<Received> = telemetry.flatMap { r ->
    synchronized(decoded) {
      decoded.getOrPut(r) {
        val raw = r.body.clone().readByteArray()
        Decode.records(if (r.getHeader("Content-Encoding") == "gzip") GZIPInputStream(raw.inputStream()).readBytes() else raw, r.path == "/v1/traces")
      }
    }
  }
}

val instrumentation get() = InstrumentationRegistry.getInstrumentation()
val app: Application get() = instrumentation.targetContext.applicationContext as Application

fun onMain(block: () -> Unit) = instrumentation.runOnMainSync(block)

fun config(b: Backend, more: OuoConfig.() -> Unit = {}) = OuoConfig(b.url, "demo", "token", "host").apply {
  serviceVersion = "1"
  debug = true
  more()
}

fun flush() {
  val done = CountDownLatch(1)
  Ouo.flush { done.countDown() }
  check(done.await(15, TimeUnit.SECONDS)) { "flush never answered" }
}

fun shutdown() {
  val done = CountDownLatch(1)
  Ouo.shutdown { done.countDown() }
  check(done.await(15, TimeUnit.SECONDS)) { "shutdown never answered" }
  onMain {}
}

fun eventually(what: String, timeoutMs: Long = 8_000, condition: () -> Boolean) {
  val end = SystemClock.uptimeMillis() + timeoutMs
  while (!condition()) {
    if (SystemClock.uptimeMillis() > end) throw AssertionError("not in $timeoutMs ms: $what")
    Thread.sleep(50)
  }
}

inline fun <reified A : Activity> launch(): A {
  val intent = android.content.Intent(app, A::class.java).addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
  return (instrumentation.startActivitySync(intent) as A).also { a ->
    instrumentation.waitForIdleSync()
    // A tap goes to the window with the focus, which comes after the first frame.
    eventually("focus") { a.hasWindowFocus() }
  }
}

fun finish(a: Activity) {
  onMain { a.finish() }
  instrumentation.waitForIdleSync()
}

/** Down, and up after [holdMs], in the middle of [v]. */
fun tap(v: View, holdMs: Long = 40) {
  val at = IntArray(2)
  onMain { v.getLocationOnScreen(at) }
  val x = at[0] + v.width / 2f
  val y = at[1] + v.height / 2f
  val t = SystemClock.uptimeMillis()
  instrumentation.sendPointerSync(MotionEvent.obtain(t, t, MotionEvent.ACTION_DOWN, x, y, 0))
  Thread.sleep(holdMs)
  instrumentation.sendPointerSync(MotionEvent.obtain(t, SystemClock.uptimeMillis(), MotionEvent.ACTION_UP, x, y, 0))
}
