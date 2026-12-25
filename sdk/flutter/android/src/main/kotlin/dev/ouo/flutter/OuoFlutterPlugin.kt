package dev.ouo.flutter

import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import dev.ouo.replay.core.Logger
import dev.ouo.replay.core.ReplayEndReason
import dev.ouo.signals.Signals
import io.flutter.embedding.engine.plugins.FlutterPlugin
import io.flutter.embedding.engine.plugins.activity.ActivityAware
import io.flutter.embedding.engine.plugins.activity.ActivityPluginBinding
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel
import io.flutter.plugin.common.StandardMethodCodec
import java.io.File
import java.util.Locale
import java.util.concurrent.Executors

/**
 * The native half of `ouo11y_flutter`: crashes, hangs and the app start from sdk/android ([Signals]),
 * and the replay queue. The contract is `doc/native-contract.md`. One instance per Flutter engine;
 * the engine that owns the SDK is the only one whose calls do anything. Main thread only. Nothing it
 * does throws into the app.
 */
class OuoFlutterPlugin : FlutterPlugin, MethodChannel.MethodCallHandler, ActivityAware, EngineClient {
  private var channel: MethodChannel? = null
  private var early: MethodChannel? = null
  @Volatile private var context: Context? = null
  private var attached = false

  /** When this engine could first show something (epoch ms): the start of a warm launch. */
  private var screenAt: Long? = null

  @Volatile override var hasScreen = false
    private set

  // ---- engine and activity ----

  override fun onAttachedToEngine(binding: FlutterPlugin.FlutterPluginBinding) {
    context = binding.applicationContext
    channel = MethodChannel(binding.binaryMessenger, CHANNEL).also { it.setMethodCallHandler(this) }
    // Off the main thread: it is busy with the first frame, and a crash there counts too.
    early = MethodChannel(binding.binaryMessenger, "$CHANNEL/early", StandardMethodCodec.INSTANCE, binding.binaryMessenger.makeBackgroundTaskQueue()).also {
      it.setMethodCallHandler { call, result ->
        guarded { arm(Args(call.arguments)) }
        result.success(null)
      }
    }
  }

  /** The channel goes first: it must not be called once the engine is gone. */
  override fun onDetachedFromEngine(binding: FlutterPlugin.FlutterPluginBinding) {
    channel?.setMethodCallHandler(null)
    channel = null
    early?.setMethodCallHandler(null)
    early = null
    hasScreen = false
    guarded { giveBack() }
  }

  override fun onAttachedToActivity(binding: ActivityPluginBinding) {
    hasScreen = true
    if (screenAt == null) screenAt = System.currentTimeMillis()
    // As early as an engine with a screen exists, before `onStart`. Not in `onAttachedToEngine`:
    // `Signals.init` takes the previous run's crash report off the disk, and a process that only
    // runs a background engine ends without anyone to hand it to.
    context?.let { app -> io { Signals.init(app) } }
    guarded { ownership.screenArrived(this) }
  }

  override fun onReattachedToActivityForConfigChanges(binding: ActivityPluginBinding) {
    hasScreen = true
  }

  override fun onDetachedFromActivityForConfigChanges() {
    hasScreen = false
  }

  override fun onDetachedFromActivity() {
    hasScreen = false
  }

  // ---- ownership ----

  override fun ownershipAvailable() = send("onOwnershipAvailable", null)

  private fun giveBack() {
    if (ownership.owner === this) replay?.end(ReplayEndReason.STOP)
    ownership.release(this)
  }

  private fun send(method: String, arguments: Any?) {
    guarded { channel?.invokeMethod(method, arguments) }
  }

  // ---- calls from Dart ----

  override fun onMethodCall(call: MethodCall, result: MethodChannel.Result) {
    val answer = Answer(result)
    try {
      handle(call.method, Args(call.arguments), answer)
    } catch (e: Throwable) {
      replay?.count("replay.errors")
      answer.now(null)
    }
  }

