package dev.ouo.replay

import android.app.Activity
import android.app.ActivityManager
import android.app.Application
import android.content.Context
import android.graphics.Bitmap
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.View
import android.view.ViewTreeObserver
import android.view.animation.AnimationUtils
import dev.ouo.replay.core.Box
import dev.ouo.replay.core.CapturePacer
import dev.ouo.replay.core.FrameReason
import dev.ouo.replay.core.Logger
import dev.ouo.replay.core.RedactionPlanner
import dev.ouo.replay.core.ReplayEndReason
import dev.ouo.replay.core.ReplayTrigger
import dev.ouo.replay.core.Touch
import java.lang.ref.WeakReference
import java.util.concurrent.CountDownLatch
import java.util.Collections
import java.util.WeakHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.abs

/**
 * Owns the capture loop (docs/specs/mobile-replay.md, "Capture rules (Android)"):
 *
 * - The windows' `OnDrawListener`s set a dirty flag: in `session` cadence a frame is taken at most
 *   once per interval and only when a window drew since the last one, so a static screen costs
 *   neither a copy nor a hash. The [CapturePacer] adds the navigation cadence, settle time, retries
 *   and the 100 ms per second time bank of the main-thread work.
 * - A frame is every visible window of the app ([WindowSpy.targets]): the activity, and the dialogs,
 *   sheets, popups and menus over it, each with the masks of its own view tree.
 * - On the main thread: the walks and their masks, the `PixelCopy` requests, and when the copies
 *   are done a second walk. **Masking fails closed**: a frame whose masks differ between the two
 *   walks (a masked view moved or scrolled while the GPU copied) is dropped, and a window over the
 *   activity that cannot be read or copied is a black rectangle.
 * - On the compose thread: masks painted black, then the [OtlpPipeline]: the format adapter, the
 *   segments and chunks of the client SDK spec and the disk queue. One capture in flight.
 * - Background (no started activity): capture stops and the chunk is closed; foreground resumes
 *   with an immediate full frame. Touches are recorded but never trigger a capture.
 *
 * Failure isolation (client SDK spec ERR-1): every callback the platform or an executor runs here
 * (draw listener, handler runnables, lifecycle callbacks, the copy's completion, compose-thread
 * blocks) catches `Throwable`, counts it and drops the frame; after [FAULT_LIMIT] of them capture
 * stops for this recorder (ERR-6).
 */
internal class ReplayRecorder(private val app: Application, private val config: OuoReplayConfig, activity: Activity?) {
  private val logger = logger(config.debug)
  private val main = Handler(Looper.getMainLooper())
  private val planner = RedactionPlanner(config.redactionRules)
  private val walker = ViewWalker(maskTagId = config.maskTagId, coverOwnDrawing = config.coverOwnDrawing)
  private val capturer = ScreenCapturer(config.maxLongestSide, config.jpegQuality)
  private val faults = AtomicInteger()
  private val maskDrops = AtomicInteger()

  /** Null when it could not be made: nothing is recorded. */
  private val pipeline: OtlpPipeline? =
    try {
      OtlpPipeline(app, config, config.otlp, capturer, logger)
    } catch (e: Throwable) {
      faults.incrementAndGet()
      null
    }

  /** Stopped for good, or never started (no pipeline, no session id). */
  private var stopped = pipeline == null
  val mode = config.otlp.cadence.resolved(totalMemory(app))
  private val pacer = CapturePacer(mode, config.frameInterval.let { if (it.isFinite()) it else 1.0 })
  private val touches = TouchRecorder({ app.resources.displayMetrics.density }) { t -> handle(t) }

  // Main thread from here on.
  private var current = WeakReference(activity)
  // Whether the app is in the foreground now: the host may start replay from the background (a
  // headless task), when Expo still reports the last activity.
  // The activities themselves, not their number: one that started before this recorder and stops
  // now (a splash screen) must not count for the one that is showing.
  private val started = Collections.newSetFromMap(WeakHashMap<Activity, Boolean>()).apply { if (activity != null && isVisible()) add(activity) }
  @Volatile var isRecording = false
    private set
  private var pausedByHost = false
  private var inFlight = false
  private var dirty = true

