package com.example.teashop

import android.app.Application
import com.posthog.android.PostHogAndroid
import com.posthog.android.PostHogAndroidConfig

/**
 * Configured by system properties, which run.sh sets with `adb shell setprop` (an Application starts
 * before any intent extra can be read): debug.teashop.host, .replay (wireframe | screenshot), .mask.
 */
class TeaShopApp : Application() {
  override fun onCreate() {
    super.onCreate()
    val mask = property("mask", "yes") == "yes"
    val config =
      PostHogAndroidConfig("phc_goldenfixturetoken000000000000000000000000000", property("host", "http://127.0.0.1:4800")).apply {
        debug = true
        flushIntervalSeconds = 5 // default 30: the journey is short
        captureElementInteractions = true
        captureRageClicks = true
        captureDeadClicks = true
        errorTrackingConfig.autoCapture = true
        sessionReplay = true
        sessionReplayConfig.maskAllTextInputs = mask
        sessionReplayConfig.maskAllImages = mask
        sessionReplayConfig.setMode(property("replay", "screenshot"))
      }
    PostHogAndroid.setup(this, config)
  }

  private fun property(name: String, default: String): String =
    Runtime.getRuntime().exec(arrayOf("getprop", "debug.teashop.$name")).inputStream.bufferedReader().readText().trim().ifEmpty { default }
}
