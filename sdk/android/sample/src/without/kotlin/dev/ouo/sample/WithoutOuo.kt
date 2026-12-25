package dev.ouo.sample

import android.app.Application
import okhttp3.OkHttpClient

val telemetry: Telemetry = object : Telemetry {
  override fun start(app: Application, launch: Launch) {}

  override fun client(builder: OkHttpClient.Builder) = builder

  override fun label(view: android.view.View, name: String) {}

  override fun event(name: String) {}

  override fun error(t: Throwable) {}

  override fun fullyDisplayed() {}

  override fun checkout(request: () -> Unit) = request()

  override fun feedback() {}
}
