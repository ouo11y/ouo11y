package com.example.teashop

import android.app.Application
import android.util.Log
import com.datadog.android.Datadog
import com.datadog.android._InternalProxy
import com.datadog.android.core.configuration.BatchSize
import com.datadog.android.core.configuration.Configuration
import com.datadog.android.core.configuration.UploadFrequency
import com.datadog.android.log.Logs
import com.datadog.android.log.LogsConfiguration
import com.datadog.android.ndk.NdkCrashReports
import com.datadog.android.privacy.TrackingConsent
import com.datadog.android.rum.Rum
import com.datadog.android.rum.RumConfiguration
import com.datadog.android.sessionreplay.ImagePrivacy
import com.datadog.android.sessionreplay.SessionReplay
import com.datadog.android.sessionreplay.SessionReplayConfiguration
import com.datadog.android.sessionreplay.TextAndInputPrivacy
import com.datadog.android.sessionreplay.TouchPrivacy
import com.datadog.android.trace.DatadogTracing
import com.datadog.android.trace.ExperimentalTraceApi
import com.datadog.android.trace.GlobalDatadogTracer
import com.datadog.android.trace.Trace
import com.datadog.android.trace.TraceConfiguration

/**
 * Configured by system properties, which run.sh sets with `adb shell setprop` (an Application starts
 * before any intent extra can be read): debug.teashop.host, .shop, .mask.
 */
class TeaShopApp : Application() {
  @OptIn(ExperimentalTraceApi::class) // the client-stats options
  override fun onCreate() {
    super.onCreate()
    val host = property("host", "http://127.0.0.1:4820")
    val core =
      Configuration.Builder("pub00000000000000000000000000000000", env = "test", service = "teashop-android")
        .setBatchSize(BatchSize.SMALL)
        .setUploadFrequency(UploadFrequency.FREQUENT)
        .setFirstPartyHosts(listOf("127.0.0.1"))
    // The SDK sends over TLS only; this internal switch is what its own tests use for a plain http host.
    _InternalProxy.allowClearTextHttp(core)
    Datadog.setVerbosity(Log.VERBOSE)
    Datadog.initialize(this, core.build(), TrackingConsent.GRANTED)

    // Each custom endpoint is the full URL, path included.
    Rum.enable(
      RumConfiguration.Builder("00000000-0000-4000-8000-000000000002")
        .useCustomEndpoint("$host/api/v2/rum")
        .setTelemetrySampleRate(100f)
        .trackUserInteractions()
        .trackLongTasks()
        .trackFrustrations(true)
        .trackNonFatalAnrs(true) // off by default from Android 11, where the fatal ones come from the exit info
        .build(),
    )
    Logs.enable(LogsConfiguration.Builder().useCustomEndpoint("$host/api/v2/logs").build())
    Trace.enable(
      TraceConfiguration.Builder()
        .useCustomEndpoint("$host/api/v2/spans")
        .setStatsComputationEnabled(true)
        .useCustomStatsEndpoint("$host/api/v0.2/stats")
        .build(),
    )
    GlobalDatadogTracer.registerIfAbsent(DatadogTracing.newTracerBuilder().withSampleRate(100.0).build())
    NdkCrashReports.enable()
    val replay = SessionReplayConfiguration.Builder(100f).useCustomEndpoint("$host/api/v2/replay")
    if (property("mask", "yes") == "no") {
      replay
        .setTextAndInputPrivacy(TextAndInputPrivacy.MASK_SENSITIVE_INPUTS)
        .setImagePrivacy(ImagePrivacy.MASK_NONE)
        .setTouchPrivacy(TouchPrivacy.SHOW)
    }
    SessionReplay.enable(replay.build())
  }
}

fun property(name: String, default: String): String =
  Runtime.getRuntime().exec(arrayOf("getprop", "debug.teashop.$name")).inputStream.bufferedReader().readText().trim().ifEmpty { default }