  private fun handle(method: String, args: Args, answer: Answer) {
    val app = context ?: return answer.now(null)
    if (method == "attach") return attach(app, args, answer)
    if (ownership.owner !== this) return answer.now(null)
    val replay = replay ?: return answer.now(null)
    when (method) {
      "installCrash" -> {
        val session = args.string("sessionId")
        val startedAt = args.time("startedAtMs")
        if (session == null || startedAt == null) return answer.now(null)
        io(answer) { installCrash(session, startedAt) }
      }
      "stopCrash" -> io(answer) {
        unwantedCrash = File(app.noBackupFilesDir, "ouo/signals/crash.json")
        // `run.json` cannot be stopped: the next launch drops what it says of this session.
        Signals.setSession("consent-withdrawn", 0)
        true
      }
      "setSession" -> {
        val session = args.string("sessionId")
        val startedAt = args.time("startedAtMs")
        if (session != null && startedAt != null) io { Signals.setSession(session, startedAt) }
        answer.now(null)
      }
      "errorContext" -> io(answer) { ErrorContext.read(app) }
      "replayStart" -> answer.now(replay.start(args))
      "replayFrame" -> answer.now(Picture.of(args)?.let { replay.frame(it) })
      "replayTouch" -> {
        touchOf(args)?.let { replay.touch(it) }
        answer.now(null)
      }
      "replayGap" -> {
        replay.gap()
        answer.now(null)
      }
      "replayRotate" -> {
        args.string("sessionId")?.let { replay.rotate(it) }
        answer.now(null)
      }
      "replayCapture" -> {
        replay.capture(args.string("trigger") ?: "")
        answer.now(null)
      }
      "replaySetViewId" -> {
        args.string("id")?.let { replay.setViewId(it) }
        answer.now(null)
      }
      "replayEnd" -> {
        replay.end(if (args.string("reason") == ReplayEndReason.SESSION_END.wire) ReplayEndReason.SESSION_END else ReplayEndReason.STOP)
        answer.now(null)
      }
      "replayDiscard" -> replay.discard { answer.later(null) }
      "replayFlush" -> replay.flush { answer.later(null) }
      "replayDiagnostics" -> answer.now(replay.diagnostics())
      "detach" -> {
        giveBack()
        answer.now(null)
      }
      else -> answer.notImplemented()
    }
  }

  /** The first Dart start of the process, before its `attach`. Any thread. */
  private fun arm(args: Args) {
    val session = args.string("sessionId") ?: return
    val startedAt = args.time("startedAtMs") ?: return
    val app = context ?: return
    if (!hasScreen) return
    io {
      Signals.init(app)
      if (!crashInstalled) installCrash(session, startedAt)
    }
  }

  private fun attach(app: Context, args: Args, answer: Answer) {
    val first = when (val a = ownership.attach(this)) {
      Ownership.Answer.OtherEngine -> return answer.now(mapOf("granted" to false, "reason" to "other_engine"))
      Ownership.Answer.Headless -> return answer.now(mapOf("granted" to false, "reason" to "headless"))
      is Ownership.Answer.Granted -> a.first
    }
    // A hot restart: the Dart side that fed this stream is gone.
    replay?.end(ReplayEndReason.STOP)
    // The second runtime of an engine (hot restart) starts now.
    val now = System.currentTimeMillis()
    val startedAt = if (attached) now else screenAt ?: now
    attached = true
    val session = args.string("sessionId")
    val sessionStart = args.time("startedAtMs")
    io {
      Signals.init(app)
      val report = Signals.takePendingReport()
      if (first && session != null && sessionStart != null) installCrash(session, sessionStart)
      // Asking for this folder reads the disk. `ouo/replay` is that of the native recorders too.
      val files = File(app.noBackupFilesDir, "ouo")
      val known = mutableMapOf<String, Any?>(
        "granted" to true,
        "firstAttach" to first,
        "directory" to File(files, "flutter").apply { mkdirs() }.path,
        "appStart" to Signals.appStart(startedAt),
        "resource" to resource(),
        "simulator" to isEmulator(),
        "locale" to Locale.getDefault().toLanguageTag(),
      )
      main.post {
        if (replay == null) replay = ReplayFeed(File(files, "replay"), compose, MainTicker(), ::logger)
        if (report != null) pendingReport = report
        if (channel == null) return@post
        pendingReport?.let { known["pendingReport"] = it }
        pendingReport = null
        answer.now(known)
      }
    }
  }

