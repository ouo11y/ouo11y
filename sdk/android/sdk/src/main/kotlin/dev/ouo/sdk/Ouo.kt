package dev.ouo.sdk

import android.content.Context
import android.util.Log
import android.view.View
import dev.ouo.sdk.core.Consent
import dev.ouo.sdk.core.Settings
import dev.ouo.sdk.core.User
import dev.ouo.sdk.core.UserAttributes
import dev.ouo.sdk.internal.Instance
import java.util.concurrent.CancellationException

/**
 * ouo11y for Android. Start it once, in `Application.onCreate`:
 *
 * ```
 * Ouo.start(this, OuoConfig("https://otlp.example.com", "shop", token, "shop-android"))
 * ```
 *
 * No call here throws, blocks on the disk or the network, or needs a certain thread. Before
 * [start], after [shutdown] and once the SDK turned itself off they do nothing.
 */
object Ouo {
  @Volatile private var current: Instance? = null

  /** The newest one, running or not: the next waits until it let go of its files. */
  private var last: Instance? = null

  /** The OpenTelemetry API's active span, when the app uses it ([dev.ouo.sdk.otel.OuoOpenTelemetry]). */
  @Volatile internal var externalSpan: (() -> dev.ouo.sdk.core.SpanIds?)? = null

  internal val instance: Instance? get() = current?.takeIf { !it.guard.disabled }

  /** [required]: what Java may have given as null although it has to be there. Then the call does nothing, and it is no error of the SDK. */
  private inline fun <T> on(name: String, vararg required: Any?, block: Instance.() -> T): T? = instance?.let { i ->
    if (required.any { it == null }) {
      i.guard.hostFailed(name, NullPointerException())
      return@let null
    }
    i.guard.run(name) { i.block() }
  }

  /** Starts the SDK. False when it stays off: the configuration cannot work, or something failed. True when it runs already. */
  @JvmStatic
  fun start(context: Context, config: OuoConfig): Boolean = synchronized(this) {
    if (current != null) return true
    try {
      val (settings, problems) = Settings.of(config)
      if (config.debug) problems.forEach { Log.w("ouo", "config: $it") }
      if (settings == null) {
        // Said once without `debug` too: an SDK that is silently off is found out in production.
        if (!config.debug) Log.w("ouo", "not started: ${problems.joinToString()}")
        return false
      }
      val app = context.applicationContext ?: context
      val i = Instance(app as android.app.Application, settings, last)
      i.tracer.external = { externalSpan?.invoke() }
      last = i
      try {
        i.start { gone -> synchronized(this) { if (current === gone) current = null } }
      } catch (t: Throwable) {
        // What it had installed goes again.
        i.abandon()
        throw t
      }
      current = i
      true
    } catch (t: Throwable) {
      runCatching { Log.w("ouo", "not started: ${t.javaClass.name}") }
      false
    }
  }

  /** True between [start] and [shutdown], unless the SDK turned itself off. */
  @JvmStatic val isRunning: Boolean get() = instance != null

  /** The current session, or the last one while none is active. Null when the SDK is not running. */
  @JvmStatic val sessionId: String? get() = on("sessionId") { sessions.last()?.id }

  @JvmStatic val userId: String? get() = on("userId") { sessions.user()?.id }

  /**
   * The signed-in user: `user.id` on every later record, kept across launches until [clearUser].
   * [attributes] become `ouo.attr.<key>`: letters, digits and `_` in a key, at most 20.
   */
  @JvmStatic
  @JvmOverloads
  fun setUser(id: String, attributes: Map<String, Any> = emptyMap()) {
    on("setUser", id, attributes) {
      if (id.isEmpty()) return@on
      val (clean, refused) = UserAttributes.clean(attributes)
      drops.count("attribute", "invalid", refused.toLong())
      sessions.setUser(User(id, clean))
    }
  }

  @JvmStatic
  fun clearUser() {
    on("clearUser") { sessions.setUser(null) }
  }

