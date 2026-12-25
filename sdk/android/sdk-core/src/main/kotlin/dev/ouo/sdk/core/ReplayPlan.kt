package dev.ouo.sdk.core

/** The native recorder as the plan drives it. Calls may come from any thread. */
interface Recorder {
  fun start(sessionId: String, buffer: Boolean)
  fun rotate(sessionId: String)
  /** [sessionEnd]: the session is over; else only the recording is. */
  fun stop(sessionEnd: Boolean)
  fun pause()
  fun resume()
  fun capture(trigger: String)
  fun screen(viewId: String, frame: Boolean)

  /** A frame of the screen as it is now. */
  fun frameForFeedback()
  /** Consent withdrawn: stops without an end record and deletes what was not sent. */
  fun discard()
  val recording: Boolean
}

/**
 * Which sessions are recorded and when capture is held (spec section 11, the rules of
 * `sdk/react-native/src/replay.ts`): a session in the replay sample is recorded from its start, one
 * in the on-error sample keeps a buffer that the first unhandled error sends; never while a
 * never-record screen shows, the app paused it, or consent is missing.
 */
class ReplayPlan(
  private val recorder: Recorder,
  private val worker: Worker,
  private val sampleRate: Double,
  private val onErrorRate: Double,
  private val excludeScreens: Set<String>,
  /** A stretch of the session is not recorded: `screen` or `manual`. */
  private val onHidden: (String) -> Unit,
) {
  private enum class How { SESSION, BUFFER }

  private var session: Session? = null
  private var active: How? = null
  private var captured = false
  private var allowed = false
  private var paused = false
  private var screenHidden = false
  private var manualHidden = false
  private var settling = false
  private var cancelSettle: () -> Unit = {}

  private val hidden get() = screenHidden || manualHidden || settling

  private fun plan(s: Session): How? = when {
    !s.sampled -> null
    Sampling.sampled(s.id, sampleRate, Sampling.REPLAY) -> How.SESSION
    Sampling.sampled(s.id, onErrorRate, Sampling.REPLAY_ON_ERROR) -> How.BUFFER
    else -> null
  }

  val recording: Boolean get() = synchronized(this) { active != null } && recorder.recording

  @Synchronized
  fun session(next: Session?) {
    if (next?.id == session?.id) return
    session = next
    captured = false
    if (next != null && active == How.SESSION && plan(next) == How.SESSION) {
      recorder.rotate(next.id)
      if (hidden && !paused) onHidden(reason())
      return
    }
    stop(true)
    start()
  }

  /** False is the user's no: also what an earlier run left is deleted. While nobody was asked, it is not called. */
  @Synchronized
  fun allow(value: Boolean) {
    allowed = value
    if (value) return start()
    active = null
    recorder.discard()
  }

  private fun reason() = if (screenHidden) "screen" else "manual"

  private fun start() {
    val s = session ?: return
    if (active != null || !allowed || paused) return
    val how = plan(s) ?: return
    // Starting takes a frame at once: on a hidden screen it waits until the screen is shown.
    if (hidden) return onHidden(reason())
    active = how
    recorder.start(s.id, how == How.BUFFER)
  }

  private fun stop(sessionEnd: Boolean) {
    if (active == null) return
    active = null
    recorder.stop(sessionEnd)
  }

  /** The app shows another screen: the chunks that follow carry a new view id. */
  @Synchronized
  fun screen(name: String) {
    hide(excludeScreens.any { if (it.endsWith("*")) name.startsWith(it.dropLast(1)) else name == it }, manualHidden)
    if (active != null) recorder.screen(newId(), !hidden)
  }

  @Synchronized
  fun hideScreen(value: Boolean) = hide(screenHidden, value)

  private fun hide(screen: Boolean, manual: Boolean) {
    val was = screenHidden || manualHidden
    screenHidden = screen
    manualHidden = manual
    val now = screen || manual
    if (was == now) return
    if (!now) {
      // The transition out of a hidden screen still shows it.
      settling = true
      cancelSettle = worker.schedule(SETTLE_MS) {
        synchronized(this) {
          settling = false
          if (active == null) start() else if (!paused && !hidden) recorder.resume()
        }
      }
      return
    }
    if (settling) {
      cancelSettle()
      settling = false
      return
    }
    if (active == null || paused) return
    recorder.pause()
    onHidden(reason())
  }

  @Synchronized
  fun pause(value: Boolean) {
    if (value == paused) return
    paused = value
    if (active == null) return start()
    if (!hidden) if (value) recorder.pause() else recorder.resume()
  }

  /** The app was asked to record this session whatever the rates said (`replay.capture`), or an unhandled error happened. */
  @Synchronized
  fun capture(trigger: String) {
    if (active != How.BUFFER || captured) return
    captured = true
    recorder.capture(trigger)
  }

  /** A frame of the current screen, now (a feedback with its screenshot). */
  @Synchronized
  fun frame() {
    if (active != null && !hidden && !paused) recorder.frameForFeedback()
  }

  @Synchronized
  fun close(sessionEnd: Boolean) {
    cancelSettle()
    stop(sessionEnd)
    session = null
  }

  private companion object {
    const val SETTLE_MS = 500L
  }
}