  /** Answers once, on the main thread, and never after the engine is gone. */
  private inner class Answer(private val result: MethodChannel.Result) {
    private var done = false

    fun now(value: Any?) = once { result.success(value) }

    fun notImplemented() = once { result.notImplemented() }

    fun later(value: Any?) {
      main.post { now(value) }
    }

    private fun once(send: () -> Unit) {
      if (done || channel == null) return
      done = true
      guarded(send)
    }
  }

  private fun io(answer: Answer, body: () -> Any?) = io { answer.later(runCatching(body).getOrNull()) }

  private companion object {
    const val CHANNEL = "dev.ouo/flutter"
    const val TAG = "ouo"

    val main = Handler(Looper.getMainLooper())
    val ownership = Ownership()

    /** What reads or writes files for the crash side, in call order. */
    val worker = Executors.newSingleThreadExecutor { r -> Thread(r, "ouo-flutter").apply { isDaemon = true } }
    val compose = Executors.newSingleThreadExecutor { r -> Thread(r, "ouo-replay-compose").apply { isDaemon = true } }

    /** Made by the first `attach`, whose answer comes before any replay call. Main thread, and the one that crashes. */
    @Volatile var replay: ReplayFeed? = null

    /** The previous run's report, until a Dart side has received it. Main thread. */
    var pendingReport: String? = null

    private var crashInstalled = false

    /** Set after a withdrawn consent: where `Signals` writes a report nobody may keep. */
    @Volatile private var unwantedCrash: File? = null

    /** On [worker]. Signals writes the report first, then the replay gets a moment, then whoever was there before. */
    fun installCrash(session: String, startedAt: Long): Boolean {
      unwantedCrash = null
      if (!crashInstalled) {
        crashInstalled = true
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        if (previous != null) {
          Thread.setDefaultUncaughtExceptionHandler { thread, error ->
            // `Signals` cannot be taken out of the chain; it wrote its report just before this.
            guarded { unwantedCrash?.delete() ?: replay?.crashed(500) }
            previous.uncaughtException(thread, error)
          }
        }
      }
      // One watchdog per process; its report goes to whoever owns the SDK when the hang is over.
      return Signals.install(session, startedAt) { report -> (ownership.owner as? OuoFlutterPlugin)?.send("onHang", mapOf("report" to report)) }
    }

    fun io(body: () -> Unit) {
      guarded { worker.execute { guarded(body) } }
    }

    fun guarded(body: () -> Unit) {
      try {
        body()
      } catch (e: Throwable) {
        Log.w(TAG, "[flutter] ${e.javaClass.simpleName}: ${e.message}")
      }
    }

    fun logger(enabled: Boolean): Logger = if (!enabled) Logger.NONE else object : Logger {
      override fun log(message: String) {
        Log.d(TAG, "[replay] $message")
      }

      override fun warn(message: String) {
        Log.w(TAG, "[replay] $message")
      }
    }

    fun resource(): Map<String, Any> = mapOf(
      "os.name" to "Android",
      "os.version" to Build.VERSION.RELEASE,
      "device.manufacturer" to Build.MANUFACTURER,
      "device.model.identifier" to Build.MODEL,
      "device.model.name" to Build.MODEL,
    )

    fun isEmulator(): Boolean =
      Build.FINGERPRINT.startsWith("generic") || Build.HARDWARE in setOf("goldfish", "ranchu") || Build.PRODUCT.startsWith("sdk_")
  }

  private class MainTicker : Ticker {
    private var next: Runnable? = null

    override fun start(everyMs: Long, tick: () -> Unit) {
      stop()
      next = object : Runnable {
        override fun run() {
          guarded(tick)
          if (next === this) main.postDelayed(this, everyMs)
        }
      }.also { main.postDelayed(it, everyMs) }
    }

    override fun stop() {
      next?.let { main.removeCallbacks(it) }
      next = null
    }
  }
}
