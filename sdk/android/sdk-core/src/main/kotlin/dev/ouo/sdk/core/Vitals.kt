package dev.ouo.sdk.core

/**
 * App start, screen display times and jank (docs/specs/mobile-vitals.md), the rules without the
 * Android: `ouo.app.start` once, `ouo.screen.display` per screen (held up to 30 s for
 * `reportFullyDisplayed`), `app.jank` per window (the app start, then each screen visit). A value
 * that was not measured, is negative or is over an hour is not reported.
 */
class Vitals(
  private val emit: (name: String, attributes: Attrs, timeMs: Long) -> Unit,
  private val clock: Clock,
  private val worker: Worker,
  /** `{ total, slow, frozen, delayMs, expectedFrameMs }` since the process started, null before the first frame. */
  private val frames: () -> Map<String, Double>?,
  /** Calls back with the time the next frame was drawn. */
  private val afterNextFrame: ((Long) -> Unit) -> Unit,
) {
  private class Window(val kind: String, val screen: String?, val start: Long, val frames: Map<String, Double>?)

  private class Display(val screen: String, val startAt: Long?) {
    var ttidAt: Long? = null
    var fullAt: Long? = null
    var requestedAt: Long? = null
    var cancel: () -> Unit = {}
  }

  private var launch: Pair<String, Long>? = null
  private var launchDone = false
  private var window: Window? = null
  private var display: Display? = null
  private var screen: String? = null

  /** The first activity is being created: this launch started at [startMs] and is [type] (`cold`, `warm`). */
  @Synchronized
  fun launched(type: String, startMs: Long) {
    if (launch != null) return
    launch = type to startMs
    window = Window("app_start", null, startMs, null)
  }

  /** The first frame of the launch was drawn. */
  @Synchronized
  fun firstFrame(at: Long, screenName: String?) {
    val (type, start) = launch ?: return
    if (launchDone) return
    launchDone = true
    val duration = at - start
    if (!valid(duration)) return
    val a = linkedMapOf<String, Any>("ouo.app.start.type" to type, "ouo.app.start.duration_ms" to duration.toDouble())
    screenName?.let { a["app.screen.name"] = it }
    send("ouo.app.start", a, at)
  }

  /** [name] is showing now. [startAt]: when the user asked for it, when that is known better than now. */
  @Synchronized
  fun navigated(name: String, startAt: Long? = null) {
    if (name.isEmpty() || name == screen) return
    val first = screen == null && !launchDone
    screen = name
    emitDisplay()
    val d = Display(name, if (first) launch?.second ?: startAt else startAt ?: clock.now())
    display = d
    afterNextFrame { at -> displayed(d, at) }
    closeWindow()
    window = Window("screen", name, clock.now(), frames())
  }

  @Synchronized
  private fun displayed(d: Display, at: Long) {
    firstFrame(at, d.screen)
    if (display !== d || d.ttidAt != null) return
    d.ttidAt = at
    if (d.fullAt != null) emitDisplay()
    else if (d.requestedAt == null) d.cancel = worker.schedule(TTFD_TIMEOUT_MS) { synchronized(this) { if (display === d) emitDisplay() } }
  }

  /** The app says the current screen shows its content. Once per screen. */
  @Synchronized
  fun fullyDisplayed() {
    val d = display ?: return
    if (d.requestedAt != null) return
    d.requestedAt = clock.now()
    d.cancel()
    afterNextFrame { at ->
      synchronized(this) {
        d.fullAt = at
        if (display === d && d.ttidAt != null) emitDisplay()
      }
    }
  }

  @Synchronized
  fun background() {
    emitDisplay()
    closeWindow()
  }

  @Synchronized
  fun foreground() {
    val name = screen ?: return
    if (window == null) window = Window("screen", name, clock.now(), frames())
  }

  private fun emitDisplay() {
    val d = display ?: return
    display = null
    d.cancel()
    val start = d.startAt ?: return
    val ttidAt = d.ttidAt ?: return
    val ttid = ttidAt - start
    if (!valid(ttid)) return
    val a = linkedMapOf<String, Any>("app.screen.name" to d.screen, "ouo.screen.ttid_ms" to ttid.toDouble())
    // Left before the next frame: the time of the report stands for it.
    (d.fullAt ?: d.requestedAt)?.let { maxOf(it, ttidAt) - start }?.takeIf(::valid)?.let { a["ouo.screen.ttfd_ms"] = it.toDouble() }
    send("ouo.screen.display", a, ttidAt)
  }

  private fun closeWindow() {
    val w = window ?: return
    window = null
    val end = clock.now()
    val period = end - w.start
    val now = frames() ?: return
    if (!valid(period) || period == 0L) return
    fun diff(key: String) = (now[key] ?: 0.0) - (w.frames?.get(key) ?: 0.0)
    val total = diff("total").toLong()
    val slow = diff("slow").toLong()
    val frozen = diff("frozen").toLong()
    if (total <= 0 || slow < 0 || frozen < 0) return
    val a = linkedMapOf<String, Any>(
      "ouo.vital.window" to w.kind,
      "app.jank.frame_count" to slow + frozen,
      "app.jank.period" to period / 1000.0,
      "ouo.frames.total" to total,
      "ouo.frames.slow" to slow,
      "ouo.frames.frozen" to frozen,
      "ouo.frames.delay_ms" to maxOf(0.0, diff("delayMs")),
    )
    now["expectedFrameMs"]?.let { a["app.jank.threshold"] = it / 1000 }
    w.screen?.let { a["app.screen.name"] = it }
    send("app.jank", a, end)
  }

  private fun send(name: String, a: MutableMap<String, Any>, at: Long) {
    a["ouo.vital.source"] = "ouo"
    emit(name, a, at)
  }

  private fun valid(ms: Long) = ms in 0..3_600_000L

  private companion object {
    const val TTFD_TIMEOUT_MS = 30_000L
  }
}
