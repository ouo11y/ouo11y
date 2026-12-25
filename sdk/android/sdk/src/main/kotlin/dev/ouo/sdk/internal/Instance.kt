package dev.ouo.sdk.internal

import android.app.Activity
import android.app.ActivityManager
import android.app.Application
import android.net.TrafficStats
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.util.Log
import android.view.Choreographer
import dev.ouo.replay.core.Logger
import dev.ouo.replay.core.Transport
import dev.ouo.replay.core.UrlConnectionTransport
import dev.ouo.replay.core.basicAuthorization
import dev.ouo.sdk.BuildConfig
import dev.ouo.sdk.OuoLogLevel
import dev.ouo.sdk.OuoSpan
import dev.ouo.sdk.core.Attributes
import dev.ouo.sdk.core.Attrs
import dev.ouo.sdk.core.Consent
import dev.ouo.sdk.core.CrashReport
import dev.ouo.sdk.core.DropCounter
import dev.ouo.sdk.core.ErrorMemory
import dev.ouo.sdk.core.Exceptions
import dev.ouo.sdk.core.Frustration
import dev.ouo.sdk.core.Guard
import dev.ouo.sdk.core.OtlpEncoder
import dev.ouo.sdk.core.Outbox
import dev.ouo.sdk.core.Pipeline
import dev.ouo.sdk.core.ReplayPlan
import dev.ouo.sdk.core.ScreenContext
import dev.ouo.sdk.core.Session
import dev.ouo.sdk.core.SessionManager
import dev.ouo.sdk.core.Settings
import dev.ouo.sdk.core.Severity
import dev.ouo.sdk.core.Store
import dev.ouo.sdk.core.Text
import dev.ouo.sdk.core.ThreadWorker
import dev.ouo.sdk.core.Tracer
import dev.ouo.sdk.core.User
import dev.ouo.sdk.core.UserAttributes
import dev.ouo.sdk.core.Vitals
import dev.ouo.sdk.core.newId
import dev.ouo.replay.OuoReplay
import dev.ouo.signals.Signals
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * One run of the SDK, between `start` and `shutdown`. The constructor and [start] run on the app's
 * thread (usually the main one, in `Application.onCreate`): they touch no file and do no IPC beyond
 * the process's own importance. Everything else is [boot], on the worker.
 */