  /** `ouo.attr.<key>` on every later record of this run. Adds to what is set; the same key replaces. */
  @JvmStatic
  fun setAttributes(attributes: Map<String, Any>) {
    on("setAttributes", attributes) { setAttributes(attributes) }
  }

  @JvmStatic
  fun removeAttribute(key: String) {
    on("removeAttribute", key) { removeAttribute(key) }
  }

  /**
   * Attributes with names of their own on every later record, replacing the last set. Prefer
   * [setAttributes] for facts about the user or the session.
   */
  @JvmStatic
  fun setGlobalAttributes(attributes: Map<String, Any>) {
    on("setGlobalAttributes", attributes) { setGlobalAttributes(attributes) }
  }

  /**
   * What the user agreed to. [telemetry] false deletes what was not sent and stops everything;
   * granting it later starts a new session. [replay] false stops replay only.
   */
  @JvmStatic
  @JvmOverloads
  fun setConsent(telemetry: Boolean, replay: Boolean = telemetry) {
    on("setConsent") { setConsent(if (telemetry) Consent.GRANTED else Consent.DENIED, replay) }
  }

  /** Ends the session and starts the next one, linked to it (a sign-out, a new table at a till). */
  @JvmStatic
  fun restartSession() {
    on("restartSession") { sessions.restart() }
  }

  /** Counts as the user being there, for activity the SDK cannot see (a remote control, a game pad). */
  @JvmStatic
  fun recordActivity() {
    on("recordActivity") { sessions.touch() }
  }

  /** A business event. Names starting with `ouo.` or `session.` are refused. */
  @JvmStatic
  @JvmOverloads
  fun addEvent(name: String, attributes: Map<String, Any> = emptyMap(), body: String? = null) {
    on("addEvent", name, attributes) { customEvent(name, attributes, body) }
  }

  /** An error the app handled. */
  @JvmStatic
  @JvmOverloads
  fun captureError(error: Throwable, attributes: Map<String, Any> = emptyMap()) {
    on("captureError", error, attributes) { captureError(error, attributes, manual = true) }
  }

  @JvmStatic
  @JvmOverloads
  fun log(level: OuoLogLevel, message: String, attributes: Map<String, Any> = emptyMap()) {
    on("log", level, message, attributes) { log(level, message, attributes) }
  }

  /** The screen the user sees now, for navigation the SDK cannot see. The same name again is ignored. */
  @JvmStatic
  fun trackScreen(name: String) {
    on("trackScreen", name) { onMain { screens.track(name) } }
  }

  /** A tap on something the SDK cannot see (a game's canvas). */
  @JvmStatic
  fun trackTap(target: String) {
    on("trackTap", target) {
      sessions.touch()
      taps.manual(target)
    }
  }

  /** The name taps on [view] are recorded under, instead of its resource name. */
  @JvmStatic
  fun setLabel(view: View, name: String?) {
    try {
      view.setTag(R.id.ouo_label, name)
    } catch (ignored: Throwable) {
    }
  }

  /** The current screen shows its content (time to full display). Once per screen. */
  @JvmStatic
  fun reportFullyDisplayed() {
    on("reportFullyDisplayed") { onMain { vitals?.fullyDisplayed() } }
  }

  /**
   * What a user wrote. Returns the feedback's id, null when there is no text or the SDK is off.
   * [screenshot]: asks a running replay for a (masked) frame of the screen.
   */
  @JvmStatic
  @JvmOverloads
  fun feedback(message: String, contact: String? = null, screenshot: Boolean = false): String? = on("feedback", message) { feedback(message, contact, screenshot) }

  /** A span that is a child of [parent], or of the active one. End it. */
  @JvmStatic
  @JvmOverloads
  fun startSpan(name: String, attributes: Map<String, Any> = emptyMap(), parent: OuoSpan? = null): OuoSpan =
    on("startSpan", name, attributes) { startSpan(name, attributes, parent) } ?: OuoSpan.NOOP