  /** A draw listener, and the observer it is on: a dialog shown again has the same root view and a new observer. */
  private class Watch(val observer: ViewTreeObserver, val listener: ViewTreeObserver.OnDrawListener)

  /** The root views of the windows in the frame, watched for draws. */
  private var observed: Map<View, Watch> = emptyMap()
  private val pass = Runnable { safely("pass") { captureIfDue() } }
  private val keepAlive = object : Runnable {
    override fun run() {
      safely("tick") {
        if (!isRecording) return@safely
        val p = pipeline ?: return@safely
        if (!p.isActive) {
          // The store refused a chunk or the stream disabled itself: the end record is out.
          logger.warn("replay stopped: the stream ended")
          stopped = true
          stopCapture()
          return@safely
        }
        p.tick()
        // A dialog or a popup that opens or closes over a still screen draws nothing the old
        // windows' listeners hear.
        WindowSpy.targets(current.get()).takeIf { it.isNotEmpty() }?.let(::watch)
        schedule()
        main.postDelayed(this, 1000)
      }
    }
  }

  /**
   * Runs a main-thread callback so that nothing it throws reaches the app. A capture that failed
   * half-way is abandoned (the frame is dropped), and past [FAULT_LIMIT] capture stops.
   */
  private inline fun safely(seam: String, block: () -> Unit) {
    try {
      block()
    } catch (e: Throwable) {
      try {
        fault(seam, e)
        abandon()
        inFlight = false
        dirty = true
        // Posted: a draw listener cannot be removed from inside the draw it is called in.
        if (faults.get() >= FAULT_LIMIT) main.post { runCatching { disable() } } else schedule()
      } catch (ignored: Throwable) {
      }
    }
  }

  private fun fault(seam: String, e: Throwable) {
    faults.incrementAndGet()
    // The class only: a message could hold what was on screen (ERR-8).
    logger.warn("$seam failed: ${e.javaClass.simpleName}")
  }

  /** Too many errors: capture stops and the stream ends with reason `error`. */
  private fun disable() {
    if (stopped) return
    stopped = true
    logger.warn("replay disabled after ${faults.get()} errors")
    stopCapture()
    pipeline?.end(ReplayEndReason.ERROR)
  }

  /** Runs [block] on the compose thread; whatever it throws is counted there. */
  private fun onCompose(seam: String, block: () -> Unit) {
    try {
      compose.execute {
        try {
          block()
        } catch (e: Throwable) {
          fault(seam, e)
        }
      }
    } catch (e: Throwable) {
      fault(seam, e)
    }
  }

  private val lifecycle = object : Application.ActivityLifecycleCallbacks {
    override fun onActivityStarted(a: Activity) = safely("lifecycle.started") {
      val first = started.isEmpty()
      started.add(a)
      if (first && !pausedByHost) {
        logger.log("foreground: resume with an immediate frame")
        resumeCapture()
      }
    }

    override fun onActivityResumed(a: Activity) = safely("lifecycle.resumed") {
      current = WeakReference(a)
      if (isRecording) {
        pacer.requestFrame(FrameReason.RESUME, now())
        schedule()
      }
    }

    override fun onActivityStopped(a: Activity) = safely("lifecycle.stopped") {
      if (started.remove(a) && started.isEmpty()) {
        logger.log("background: stop capturing, flush")
        stopCapture()
        closeForGap()
      }
    }

    override fun onActivityCreated(a: Activity, b: Bundle?) {}

    override fun onActivityPaused(a: Activity) {}

    override fun onActivitySaveInstanceState(a: Activity, b: Bundle) {}

    override fun onActivityDestroyed(a: Activity) = safely("lifecycle.destroyed") {
      // Not at the next pass: nothing here may keep a destroyed activity's window.
      touches.forget(a.window)
      val root = a.window?.peekDecorView()
      if (root != null) observe(observed.keys.filter { it !== root })
      if (current.get() === a) current = WeakReference(null)
      pendingCapture?.let { if (it.targets.any { t -> t.root === root }) abandon() }
    }
  }

