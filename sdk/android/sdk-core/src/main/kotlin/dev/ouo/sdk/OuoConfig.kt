package dev.ouo.sdk

/** A record as `beforeSend` sees it: change what may be changed and return it, or return null to drop it. */
class OuoRecord internal constructor(
  /** `log` (every event, error and log line) or `span`. */
  val type: String,
  /** The event's or span's name. A span can be renamed. */
  var name: String,
  /** The log body; on a span, the message of its error. */
  var body: String,
  val attributes: MutableMap<String, Any>,
)

/** Runs on the SDK's background thread for every record, after URLs were sanitised. */
fun interface OuoBeforeSend {
  fun beforeSend(record: OuoRecord): OuoRecord?
}

/** Gets a URL the SDK already sanitised and returns the one to record. */
fun interface OuoUrlSanitizer {
  fun sanitize(url: String): String
}

/**
 * Names a screen. Gets the Activity or Fragment that is showing; return its name, or null when it
 * is not a screen of its own (a host of fragments or of a Compose navigation graph).
 */
fun interface OuoScreenNamer {
  fun name(screen: Any): String?
}

/** How replay draws the screen. */
enum class OuoReplayMode(internal val wire: String) {
  /** JPEG tiles of what changed. */
  FRAMES("pixel/frames"),
  /** H.264 segments, drawn by the device's encoder. Needs Android 8 (API 26); below it nothing is recorded. */
  VIDEO("pixel/video"),
}

/** When replay takes a frame: on a timer while the screen changes, or once per screen. */
enum class OuoReplayCadence(internal val wire: String) { AUTO("auto"), SESSION("session"), NAVIGATION("navigation") }

/**
 * What [Ouo.start] needs, and everything it lets you change. `start` copies it: later changes have
 * no effect. Nothing here throws; a value out of range is clamped, a missing endpoint or
 * credential leaves the SDK off, and both are logged when [debug] is on.
 */
class OuoConfig(
  /** The collector's OTLP/HTTP base URL, `https://otlp.example.com`. */
  val endpoint: String,
  val projectId: String,
  /** The project's write token: it can send telemetry and read nothing. */
  val projectToken: String,
  /** `service.name`: the app. */
  val serviceName: String,
) {
  /** `service.version`; the installed `versionName` when null. */
  @JvmField var serviceVersion: String? = null
  /** `deployment.environment.name`. */
  @JvmField var environment: String = "production"
  /** More resource attributes. The SDK's own names win. */
  @JvmField var resourceAttributes: Map<String, Any> = emptyMap()
  @JvmField var debug: Boolean = false

  // ---- session ----
  /** Part of the sessions that are recorded, 0 to 1. Errors nobody handled are sent from the others too. */
  @JvmField var sessionSampleRate: Double = 1.0
  @JvmField var inactivityTimeoutMs: Long = 30 * 60_000L
  @JvmField var backgroundTimeoutMs: Long = 15 * 60_000L
  @JvmField var maxSessionDurationMs: Long = 4 * 60 * 60_000L
  /** The user signed in at start, when the app knows it. */
  @JvmField var userId: String? = null
  /** Unhandled errors sent per session that is not sampled. */
  @JvmField var bypassPerSessionCap: Int = 10

  // ---- what is collected ----
  /** Uncaught exceptions, native crashes and foreground terminations. */
  @JvmField var crashes: Boolean = true
  /** The main thread blocked for 2 s or more. */
  @JvmField var hangs: Boolean = true
  /** App start, time to first and full display, slow and frozen frames. */
  @JvmField var vitals: Boolean = true
  /** Activities and Fragments as screens. */
  @JvmField var screens: Boolean = true
  @JvmField var screenNamer: OuoScreenNamer? = null
  @JvmField var taps: Boolean = true
  /** False: a tap says what kind of view it hit, not which. */
  @JvmField var tapLabels: Boolean = true
  @JvmField var lifecycleEvents: Boolean = true
  /** An event for every request that was answered; failed ones and spans are always recorded. */
  @JvmField var requestEvents: Boolean = true

  // ---- requests ----
  /** Backends that get a `traceparent`: URL prefixes (`https://api.example.com`), or `Regex` / `Pattern`. */
  @JvmField var propagateTo: List<Any> = emptyList()
  /** Requests that are not recorded, in the same form. */
  @JvmField var ignoreUrls: List<Any> = emptyList()
  /** Also sends `baggage: session.id=...` to [propagateTo]. */
  @JvmField var sessionBaggage: Boolean = false

  // ---- privacy ----
  /** True: nothing is written or sent until [Ouo.setConsent] grants telemetry. */
  @JvmField var consentRequired: Boolean = false
  @JvmField var beforeSend: OuoBeforeSend? = null
  /** Query parameters whose values are kept. All others are recorded as `REDACTED`. */
  @JvmField var urlQueryAllow: Set<String> = emptySet()
  @JvmField var keepUrlFragment: Boolean = false
  @JvmField var urlSanitizer: OuoUrlSanitizer? = null

  // ---- replay ----
  /** Part of the sampled sessions that are recorded from their start, 0 to 1. */
  @JvmField var replaySampleRate: Double = 0.0
  /** Of the rest, the part that keeps the last [replayBufferSeconds] in memory and sends them on the first unhandled error. */
  @JvmField var replayOnErrorSampleRate: Double = 0.0
  @JvmField var replayBufferSeconds: Double = 60.0
  @JvmField var replayMode: OuoReplayMode = OuoReplayMode.FRAMES
  @JvmField var replayCadence: OuoReplayCadence = OuoReplayCadence.AUTO
  /** Shortest time between two frames, seconds. */
  @JvmField var replayFrameInterval: Double = 1.0
  @JvmField var replayMaskText: Boolean = true
  @JvmField var replayMaskInputs: Boolean = true
  @JvmField var replayMaskImages: Boolean = true
  @JvmField var replayMaskWebViews: Boolean = true
  /** Screens never recorded: a name, or a prefix ending in `*`. */
  @JvmField var replayExcludeScreens: Set<String> = emptySet()

  // ---- delivery ----
  /** Telemetry kept on disk while the device is offline; the oldest goes first. */
  @JvmField var maxOfflineBytes: Long = 5L * 1024 * 1024
  @JvmField var maxRequestBytes: Int = 1024 * 1024
  /** The longest [Ouo.shutdown] keeps sending. */
  @JvmField var shutdownTimeoutMs: Long = 2_000
  /** Internal errors after which the SDK turns itself off. */
  @JvmField var selfDisableThreshold: Int = 20
}