  /**
   * Runs [body] inside a span: spans, requests, logs and errors made in it on this thread belong to
   * it. What [body] throws marks the span failed, is recorded, and is thrown on. The span is active
   * on this thread only: in a coroutine that suspends, use [startSpan] with `parent`.
   */
  @JvmStatic
  @JvmOverloads
  fun <T> withSpan(name: String, attributes: Map<String, Any> = emptyMap(), body: (OuoSpan) -> T): T {
    val span = startSpan(name, attributes)
    val i = instance
    if (i == null || span === OuoSpan.NOOP) return body(span)
    val before = i.guard.run("withSpan.activate") { i.tracer.activate(span.live.ids) }
    try {
      return body(span)
    } catch (t: Throwable) {
      if (t !is CancellationException) {
        span.setError(t)
        i.guard.run("withSpan.error") { if (i.errors.report(t)) i.captureError(t, emptyMap(), manual = false) }
      }
      throw t
    } finally {
      i.guard.run("withSpan.restore") { i.tracer.restore(before) }
      span.end()
    }
  }

  /** Records a request made with an HTTP client the SDK does not know. With OkHttp use `OkHttpClient.Builder.ouo()`. */
  @JvmStatic
  fun startRequest(method: String, url: String): OuoRequest = on("startRequest", method, url) { requests.start(method, url) } ?: OuoRequest.NOOP

  /** Session replay, when `replaySampleRate` or `replayOnErrorSampleRate` is set. */
  @JvmField val replay: OuoReplayControl = OuoReplayControl()

  /** Writes and sends what is recorded so far. [completion] runs on a background thread once it was tried, after 10 s at the latest. */
  @JvmStatic
  @JvmOverloads
  fun flush(completion: Runnable? = null) {
    val done = { completion?.let { runCatching { it.run() } }; Unit }
    val i = instance ?: return done()
    // A failure inside still answers the caller.
    i.guard.run("flush") { i.flush(done) } ?: done()
  }

  /**
   * Ends the session, removes every hook and sends what is left for up to `shutdownTimeoutMs` in the
   * background; the rest goes out on the next start. [completion] runs then, and always. [start]
   * works again right away.
   */
  @JvmStatic
  @JvmOverloads
  fun shutdown(completion: Runnable? = null) {
    val i = synchronized(this) { current.also { current = null } }
    val done = { completion?.let { runCatching { it.run() } }; Unit }
    if (i == null) return done()
    if (i.guard.host("shutdown") { i.shutdown(done) } == null) {
      i.abandon()
      done()
    }
  }
}

/** `Ouo.replay`: every call does nothing while replay is off. */
class OuoReplayControl internal constructor() {
  private inline fun on(name: String, block: dev.ouo.sdk.core.ReplayPlan.() -> Unit) {
    Ouo.instance?.let { i -> i.guard.run(name) { i.replay?.block() } }
  }

  val isRecording: Boolean get() = Ouo.instance?.let { i -> i.guard.run("replay.isRecording") { i.replay?.recording } } ?: false

  fun pause() = on("replay.pause") { pause(true) }

  fun resume() = on("replay.resume") { pause(false) }

  /** Nothing is recorded until [showScreen]: around a screen only the app knows is private. */
  fun hideScreen() = on("replay.hideScreen") { hideScreen(true) }

  fun showScreen() = on("replay.showScreen") { hideScreen(false) }

  /** Sends the buffer of an on-error session now and records on. */
  fun capture() = on("replay.capture") { capture("manual") }

  /** Always covers this view and what is in it, whatever the options say. In XML: `android:tag="ouo-mask"`. */
  fun mask(view: View) {
    try {
      view.setTag(R.id.ouo_mask, "ouo-mask")
    } catch (ignored: Throwable) {
    }
  }

  /** Shows this view although its kind is masked. Password fields stay covered. In XML: `android:tag="ouo-unmask"`. */
  fun unmask(view: View) {
    try {
      view.setTag(R.id.ouo_mask, "ouo-unmask")
    } catch (ignored: Throwable) {
    }
  }
}