  fun start() {
    if (pipeline?.start() != true) {
      stopped = true
      logger.warn("replay not started")
      return
    }
    app.registerActivityLifecycleCallbacks(lifecycle)
    pausedByHost = false
    if (started.isNotEmpty()) resumeCapture()
    logger.log("started project=${config.projectId} cadence=${mode.wire} interval=${config.frameInterval}s")
  }

  fun pause() {
    pausedByHost = true
    stopCapture()
    closeForGap()
    logger.log("paused")
  }

  fun resume() {
    pausedByHost = false
    if (started.isNotEmpty()) resumeCapture()
    logger.log("resumed")
  }

  /** Stops for good. The stream ends with `ouo.replay.ended` and [reason]. */
  fun stop(reason: ReplayEndReason = ReplayEndReason.STOP) {
    stopCapture()
    if (!stopped) pipeline?.end(reason)
    stopped = true
    runCatching { app.unregisterActivityLifecycleCallbacks(lifecycle) }
  }

  /** Consent withdrawn (PRV-4): capture stops, no end record, and what is queued is deleted. [completion] runs on another thread. */
  fun discard(completion: (() -> Unit)?) {
    stopCapture()
    stopped = true
    runCatching { app.unregisterActivityLifecycleCallbacks(lifecycle) }
    val p = pipeline
    // Never on the main thread: the completion deletes files.
    if (p != null) p.discard(completion) else onCompose("discard") { completion?.invoke() }
  }

  /**
   * On the crashing thread, any thread. The work is done on a thread of its own: it needs neither
   * the main looper nor the compose thread, and whatever lock the crashing thread or a stuck one
   * holds, the wait here ends after [timeoutMs].
   */
  fun crashed(timeoutMs: Long): Boolean {
    val p = pipeline ?: return false
    val t = System.currentTimeMillis()
    val onScreen = isRecording
    val done = CountDownLatch(1)
    var stored = false
    Thread({
      try {
        stored = p.crashed(t, onScreen, timeoutMs)
      } catch (ignored: Throwable) {
      } finally {
        done.countDown()
      }
    }, "ouo-replay-crash").apply { isDaemon = true }.start()
    return done.await(timeoutMs, TimeUnit.MILLISECONDS) && stored
  }

  /** The chunk closes; what is captured next starts a new segment (RPL-8 to RPL-10). */
  private fun closeForGap() {
    pipeline?.closeForGap()
  }

  fun flush(completion: (() -> Unit)?) {
    val done: (() -> Unit)? = completion?.let { c ->
      {
        main.post {
          try {
            c()
          } catch (e: Throwable) {
            fault("flush.completion", e)
          }
        }
      }
    }
    val p = pipeline
    if (p != null) p.flush(done) else done?.invoke()
  }

  fun sessionDidRotate(newId: String) {
    logger.log("session rotated -> $newId")
    if (!stopped) pipeline?.rotate(newId)
  }

  /** Buffer mode: sends the ring and records on as a session. */
  fun capture(trigger: ReplayTrigger) {
    if (!stopped) pipeline?.capture(trigger)
  }

  fun setViewId(id: String) {
    pipeline?.setViewId(id)
  }

  /** Counters under the names of the iOS recorder. */
  fun diagnostics(): Map<String, Int> = pipeline?.diagnostics(maskDrops.get(), faults.get()) ?: emptyMap()

  /**
   * A new screen (or a feedback asking for the screen): its frame in `navigation` cadence; in
   * `session` cadence the next interval frame, even when nothing drew since the last one (as on
   * iOS, whose interval frames do not wait for a draw).
   */
  fun screenDidChange() {
    pacer.screenDidChange(now())
    dirty = true
    schedule()
  }

  /** A frame of the screen as it is now, in every mode, kept even when it did not change. */
  fun frameForFeedback() {
    if (!isRecording) return
    pacer.requestFrame(FrameReason.FEEDBACK, now())
    schedule()
  }

  private fun resumeCapture() {
    if (isRecording || stopped) return
    isRecording = true
    pacer.requestFrame(FrameReason.RESUME, now())
    main.removeCallbacks(keepAlive)
    main.postDelayed(keepAlive, 1000)
    schedule()
  }

