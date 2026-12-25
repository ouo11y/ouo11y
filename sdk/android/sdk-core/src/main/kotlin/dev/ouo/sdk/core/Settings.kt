package dev.ouo.sdk.core

import dev.ouo.sdk.OuoConfig
import dev.ouo.sdk.OuoRecord
import dev.ouo.sdk.OuoReplayCadence
import dev.ouo.sdk.OuoReplayMode
import java.net.URI

/** [OuoConfig] checked and copied: what the SDK runs on. */
class Settings private constructor(c: OuoConfig, val endpoint: String, val problems: List<String>) {
  val projectId = c.projectId.trim()
  val projectToken = c.projectToken.trim()
  val serviceName = c.serviceName.trim()
  val serviceVersion = c.serviceVersion?.trim()?.ifEmpty { null }
  val environment = given(c.environment, "production").trim().ifEmpty { "unknown" }
  val resource = Attributes.fromApp(c.resourceAttributes, null)
  val debug = c.debug

  val sessionSampleRate = rate(c.sessionSampleRate, 1.0)
  val maxDurationMs = c.maxSessionDurationMs.coerceIn(MINUTE, 24 * 60 * MINUTE)
  val inactivityMs = c.inactivityTimeoutMs.coerceIn(MINUTE, maxDurationMs)
  val backgroundMs = c.backgroundTimeoutMs.coerceIn(MINUTE, maxDurationMs)
  val userId = c.userId?.ifEmpty { null }
  val bypassCap = c.bypassPerSessionCap.coerceIn(1, 1_000)

  val crashes = c.crashes
  val hangs = c.hangs
  val vitals = c.vitals
  val screens = c.screens
  val screenNamer = c.screenNamer
  val taps = c.taps
  val tapLabels = c.tapLabels
  val lifecycleEvents = c.lifecycleEvents
  val requestEvents = c.requestEvents

  val tracesUrl = "$endpoint/v1/traces"
  val logsUrl = "$endpoint/v1/logs"
  val propagateTo = UrlMatcher.of(given(c.propagateTo, emptyList()).toList())
  val ignoreUrls = UrlMatcher.of(given(c.ignoreUrls, emptyList()).toList() + tracesUrl + logsUrl)
  val sessionBaggage = c.sessionBaggage

  val consentRequired = c.consentRequired
  private val hook = c.beforeSend
  val beforeSend: ((HookRecord) -> HookRecord?)? = hook?.let { h ->
    { r -> h.beforeSend(OuoRecord(r.type, r.name, r.body, r.attributes))?.let { HookRecord(r.type, it.name, it.body, it.attributes) } }
  }
  private val urlHook = c.urlSanitizer
  private val queryAllow = given(c.urlQueryAllow, emptySet()).toSet()
  private val keepFragment = c.keepUrlFragment

  fun sanitizer(guard: Guard) = UrlSanitizer(queryAllow, keepFragment, urlHook?.let { h -> { url -> h.sanitize(url) } }, guard)

  val replaySampleRate = rate(c.replaySampleRate, 0.0)
  val replayOnErrorSampleRate = rate(c.replayOnErrorSampleRate, 0.0)
  val replayEnabled = replaySampleRate > 0 || replayOnErrorSampleRate > 0
  val replayBufferSeconds = c.replayBufferSeconds.takeIf { it.isFinite() }?.coerceIn(5.0, 600.0) ?: 60.0
  val replayMode = given(c.replayMode, OuoReplayMode.FRAMES)
  val replayCadence = given(c.replayCadence, OuoReplayCadence.AUTO)
  val replayFrameInterval = c.replayFrameInterval.takeIf { it.isFinite() }?.coerceIn(0.1, 60.0) ?: 1.0
  val replayMaskText = c.replayMaskText
  val replayMaskInputs = c.replayMaskInputs
  val replayMaskImages = c.replayMaskImages
  val replayMaskWebViews = c.replayMaskWebViews
  val replayExcludeScreens = given(c.replayExcludeScreens, emptySet()).filterNotNull().toSet()

  val maxOfflineBytes = c.maxOfflineBytes.coerceIn(64 * 1024L, 100L * 1024 * 1024)
  val maxRequestBytes = c.maxRequestBytes.coerceIn(1024, 16 * 1024 * 1024)
  val shutdownTimeoutMs = c.shutdownTimeoutMs.coerceIn(0, 30_000)
  val selfDisableThreshold = c.selfDisableThreshold.coerceIn(1, 10_000)

  companion object {
    private const val MINUTE = 60_000L

    /** An option that Java set to null has its default. */
    private fun <T : Any> given(v: T?, default: T): T = v ?: default

    private fun rate(v: Double, fallback: Double) = if (v.isNaN()) fallback else v.coerceIn(0.0, 1.0)

    /** Null settings: the SDK stays off, and the problems say why. They never contain a credential (CFG-3). */
    fun of(c: OuoConfig): Pair<Settings?, List<String>> = try {
      val fatal = ArrayList<String>()
      // From Java any of these can be null.
      fun text(name: String, v: String?): String = v?.trim().orEmpty().also { if (it.isEmpty()) fatal.add("$name is missing") }
      val raw = text("endpoint", c.endpoint).trimEnd('/')
      val uri = runCatching { URI(raw) }.getOrNull()
      val scheme = uri?.scheme?.lowercase()
      if (raw.isNotEmpty() && ((scheme != "http" && scheme != "https") || uri.host.isNullOrEmpty())) fatal.add("endpoint is not an http(s) URL")
      if (text("projectId", c.projectId).contains(':')) fatal.add("projectId must not contain ':'")
      text("projectToken", c.projectToken)
      text("serviceName", c.serviceName)
      if (fatal.isNotEmpty()) null to fatal
      else {
        val problems = ArrayList<String>()
        for ((name, v) in listOf("sessionSampleRate" to c.sessionSampleRate, "replaySampleRate" to c.replaySampleRate, "replayOnErrorSampleRate" to c.replayOnErrorSampleRate)) {
          if (!(v in 0.0..1.0)) problems.add("$name is not between 0 and 1, clamped")
        }
        for ((name, v) in listOf("inactivityTimeoutMs" to c.inactivityTimeoutMs, "backgroundTimeoutMs" to c.backgroundTimeoutMs, "maxSessionDurationMs" to c.maxSessionDurationMs)) {
          if (v < MINUTE) problems.add("$name is under a minute, clamped")
        }
        Settings(c, raw, problems) to problems
      }
    } catch (t: Throwable) {
      null to listOf("the configuration could not be read (${t.javaClass.name})")
    }
  }
}
