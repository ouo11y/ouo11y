package dev.ouo.sample

import android.app.Activity
import android.app.Application
import dev.ouo.sdk.Ouo
import dev.ouo.sdk.OuoConfig
import dev.ouo.sdk.OuoLogLevel
import dev.ouo.sdk.OuoReplayCadence
import dev.ouo.sdk.okhttp.ouo
import okhttp3.OkHttpClient

val telemetry: Telemetry = object : Telemetry {
  override fun start(app: Application, launch: Launch) {
    Ouo.start(app, OuoConfig(launch.endpoint, "demo", launch.token, "conformance-android-${launch.run}").apply {
      serviceVersion = launch.scenario
      environment = "conformance"
      userId = "golden-user"
      debug = true
      if (launch.scenario == "rotate") backgroundTimeoutMs = 60_000
      propagateTo = listOf(launch.endpoint + "/api")
      replaySampleRate = if (launch.replay) 1.0 else 0.0
      replayCadence = OuoReplayCadence.SESSION
      screenNamer = dev.ouo.sdk.OuoScreenNamer { (it as? Activity)?.javaClass?.let(NAMES::get) }
    })
  }

  // Classes, not class names: R8 renames those.
  private val NAMES = mapOf<Class<*>, String>(
    HomeActivity::class.java to "Home", ProductsActivity::class.java to "Products", CartActivity::class.java to "Cart", ScrollActivity::class.java to "Scroll",
  )

  override fun client(builder: OkHttpClient.Builder) = builder.ouo()

  override fun label(view: android.view.View, name: String) = Ouo.setLabel(view, name)

  override fun event(name: String) = Ouo.addEvent(name)

  override fun error(t: Throwable) = Ouo.captureError(t)

  override fun fullyDisplayed() = Ouo.reportFullyDisplayed()

  override fun checkout(request: () -> Unit) = Ouo.withSpan("golden.checkout") {
    Ouo.log(OuoLogLevel.INFO, "golden log line")
    request()
  }

  override fun feedback() {
    Ouo.feedback("golden feedback", "qa@example.invalid", screenshot = true)
  }
}