internal class Instance(
  val app: Application,
  val settings: Settings,
  /** The run before this one in the same process, which may still be sending what is in the same folder. */
  private var previous: Instance? = null,
) {
  private val logger: Logger = if (settings.debug) LogcatLogger else Logger.NONE
  val guard = Guard(settings.selfDisableThreshold, logger)
  val clock = AndroidClock
  val drops = DropCounter()
  val worker = ThreadWorker(guard) { Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND) }
  private val device = Device(app)
  private val main = Handler(Looper.getMainLooper())

  /** One folder per process: two processes of one app never share a file. */
  private val directory: File = run {
    val process = Device.processName(app)
    val name = if (process == app.packageName) "main" else process.removePrefix(app.packageName).replace(Regex("[^A-Za-z0-9_-]"), "_")
    // `noBackupFilesDir` itself reads the disk to make sure the folder is there.
    File(app.applicationInfo.dataDir, "no_backup/ouo/sdk/$name")
  }
  private val store = Store(directory).apply { if (settings.consentRequired) hold() }
  val sanitizer = settings.sanitizer(guard)
  val errors = ErrorMemory(clock)

  val sessions: SessionManager = SessionManager(
    store, worker, clock,
    SessionManager.Limits(settings.inactivityMs, settings.maxDurationMs, settings.backgroundMs),
    settings.sessionSampleRate,
    serviceVersion = { pipeline.serviceVersion },
    onEvent = { e -> pipeline.event(e.name, e.attributes, timeMs = e.timeMs, about = e.session) },
    onChange = ::sessionChanged,
  )
  val pipeline: Pipeline = Pipeline(
    { sessions }, worker, clock, drops, guard, store, sanitizer, settings.beforeSend, settings.bypassCap, settings.maxRequestBytes, logger, { screens.current },
  )
  val tracer = Tracer(pipeline, clock, sanitizer::sanitize)
  val requests = Requests(this)

  val vitals: Vitals? = if (settings.vitals) Vitals({ name, a, at -> pipeline.event(name, a, timeMs = at, body = "") }, clock, worker, { Signals.frameStats() }, ::afterNextFrame) else null
  private val frustration = if (settings.taps) Frustration(clock, worker) { a, at -> pipeline.event("ouo.user_action.frustration", a, timeMs = at) } else null
  val screens: Screens = Screens(settings.screens, settings.screenNamer, guard, clock, ::screenChanged)
  val taps = Touches(guard, clock, settings.taps, settings.tapLabels, { screens.current }, { sessions.touch() }, { a, body, at -> pipeline.event("ui.tap", a, timeMs = at, body = body) }, frustration)

  private val replayDirectory = File(directory, "replay")
  private val recorder: AndroidRecorder? = if (settings.replayEnabled) AndroidRecorder(app, settings, replayDirectory, transport(), { device.resource(settings) }) else null
  val replay: ReplayPlan? = recorder?.let { r ->
    ReplayPlan(r, worker, settings.replaySampleRate, settings.replayOnErrorSampleRate, settings.replayExcludeScreens) { reason ->
      pipeline.event("ouo.replay.hidden", mapOf("ouo.replay.hidden_reason" to reason))
    }
  }

  private var stopNetwork: () -> Unit = {}
  private val booted = AtomicBoolean()
  private val stopped = AtomicBoolean()
  private var replayConsent = !settings.consentRequired
  private val attributeLock = Any()
  private var session: Attrs = emptyMap()
  private var globals: Attrs = emptyMap()
  @Volatile private var onStopped: (Instance) -> Unit = {}

  // ---- start ----

  fun start(onStopped: (Instance) -> Unit) {
    this.onStopped = onStopped
    Hooks.guard = guard
    guard.onDisable = { main.post { teardown() } }
    if (settings.consentRequired) pipeline.consent = Consent.PENDING
    pipeline.serviceVersion = settings.serviceVersion ?: "unknown"
    pipeline.onBypass = { a -> if (a["ouo.exception.kind"] != "native" && a["ouo.exception.kind"] != "termination") unhandled(a) }
    // Before the worker has anything to do: it loads what these say where to find.
    Signals.writes = !settings.consentRequired
    Signals.prepare(app, File(directory, "signals"))
    // Before `boot`, which puts it on the record, and its user on the disk.
    sessions.start(foreground = inFront(), initialUser = settings.userId?.let { User(it) })
    // First in the queue: records made from here on wait behind it.
    worker.post { boot() }

    if (settings.crashes) {
      Signals.onCrash = ::crashed
      Signals.onSurvived = ::survived
    }
    val s = sessions.last()
    Signals.install(s?.id ?: "", s?.startedAt ?: clock.now(), settings.crashes, if (settings.hangs) ::hang else null)
    app.registerActivityLifecycleCallbacks(lifecycle)
    Signals.attachCurrent(null)
    logger.log("started ${BuildConfig.SDK_VERSION}, endpoint ${settings.endpoint}, project ${settings.projectId}")
  }

  /** On the worker, once: the previous run's end, this run's start, then what waited for them. */
  private fun boot() {
    // Until it ended it writes and deletes in the same folder.
    previous?.worker?.awaitEnd(ENDED_MS)
    previous = null
    Targets.installCompose()
    pipeline.serviceVersion = settings.serviceVersion ?: device.version.first ?: "unknown"
    pipeline.encoder = OtlpEncoder(device.resource(settings), SDK_NAME, BuildConfig.SDK_VERSION, SCHEMA_URL)
    pipeline.outbox = Outbox(
      File(directory, "outbox"), settings.tracesUrl, settings.logsUrl, basicAuthorization(settings.projectId, settings.projectToken),
      transport(), drops, settings.maxOfflineBytes, logger,
    )
    booted.set(true)
    val context = ScreenContext.parse(store.read(ScreenContext.FILE))
    Signals.awaitExitRecord(EXIT_RECORD_MS)
    Signals.load()
    val reports = generateSequence { Signals.takePendingReport() }.mapNotNull(CrashReport::parse).filter { settings.crashes }.toList()
    for (e in sessions.resolve(reports.firstOrNull()?.marker)) pipeline.event(e.name, e.attributes, timeMs = e.timeMs, about = e.session, now = true)
    for (r in reports) previousRun(r, context)
    recorder?.previousExit = if (reports.isEmpty()) null else "crash"
    replay?.session(sessions.active())
    if (replayAllowed()) replay?.allow(true)
    stopNetwork = device.watchNetwork { worker.post { sendNow() } }
    sendNow()
  }

  private fun previousRun(r: CrashReport, context: ScreenContext?) {
    val a = LinkedHashMap(r.attributes())
    if (!a.containsKey("session.id")) a["session.id"] = sessions.lastId()
    a["ouo.device.locale"] = java.util.Locale.getDefault().toLanguageTag()
    if (context != null && context.sessionId == a["session.id"]) {
      if (context.screen.isNotEmpty()) a["app.screen.name"] = context.screen
      context.events?.let { a["ouo.last_events"] = it }
    }
    pipeline.event("exception", a, Severity.ERROR, r.timestampMs, previousRun = true, now = true)
  }

  private fun transport(): Transport = Transport { request ->
    // StrictMode reports sockets without a tag.
    val before = TrafficStats.getThreadStatsTag()
    TrafficStats.setThreadStatsTag(SOCKET_TAG)
    try {
      UrlConnectionTransport.send(request)
    } finally {
      TrafficStats.setThreadStatsTag(before)
    }
  }

  private fun inFront(): Boolean =
    ActivityManager.RunningAppProcessInfo().also { ActivityManager.getMyMemoryState(it) }.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND

  // ---- session, screens, lifecycle ----

  private fun sessionChanged(s: Session?) {
    if (s != null) Signals.setSession(s.id, s.startedAt)
    // Off the session's lock: the plan has its own.
    if (booted.get()) worker.post { replay?.session(s) }
  }

  private fun screenChanged(from: String, to: String, startAt: Long?) {
    // First: a never-record screen stops capture before anything else runs for it.
    replay?.screen(to)
    pipeline.event("navigation", mapOf("url.path" to sanitizer.sanitize("/$to"), "ouo.navigation.from" to if (from.isEmpty()) "" else "/$from", "ouo.navigation.kind" to "screen"))
    sessions.touch()
    vitals?.navigated(to, startAt)
  }

  /** The activities, not their number: one that started before the SDK did still stops. */
  private val started = java.util.Collections.newSetFromMap(java.util.WeakHashMap<Activity, Boolean>())
  private var launched = false

  private val lifecycle = object : ActivityCallbacks() {
    override fun onActivityPreCreated(activity: Activity, savedInstanceState: android.os.Bundle?) = creating(activity)

    override fun onActivityCreated(activity: Activity, savedInstanceState: android.os.Bundle?) {
      creating(activity)
      guard.run("activity.created") { screens.created(activity) }
    }

    private fun creating(a: Activity) {
      guard.run("activity.creating") {
        if (!launched) {
          launched = true
          launch()
        }
        screens.starting(a)
      }
    }

    override fun onActivityStarted(activity: Activity) {
      guard.run("activity.started") {
        screens.starting(activity)
        started.add(activity)
        foreground()
      }
    }

    override fun onActivityResumed(activity: Activity) {
      guard.run("activity.resumed") {
        recorder?.activity = java.lang.ref.WeakReference(activity)
        taps.attach(activity)
        screens.resumed(activity)
        // An app that names no screen still has a launch.
        afterNextFrame { at -> vitals?.firstFrame(at, screens.current.ifEmpty { null }) }
      }
    }

    override fun onActivityPaused(activity: Activity) {
      guard.run("activity.paused") { screens.paused(activity) }
    }

    override fun onActivityStopped(activity: Activity) {
      guard.run("activity.stopped") {
        started.remove(activity)
        // A rotation stops the only activity and starts it again.
        if (started.isEmpty() && !activity.isChangingConfigurations) background()
      }
    }

    override fun onActivityDestroyed(activity: Activity) {
      guard.run("activity.destroyed") {
        taps.detach(activity)
        screens.destroyed(activity)
      }
    }
  }

  private var inForeground = false

  private fun launch() {
    val info = Signals.appStart(clock.now())
    vitals?.launched(info["type"] as String, (info["processStartMs"] as Double).toLong())
  }

  private fun foreground() {
    if (inForeground) return
    inForeground = true
    sessions.foreground()
    vitals?.foreground()
    lifecycleEvent("foreground")
    worker.post { sendNow() }
  }

  private fun background() {
    inForeground = false
    lifecycleEvent("background")
    vitals?.background()
    sessions.background()
    // The process can be killed from here on: everything is on disk within moments.
    worker.post {
      pipeline.saveContext()
      pipeline.persist()
      sendNow()
    }
  }

  private fun lifecycleEvent(state: String) {
    if (settings.lifecycleEvents) pipeline.event("app.lifecycle", mapOf("ouo.app.state" to state), body = "app $state")
  }

  /** Main thread. Calls back with the time the frame being prepared was drawn: a message posted from a frame callback runs after that frame's layout and draw. */
  private fun afterNextFrame(callback: (Long) -> Unit) = onMain {
    Choreographer.getInstance().postFrameCallback { main.postAtFrontOfQueue { guard.run("frame") { callback(clock.now()) } } }
  }

  fun onMain(block: () -> Unit) {
    if (Looper.myLooper() == Looper.getMainLooper()) block() else main.post { guard.run("main") { if (!stopped.get()) block() } }
  }

  // ---- errors ----

  fun captureError(t: Throwable, attributes: Map<String, Any>, manual: Boolean) {
    // A manual report is always a record; `withSpan` does not repeat it.
    if (manual) errors.report(t)
    val own = Attributes.fromApp(attributes, drops, Attributes.EXCEPTION_SETTABLE)
    val link = errors.link(t, tracer.active())
    val a = LinkedHashMap<String, Any>()
    a["ouo.exception.handled"] = true
    a.putAll(own)
    link?.let { a["ouo.exception.trace_link"] = it.second }
    val screen = screens.current
    pipeline.event("exception", a, Severity.ERROR, span = link?.first) { m ->
      // The stack is printed on the worker: a deep one takes milliseconds.
      for ((k, v) in Exceptions.attributes(t, manual)) m.putIfAbsent(k, v)
      errorContext(m, screen)
    }
  }

  private fun errorContext(m: MutableMap<String, Any>, screen: String) {
    if (screen.isNotEmpty()) m["app.screen.name"] = screen
    (m["session.id"] as? String)?.let(pipeline.recent::json)?.let { m["ouo.last_events"] = it }
    device.addErrorContext(m)
  }

  /** The hang is over. From the watchdog, through the main thread. */
  private fun hang(json: String) {
    guard.run("hang") {
      val r = CrashReport.parse(json) ?: return@run
      val screen = screens.current
      pipeline.event("exception", r.attributes(), Severity.ERROR, r.timestampMs) { errorContext(it, screen) }
    }
  }

  private fun unhandled(a: Attrs) {
    replay?.capture(if (a["ouo.exception.kind"] == "hang") "hang" else "error")
    frustration?.error()
  }

  /** On the crashing thread, after the report was written: the process has moments left. Bounded, and never waits for the network for long. */
  private fun crashed() {
    guard.run("crash") {
      frustration?.error()
      replay?.capture("crash")
      recorder?.crashed(CRASH_REPLAY_MS)
      worker.await(CRASH_FLUSH_MS) {
        pipeline.saveContext()
        pipeline.persist()
      }
      // An app that crashes on every start would never live long enough to report it.
      if (booted.get() && pipeline.consent == Consent.GRANTED && android.os.SystemClock.uptimeMillis() - Process.getStartUptimeMillis() < EARLY_CRASH_MS) {
        val sent = CountDownLatch(1)
        pipeline.outbox.drain { sent.countDown() }
        sent.await(CRASH_SEND_MS, TimeUnit.MILLISECONDS)
      }
    }
  }

  /** The app's own handler kept the process: an error like any other, not the session's end. */
  private fun survived(json: String) {
    guard.run("survived") {
      val r = CrashReport.parse(json) ?: return@run
      val screen = screens.current
      val a = r.attributes() + mapOf("ouo.exception.kind" to "uncaught", "ouo.exception.fatal" to false)
      pipeline.event("exception", a, Severity.ERROR, r.timestampMs) { errorContext(it, screen) }
    }
  }

  // ---- the public API's work ----

  fun customEvent(name: String, attributes: Map<String, Any>, body: String?) {
    if (name.isEmpty()) return drops.count("log", "invalid")
    if (Attributes.isReserved(name)) return drops.count("log", "reserved_name")
    pipeline.event(name, Attributes.fromApp(attributes, drops) + ("ouo.event.custom" to true), body = body ?: name, span = tracer.active())
  }

  fun log(level: OuoLogLevel, message: String, attributes: Map<String, Any>) {
    val a = LinkedHashMap(Attributes.fromApp(attributes, drops))
    a["message"] = message.take(1024)
    pipeline.event("log", a, Severity.valueOf(level.name), body = message, span = tracer.active())
  }

  fun startSpan(name: String, attributes: Map<String, Any>, parent: OuoSpan?): OuoSpan {
    val live = tracer.start(name, Attributes.fromApp(attributes, drops), parent = parent?.live?.ids ?: tracer.active())
    return OuoSpan(live, this)
  }

  fun feedback(message: String, contact: String?, screenshot: Boolean): String? {
    val text = Text.cut(message.trim(), FEEDBACK_BYTES)
    if (text.isEmpty()) return null
    // First: after an idle time this starts the session the feedback lands on.
    sessions.touch()
    val id = newId()
    val a = linkedMapOf<String, Any>("ouo.feedback.message" to text, "ouo.feedback.id" to id)
    contact?.trim()?.takeIf { it.isNotEmpty() }?.let { a["ouo.feedback.contact"] = Text.cut(it, FEEDBACK_BYTES) }
    val frame = screenshot && replay?.recording == true
    if (frame) a["ouo.feedback.screenshot"] = true
    val screen = screens.current
    if (screen.isNotEmpty()) a["app.screen.name"] = screen
    pipeline.event("feedback", a, body = text) { m -> (m["session.id"] as? String)?.let(pipeline.recent::json)?.let { m["ouo.last_events"] = it } }
    if (frame) replay?.frame()
    return id
  }

  fun setAttributes(attributes: Map<String, Any>) = synchronized(attributeLock) {
    val merged = LinkedHashMap(session)
    val (clean, refused) = UserAttributes.clean(attributes, Int.MAX_VALUE)
    var over = 0
    for ((k, v) in clean) {
      val key = UserAttributes.PREFIX + k
      if (key in merged || merged.size < UserAttributes.MAX_KEYS) merged[key] = v else over++
    }
    drops.count("attribute", "invalid", (refused + over).toLong())
    session = merged
    pipeline.appAttributes = globals + session
  }

  fun removeAttribute(key: String) = synchronized(attributeLock) {
    session = session - (UserAttributes.PREFIX + key)
    pipeline.appAttributes = globals + session
  }

  fun setGlobalAttributes(attributes: Map<String, Any>) {
    val clean = Attributes.fromApp(attributes, drops)
    synchronized(attributeLock) {
      globals = clean
      pipeline.appAttributes = globals + session
    }
  }

  // ---- consent ----

  private fun replayAllowed() = replayConsent && pipeline.consent == Consent.GRANTED

  @Synchronized
  fun setConsent(telemetry: Consent, replayAllowed: Boolean) {
    replayConsent = replayAllowed
    val before = pipeline.consent
    if (telemetry == Consent.DENIED) {
      // At once: nothing is recorded from here on. The deletes follow on the worker, in order.
      pipeline.consent = Consent.DENIED
      Signals.writes = false
      sessions.forget()
      worker.post {
        pipeline.discard()
        pipeline.outbox.clear()
        store.hold()
        store.clear(listOf(SessionManager.SESSION, SessionManager.USER, ScreenContext.FILE))
        File(directory, "signals").listFiles()?.forEach { it.delete() }
        denyReplay()
      }
      return
    }
    pipeline.consent = Consent.GRANTED
    Signals.writes = true
    sessions.resume(foreground = inFront())
    worker.post {
      if (pipeline.consent != Consent.GRANTED) return@post
      store.allow()
      pipeline.persist()
      replay?.session(sessions.active())
      if (this.replayAllowed()) replay?.allow(true) else denyReplay()
      if (before != Consent.GRANTED) sendNow()
    }
  }

  /** Also when this run records no replay: an earlier one may have. */
  private fun denyReplay() {
    if (replay != null) replay.allow(false) else OuoReplay.discardPending(app, replayDirectory)
  }

  // ---- delivery and the end ----

  /** On the worker. */
  private fun sendNow() {
    if (pipeline.consent != Consent.GRANTED) return
    recorder?.drops()?.forEach { (reason, n) -> drops.count("replay", reason, n) }
    pipeline.reportDrops()
    pipeline.persist()
    pipeline.outbox.drain()
  }

  /**
   * [block] once, whoever comes first: the returned function or the deadline. The deadline is the
   * main looper's, not the worker's: a worker that failed cannot call back. [block] never runs on
   * the main thread by it.
   */
  private fun within(ms: Long, block: () -> Unit): () -> Unit {
    val done = AtomicBoolean()
    val late = Runnable { if (done.compareAndSet(false, true)) Thread(block, "ouo-late").apply { isDaemon = true }.start() }
    main.postDelayed(late, ms)
    return {
      if (done.compareAndSet(false, true)) {
        main.removeCallbacks(late)
        block()
      }
    }
  }

  fun flush(done: () -> Unit) {
    val answer = within(FLUSH_MS, done)
    worker.post {
      if (pipeline.consent != Consent.GRANTED) return@post answer()
      pipeline.saveContext()
      pipeline.reportDrops()
      pipeline.persist()
      val waiting = java.util.concurrent.atomic.AtomicInteger(if (recorder == null) 1 else 2)
      val one = { if (waiting.decrementAndGet() == 0) answer() }
      recorder?.flush(one)
      pipeline.outbox.drain(one)
    }
  }

  fun shutdown(done: () -> Unit) {
    if (!stopped.compareAndSet(false, true)) return done()
    val finish = within(settings.shutdownTimeoutMs) {
      pipeline.open = false
      // `boot` may still be waiting in the queue: then the outbox is closed behind it.
      if (booted.get()) runCatching { pipeline.outbox.close() } else worker.post { pipeline.outbox.close() }
      worker.close()
      done()
    }
    // Each on its own: one that fails does not keep the others from ending.
    guard.run("shutdown.replay") { replay?.close(sessionEnd = true) }
    unhook()
    guard.run("shutdown.session") {
      vitals?.background()
      sessions.shutdown()
    }
    worker.post {
      // What an earlier run left waits for the user's answer too.
      if (pipeline.consent != Consent.GRANTED) return@post finish()
      pipeline.reportDrops()
      pipeline.persist()
      if (recorder == null) pipeline.outbox.drain(finish) else recorder.flush { pipeline.outbox.drain(finish) }
    }
  }

  /** The SDK turned itself off (ERR-6): nothing it holds is sent, nothing it hooked stays. */
  private fun teardown() {
    if (!stopped.compareAndSet(false, true)) return
    abandon()
    onStopped(this)
  }

  /** Nothing goes on, also when [shutdown] failed half way: the next run waits for this one's end. */
  fun abandon() {
    pipeline.open = false
    runCatching { recorder?.stop(false) }
    runCatching { unhook() }
    worker.close()
    if (booted.get()) runCatching { pipeline.outbox.close() }
  }

  private fun unhook() {
    app.unregisterActivityLifecycleCallbacks(lifecycle)
    runCatching { Signals.uninstall() }
    val views = Runnable {
      runCatching { taps.close() }
      runCatching { screens.close() }
    }
    if (Looper.myLooper() == Looper.getMainLooper()) views.run() else main.post(views)
    runCatching { stopNetwork() }
    if (Hooks.guard === guard) Hooks.guard = null
  }

  private object LogcatLogger : Logger {
    override fun log(message: String) {
      Log.d("ouo", message)
    }

    override fun warn(message: String) {
      Log.w("ouo", message)
    }
  }

  private companion object {
    const val SCHEMA_URL = "https://opentelemetry.io/schemas/client-side-dev/0.1.0-dev"
    const val SOCKET_TAG = 0x6f756f
    const val FEEDBACK_BYTES = 4096
    const val CRASH_REPLAY_MS = 500L
    const val CRASH_FLUSH_MS = 500L
    const val CRASH_SEND_MS = 1_000L
    const val EARLY_CRASH_MS = 10_000L
    const val FLUSH_MS = 10_000L
    const val EXIT_RECORD_MS = 1_000L
    const val ENDED_MS = 10_000L
  }
}
