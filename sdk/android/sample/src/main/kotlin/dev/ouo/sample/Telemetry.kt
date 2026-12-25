package dev.ouo.sample

import android.app.Application
import okhttp3.OkHttpClient

/** What the app says to its telemetry, so the flavour `without` is the same app. */
interface Telemetry {
  fun start(app: Application, launch: Launch)

  fun client(builder: OkHttpClient.Builder): OkHttpClient.Builder

  /** The name taps on [view] are recorded under. */
  fun label(view: android.view.View, name: String)

  fun event(name: String)

  fun error(t: Throwable)

  fun fullyDisplayed()

  fun checkout(request: () -> Unit)

  fun feedback()
}
