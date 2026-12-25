package dev.ouo.sample

import android.app.Application
import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.StrictMode
import android.util.Log
import java.io.File
import okhttp3.OkHttpClient
import okhttp3.Request

/**
 * What one launch does. A driver writes `launch.properties` into the app's files before the start
 * (`run-as`, or the external files folder on a release build): the first launch of a process has
 * no intent yet when `Application.onCreate` runs.
 */
class Launch(private val p: java.util.Properties) {
  val endpoint: String get() = p.getProperty("endpoint", "http://10.0.2.2:18328")
  val run: String get() = p.getProperty("run", "local")
  val scenario: String get() = p.getProperty("scenario", "none")
  val token: String get() = p.getProperty("token", "demo-token")
  /** The second launch of a scenario only reports what the first left. */
  val relaunch: Boolean get() = p.getProperty("relaunch") == "true"
  val replay: Boolean get() = p.getProperty("replay") != "false"
  val strict: Boolean get() = p.getProperty("strict") == "true"

  companion object {
    fun read(context: Context): Launch {
      val p = java.util.Properties()
      val file = File(context.getExternalFilesDir(null), "launch.properties")
      runCatching { file.inputStream().use(p::load) }
      return Launch(p)
    }
  }
}

class SampleApp : Application() {
  lateinit var launch: Launch
  lateinit var http: OkHttpClient
  private val main = Handler(Looper.getMainLooper())

  override fun onCreate() {
    super.onCreate()
    launch = Launch.read(this)
    if (launch.strict) strict()
    val before = System.nanoTime()
    telemetry.start(this, launch)
    Log.i("sample", "telemetry.start took ${(System.nanoTime() - before) / 1000} us")
    http = telemetry.client(OkHttpClient.Builder()).build()
    if (!launch.relaunch) script()
  }

  /** Everything the SDK does on the main thread from here on is checked; a violation is logged as `StrictMode`. */
  private fun strict() {
    StrictMode.setThreadPolicy(StrictMode.ThreadPolicy.Builder().detectAll().penaltyLog().build())
    val vm = StrictMode.VmPolicy.Builder().detectActivityLeaks().detectLeakedClosableObjects().detectLeakedRegistrationObjects().detectFileUriExposure()
    if (Build.VERSION.SDK_INT >= 26) vm.detectUntaggedSockets().detectContentUriWithoutPermission()
    if (Build.VERSION.SDK_INT >= 31) vm.detectUnsafeIntentLaunch().detectIncorrectContextUse()
    StrictMode.setVmPolicy(vm.penaltyLog().build())
  }

  private fun at(ms: Long, what: () -> Unit) = main.postDelayed(what, ms)

  /** The scenarios without a touch (tests/e2e/mobile-conformance/README.md). */
  private fun script() {
    when (launch.scenario) {
      "crash" -> at(3_000) { crash() }
      "early-crash" -> at(200) { crash() }
      "offline" -> at(3_000) { telemetry.event("offline-step") }
      "reject" -> {
        at(3_000) { telemetry.event("reject-warmup") }
        at(8_000) { telemetry.event("reject-step") }
      }
    }
  }

  private fun crash() {
    File(getExternalFilesDir(null), "crash_at_${launch.scenario}").writeText(System.currentTimeMillis().toString())
    throw IllegalStateException("golden crash")
  }

  /** `finish` on the cart: the last step of the journey. */
  fun finish() {
    telemetry.error(IllegalArgumentException("golden handled error"))
    Thread {
      telemetry.checkout { get("/api/cart") }
      get("/api/status/500?golden=secret")
      main.post { telemetry.feedback() }
    }.start()
  }

  private fun get(path: String) {
    runCatching { http.newCall(Request.Builder().url(launch.endpoint + path).build()).execute().use { it.body?.bytes() } }
  }

}

val Context.sample: SampleApp get() = applicationContext as SampleApp