  private fun stopCapture() {
    isRecording = false
    abandon()
    main.removeCallbacks(pass)
    main.removeCallbacks(keepAlive)
    observe(emptyList())
    touches.detach()
  }

  /** Drops a capture that waits for a draw; one already handed to the GPU ends on its own. */
  private fun abandon() {
    main.removeCallbacks(drawTimeout)
    if (pendingCapture == null) return
    pendingCapture = null
    inFlight = false
  }

  private fun handle(t: Touch) {
    if (isRecording) pipeline?.touch(t)
  }

  private fun onDraw(root: View) {
    // A capture waiting for this draw walks the tree now: dispatchOnDraw runs after layout and
    // before the frame is recorded, so the walk sees what this frame shows. The copy is requested
    // first thing after the draw, so the RenderThread copies this frame.
    pendingCapture?.let { c ->
      val start = now()
      val frame = AnimationUtils.currentAnimationTimeMillis()
      val i = c.targets.indexOfFirst { it.root === root }
      if (i >= 0) {
        c.masks[i] = plan(root)
        c.layoutLater[i] = walker.readCompose
        c.drawnAt[i] = frame
      }
      // The windows of one frame draw one after the other: the last one takes the capture.
      if (c.targets.indices.all { c.drawnAt[it] == frame || isSettled(c.targets[it].root) }) {
        for (j in c.targets.indices) if (c.drawnAt[j] != frame) c.masks[j] = plan(c.targets[j].root)
        pendingCapture = null
        main.removeCallbacks(drawTimeout)
        main.postAtFrontOfQueue { safely("copy") { afterDraw(c) } }
      }
      c.spent += now() - start
      return
    }
    if (dirty) return
    dirty = true
    // Not from inside the draw: the pass walks the tree.
    main.post { safely("schedule") { schedule() } }
  }

  /** Listens to the draws and the touches of exactly these windows. */
  private fun watch(targets: List<WindowSpy.Target>) {
    observe(targets.map { it.root })
    touches.attach(targets.mapNotNull { it.window }, targets[0].root)
  }

  private fun observe(roots: List<View>) {
    if (roots.size == observed.size && roots.all { observed[it]?.observer === it.viewTreeObserver }) return
    val before = observed
    observed = roots.associateWith { root ->
      val observer = root.viewTreeObserver
      before[root]?.takeIf { it.observer === observer }
        ?: Watch(observer, ViewTreeObserver.OnDrawListener { safely("draw") { onDraw(root) } }).also { observer.addOnDrawListener(it.listener) }
    }
    for ((root, w) in before) if (observed[root] !== w && w.observer.isAlive) w.observer.removeOnDrawListener(w.listener)
    dirty = true
  }

  /** Runs a pass when the pacer's next frame can be due (none when nothing is wanted). */
  private fun schedule() {
    main.removeCallbacks(pass)
    if (!isRecording || inFlight) return
    val now = now()
    val at = pacer.wakeAt(now, dirty) ?: return
    main.postDelayed(pass, maxOf(0L, ((at - now) * 1000).toLong()))
  }

  private fun captureIfDue() {
    if (!isRecording || inFlight) return
    val targets = WindowSpy.targets(current.get())
    if (targets.isEmpty()) {
      main.postDelayed(pass, 500)
      return
    }
    watch(targets)
    val start = now()
    val reason = when (val d = pacer.decide(start, dirty)) {
      is CapturePacer.Decision.Capture -> d.reason
      CapturePacer.Decision.Wait -> return schedule()
    }
    dirty = false
    inFlight = true
    // The copy shows the last frame drawn, the walk the views as they are now: they must be the
    // same. With a layout or an invalidation not drawn yet (a setText from a plain Handler message,
    // a spinner's next frame) the masks would be where the new content is and the old content
    // unmasked: the walk and the copy wait for the next draw instead.
    val c = Capture(targets, reason)
    if (targets.all { isSettled(it.root) }) {
      for (i in targets.indices) c.masks[i] = plan(targets[i].root)
      c.spent = now() - start
      return copyAndCompose(c)
    }
    c.spent = now() - start
    pendingCapture = c
    main.postDelayed(drawTimeout, DRAW_TIMEOUT_MS)
  }

