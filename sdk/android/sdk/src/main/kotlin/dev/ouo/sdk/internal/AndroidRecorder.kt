package dev.ouo.sdk.internal

import android.app.Activity
import android.app.Application
import dev.ouo.replay.OuoReplay
import dev.ouo.replay.OuoReplayConfig
import dev.ouo.replay.core.ReplayEndReason
import dev.ouo.replay.core.ReplayOTLPOptions
import dev.ouo.replay.core.Transport
import dev.ouo.sdk.BuildConfig
import dev.ouo.sdk.R
import dev.ouo.sdk.core.Attrs
import dev.ouo.sdk.core.Recorder
import dev.ouo.sdk.core.Settings
import java.io.File
import java.lang.ref.WeakReference

/** The replay module as [Recorder]. */
internal class AndroidRecorder(
  private val app: Application,
  private val s: Settings,
  private val directory: File,
  private val transport: Transport,
  private val resource: () -> Attrs,
) : Recorder {
  @Volatile var activity: WeakReference<Activity>? = null

  /** How the previous run ended, for the stream it left open: `crash`, or null for a kill. */
  @Volatile var previousExit: String? = null

  override fun start(sessionId: String, buffer: Boolean) {
    val options = hashMapOf<String, Any?>(
      "mode" to s.replayMode.wire,
      "cadence" to s.replayCadence.wire,
      "otlp" to mapOf(
        "logsUrl" to s.logsUrl,
        "resource" to resource(),
        "schemaUrl" to "https://opentelemetry.io/schemas/client-side-dev/0.1.0-dev",
        "scopeVersion" to BuildConfig.SDK_VERSION,
        "previousExit" to (previousExit ?: "background_kill"),
      ),
    )
    if (buffer) options["buffer"] = mapOf("seconds" to s.replayBufferSeconds)
    val parsed = ReplayOTLPOptions.parse(options) as? ReplayOTLPOptions.Parsed.Otlp ?: return
    val config = OuoReplayConfig(
      projectId = s.projectId,
      projectToken = s.projectToken,
      sessionId = { sessionId },
      frameInterval = s.replayFrameInterval,
      maskText = s.replayMaskText,
      maskInputs = s.replayMaskInputs,
      maskImages = s.replayMaskImages,
      maskWebViews = s.replayMaskWebViews,
      coverOwnDrawing = true,
      debug = s.debug,
      otlp = parsed.options,
      directory = directory,
      transport = transport,
      maskTagId = R.id.ouo_mask,
    )
    OuoReplay.start(app, config) { activity?.get() }
  }

  override fun rotate(sessionId: String) = OuoReplay.sessionDidRotate(sessionId)

  override fun stop(sessionEnd: Boolean) = OuoReplay.stop(if (sessionEnd) ReplayEndReason.SESSION_END else ReplayEndReason.STOP)

  override fun pause() = OuoReplay.pause()

  override fun resume() = OuoReplay.resume()

  override fun capture(trigger: String) = OuoReplay.capture(trigger)

  override fun screen(viewId: String, frame: Boolean) {
    OuoReplay.setViewId(viewId)
    if (frame) OuoReplay.screenDidChange()
  }

  override fun frameForFeedback() = OuoReplay.frameForFeedback()

  override fun discard() = OuoReplay.discardPending(app, directory)

  override val recording: Boolean get() = OuoReplay.isRecording

  fun crashed(timeoutMs: Long) = OuoReplay.crashed(timeoutMs)

  fun flush(done: () -> Unit) = OuoReplay.flush(done)

  private val seen = HashMap<String, Int>()

  /** What replay dropped since the last call, by the drop event's reasons. A counter that went down started over. */
  fun drops(): Map<String, Long> {
    val now = OuoReplay.diagnostics()
    val out = LinkedHashMap<String, Long>()
    for ((key, reason) in REASONS) {
      val value = now[key] ?: continue
      val before = seen.put(key, value) ?: 0
      val n = if (value >= before) value - before else value
      if (n > 0) out[reason] = (out[reason] ?: 0) + n
    }
    return out
  }

  private companion object {
    val REASONS = mapOf(
      "replay.frames_dropped" to "frame_dropped",
      "replay.events_dropped" to "event_dropped",
      "replay.store_refused" to "store_refused",
      "replay.rejected_status" to "rejected_status",
      "replay.partial_rejected" to "partial_rejected",
      "replay.evicted" to "outbox_evicted",
    )
  }
}
