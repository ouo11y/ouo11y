package dev.ouo.replay

import android.content.Context
import dev.ouo.replay.core.RedactionRules
import dev.ouo.replay.core.ReplayOTLPOptions
import dev.ouo.replay.core.Transport
import dev.ouo.replay.core.UrlConnectionTransport
import java.io.File

/** Host configuration (docs/specs/mobile-replay.md, "Host API"); the Android twin of the Swift `OuoReplayConfig`. */
data class OuoReplayConfig(
  /** Project id and token: the HTTP Basic credential of every upload (ADR-0007). */
  val projectId: String,
  val projectToken: String,
  /** Called when a stream starts; returns the active `session.id`. */
  val sessionId: () -> String,
  /** Where the replay goes and how it is cut (ADR-0021 decision 5, client SDK spec 11), the recorder and the cadence. */
  val otlp: ReplayOTLPOptions,
  /** Shortest time between two frames in `session` cadence, seconds. */
  val frameInterval: Double = 1.0,
  val maskText: Boolean = true,
  /** Text inputs stay masked when labels are shown. */
  val maskInputs: Boolean = true,
  val maskImages: Boolean = true,
  val maskWebViews: Boolean = true,
  /** Extra view class names to mask (fully qualified, superclasses match too). */
  val maskClasses: Set<String> = emptySet(),
  /**
   * When not 0: a resource id under which a view may carry `"ouo-mask"` or `"ouo-unmask"`
   * (`view.setTag(id, …)`), read like the view's own tag, which stays the app's.
   */
  val maskTagId: Int = 0,
  /**
   * Covers a view whose class, outside Android's own libraries, draws by itself: it may be text or
   * a signature. Off for React Native, whose views all do.
   */
  val coverOwnDrawing: Boolean = false,
  val debug: Boolean = false,
  /** JPEG quality, 0..100. */
  val jpegQuality: Int = 50,
  /** Longest frame side in pixels. */
  val maxLongestSide: Int = 1000,
  /**
   * Where the queue and the open stream's state live; null is `noBackupFilesDir/ouo/replay`. Two
   * processes of one app must not share a folder: give each its own.
   */
  val directory: File? = null,
  /** Sends the requests, on a thread of the queue. */
  val transport: Transport = UrlConnectionTransport,
) {
  /** A secure input is always masked, and a mask inside an unmasked subtree wins (PRV-6, PRV-7). */
  val redactionRules: RedactionRules get() = RedactionRules(maskText, maskInputs, maskImages, maskWebViews, maskClasses, strict = true)

  companion object {
    /** The default folder, excluded from device backups. Creates `noBackupFilesDir`: not for the main thread. */
    fun directory(context: Context): File = File(context.noBackupFilesDir, "ouo/replay")
  }
}