  /**
   * The draw a pending capture waits for did not come. The frame's own window stopped drawing: drop
   * it. A window above it did: that one is covered, or it would keep every frame from being taken.
   */
  private val drawTimeout = Runnable {
    safely("drawTimeout") {
      val c = pendingCapture ?: return@safely
      pendingCapture = null
      if (!isSettled(c.targets[0].root)) {
        inFlight = false
        pacer.dropped(c.reason, now())
        dirty = true
        return@safely schedule()
      }
      val start = now()
      for (i in c.targets.indices) c.masks[i] = if (isSettled(c.targets[i].root)) plan(c.targets[i].root) else null
      c.spent += now() - start
      copyAndCompose(c)
    }
  }

  /** One frame being taken: its windows (the frame's own first) and, for each, the masks of its tree at its last draw; null when they are not known. */
  private class Capture(val targets: List<WindowSpy.Target>, val reason: FrameReason) {
    val masks = arrayOfNulls<List<Box>>(targets.size)

    /** The animation time of the frame each window's masks were taken in, 0 when it did not draw since. */
    val drawnAt = LongArray(targets.size)

    /** A Compose view may lay out again inside the draw, after the draw listener's walk. */
    val layoutLater = BooleanArray(targets.size)
    var spent = 0.0
  }

  /**
   * The first message after the draw. Where Compose laid out during it (a scroll does), the walk of
   * the draw listener saw the frame before; the tree is now what was drawn, so it is read again. No
   * layout is forced on the app.
   */
  private fun afterDraw(c: Capture) {
    val start = now()
    for (i in c.targets.indices) if (c.layoutLater[i]) c.masks[i] = plan(c.targets[i].root)
    c.spent += now() - start
    copyAndCompose(c)
  }

  private var pendingCapture: Capture? = null

  /** Masks of the tree as it is, in window pixels; null when the walk failed. */
  private fun plan(root: View): List<Box>? =
    try {
      walker.mayStretch = touches.touched(STRETCH_MS) || !touches.sees(root)
      planner.rects(walker.walk(root), Box(0f, 0f, root.width.toFloat(), root.height.toFloat()))
    } catch (e: Throwable) {
      // PRV-8: the masked state of this window is not known.
      fault("walk", e)
      null
    }

  /** Main thread, `inFlight` set: copies the windows, walks again, and hands the frame to the compose thread. */
  private fun copyAndCompose(c: Capture) {
    val root = c.targets[0].root
    val t0 = now()
    val before = c.masks[0]
    if (before == null || !isRecording || c.targets.any { !it.root.isAttachedToWindow } || root.width <= 0 || root.height <= 0) return drop(c, t0, "not ready")
    val w = root.width
    val h = root.height
    val bitmap = capturer.bitmapFor(w, h)
    val scale = bitmap.width.toFloat() / w
    val ts = System.currentTimeMillis()
    val origin = WindowSpy.bounds(root)
    val places = c.targets.map { WindowSpy.bounds(it.root) }
    // A window whose masks are not known is not copied at all.
    val bitmaps = arrayOfNulls<Bitmap>(c.targets.size)
    for (i in 1 until c.targets.size) if (c.masks[i] != null && i <= MAX_LAYERS) bitmaps[i] = capturer.layerBitmap(places[i].width.toInt(), places[i].height.toInt(), scale)
    bitmaps[0] = bitmap
    var waiting = bitmaps.count { it != null }
    var copied = true
    val done = {
      val t1 = now()
      // Not when capture stopped meanwhile: the host may have hidden this very screen.
      val still = copied && isRecording && c.targets.indices.all { i ->
        val r = c.targets[i].root
        bitmaps[i] == null || r.isAttachedToWindow && WindowSpy.bounds(r) == places[i] && plan(r)?.let { same(c.masks[i]!!, it) } == true
      }
      c.spent += now() - t1
      if (!still) {
        for (i in 1 until bitmaps.size) bitmaps[i]?.recycle()
        maskDrops.incrementAndGet()
        pacer.motion(t1)
        drop(c, t1, if (copied) "a masked view moved" else "copy failed")
      } else {
        pacer.spent(c.spent, t1)
        val density = app.resources.displayMetrics.density.let { if (it.isFinite() && it > 0f) it else 1f }
        val layers = (1 until bitmaps.size).map { i ->
          PixelLayer(bitmaps[i], c.masks[i] ?: emptyList(), bitmaps[i]?.let { it.width / places[i].width } ?: scale, places[i].offset(-origin.left, -origin.top), bitmaps[i]?.let { it.height / places[i].height } ?: scale)
        }
        compose(PixelLook(bitmap, before, scale, scale * density.toDouble(), c.reason, layers, bitmap.height.toFloat() / h), ts)
      }
    }
    for (i in bitmaps.indices) {
      val b = bitmaps[i] ?: continue
      capturer.copy(c.targets[i], b, main) { ok ->
        safely("copied") {
          if (!ok) {
            // The frame's own window: no frame. One above it: covered.
            if (i == 0) copied = false else {
              bitmaps[i] = null
              b.recycle()
            }
          }
          if (--waiting == 0) done()
        }
      }
    }
    c.spent += now() - t0
  }

  private fun drop(c: Capture, now: Double, why: String) {
    logger.log("frame ${c.reason.wire} dropped: $why")
    inFlight = false
    pacer.spent(c.spent, now)
    pacer.dropped(c.reason, now)
    dirty = true
    schedule()
  }

  private fun compose(look: PixelLook, ts: Long) = onCompose("compose.frame") {
    // Anything that throws here (the encoder, the disk, the adapter) drops this frame only.
    var taken = false
    try {
      taken = pipeline?.look(look, ts) == true
    } finally {
      for (l in look.layers) l.bitmap?.recycle()
      val dropped = !taken
      main.post {
        safely("composed") {
          inFlight = false
          if (dropped) pacer.dropped(look.reason, now())
          schedule()
        }
      }
    }
  }

  private fun same(a: List<Box>, b: List<Box>): Boolean =
    a.size == b.size && a.indices.all { i ->
      abs(a[i].left - b[i].left) < 0.5f && abs(a[i].top - b[i].top) < 0.5f && abs(a[i].right - b[i].right) < 0.5f && abs(a[i].bottom - b[i].bottom) < 0.5f
    }

  companion object {
    /** How long a capture waits for the draw of a changed tree before it is dropped. */
    const val DRAW_TIMEOUT_MS = 1000L

    /** How long after a touch a list can still be stretched: a fling that reaches its end, and the way back. */
    const val STRETCH_MS = 5_000L

    /** Windows above the frame's own that are copied; any more are covered. */
    const val MAX_LAYERS = 8

    /** Errors caught on the main and compose threads after which capture stops (ERR-6). */
    const val FAULT_LIMIT = 20

    /** Shared by every recorder, so a restarted recorder starts its stream only after the previous one ended its own. */
    val compose = Executors.newSingleThreadExecutor { r -> Thread(r, "ouo-replay-compose").apply { isDaemon = true } }

    fun now(): Double = SystemClock.uptimeMillis() / 1000.0

    /** The window shows its view tree as it is: no layout and no invalidation waits for a draw. */
    fun isSettled(root: View): Boolean = !root.isLayoutRequested && !root.isDirty

    private fun isVisible(): Boolean =
      runCatching {
        val info = ActivityManager.RunningAppProcessInfo()
        ActivityManager.getMyMemoryState(info)
        // Exactly these two: a foreground service (and the pre-26 / pre-28 states between them)
        // ranks above VISIBLE with no activity started.
        info.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND ||
          info.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_VISIBLE
      }.getOrDefault(true)

    fun totalMemory(context: Context): Long =
      runCatching {
        val info = ActivityManager.MemoryInfo()
        (context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager).getMemoryInfo(info)
        info.totalMem
      }.getOrDefault(0L)

    fun logger(enabled: Boolean): Logger =
      if (!enabled) Logger.NONE
      else object : Logger {
        override fun log(message: String) {
          Log.d("ouo", "[replay] $message")
        }

        override fun warn(message: String) {
          Log.w("ouo", "[replay] $message")
        }
      }
  }
}
