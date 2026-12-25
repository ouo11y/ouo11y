package dev.ouo.replay

import android.os.SystemClock
import android.view.KeyboardShortcutGroup
import android.view.Menu
import android.view.MotionEvent
import android.view.View
import android.view.Window
import dev.ouo.replay.core.Touch
import dev.ouo.replay.core.TouchPhase
import java.lang.ref.WeakReference
import java.util.WeakHashMap

/**
 * Observes touches on the windows of a frame without changing them: wraps their `Window.Callback`
 * and records the first pointer of every event it forwards (Sentry's and curtains' technique).
 * Coordinates are in dp of the frame's window, the replay's points. Moves are sampled every
 * [moveIntervalMs]. A popup has no `Window`, so touches on it are not recorded. Main thread.
 */
internal class TouchRecorder(private val density: () -> Float, private val onTouch: (Touch) -> Unit) {
  private var attached: Map<Window, Callback> = emptyMap()
  private var frame = WeakReference<View>(null)
  private var lastMoveAt = 0L
  private val moveIntervalMs = 50L

  private var touchedAt = Long.MIN_VALUE / 2
  private var down = false

  /** A finger is on a window (one that holds still sends no events), or was within the last [ms]. */
  fun touched(ms: Long): Boolean = down || SystemClock.uptimeMillis() - touchedAt < ms

  /** Whether a finger on [root] would be seen. */

  fun sees(root: View): Boolean = attached.keys.any { it.peekDecorView() === root }

  /** Observes [windows] and stops observing every other one. [root] is the root view of the frame. */
  fun attach(windows: List<Window>, root: View) {
    if (frame.get() !== root) frame = WeakReference(root)
    if (attached.size == windows.size && windows.all { it in attached }) return
    val before = attached
    attached = windows.mapNotNull { w -> (before[w] ?: wrap(w))?.let { w to it } }.toMap()
    for ((w, cb) in before) if (w !in attached) release(w, cb)
  }

  fun detach() {
    val before = attached
    attached = emptyMap()
    for ((w, cb) in before) release(w, cb)
  }

  /** The window is going away: nothing here may keep it. */
  fun forget(window: Window?) {
    val cb = attached[window ?: return] ?: return
    attached = attached - window
    release(window, cb)
  }

  private fun wrap(window: Window): Callback? {
    val delegate = window.callback ?: return null
    val sink = { e: MotionEvent -> record(window, e) }
    // Another SDK wrapped ours, so it could not be taken out: use it again, or every start would
    // leave one more in the chain.
    val old = wrapped[window]?.get()
    if (old != null && old.sink == null) return old.also { it.sink = sink }
    val cb = Callback(delegate)
    cb.sink = sink
    window.callback = cb
    wrapped[window] = WeakReference(cb)
    return cb
  }

  /** Restores the window's callback when ours is still on top; otherwise only stops recording through it. */
  private fun release(window: Window, cb: Callback) {
    cb.sink = null
    if (window.callback === cb) {
      window.callback = cb.delegate
      wrapped.remove(window)
    }
  }

  private fun record(window: Window, e: MotionEvent) {
    touchedAt = SystemClock.uptimeMillis()
    down = e.actionMasked != MotionEvent.ACTION_UP && e.actionMasked != MotionEvent.ACTION_CANCEL
    val phase = when (e.actionMasked) {
      MotionEvent.ACTION_DOWN -> TouchPhase.BEGAN
      MotionEvent.ACTION_MOVE -> TouchPhase.MOVED
      MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> TouchPhase.ENDED
      else -> return
    }
    val now = System.currentTimeMillis()
    if (phase == TouchPhase.MOVED) {
      if (now - lastMoveAt < moveIntervalMs) return
      lastMoveAt = now
    }
    val root = window.peekDecorView()
    val base = frame.get()
    var dx = 0f
    var dy = 0f
    if (root != null && base != null && root !== base) {
      val a = WindowSpy.bounds(root)
      val b = WindowSpy.bounds(base)
      dx = a.left - b.left
      dy = a.top - b.top
    }
    val d = density().let { if (it.isFinite() && it > 0f) it else 1f }
    onTouch(Touch(now, ((e.getX(0) + dx) / d).toDouble(), ((e.getY(0) + dy) / d).toDouble(), phase))
  }

  /** Static, and empty once released: left in another SDK's chain it holds nothing of the recorder. */
  private class Callback(val delegate: Window.Callback) : Window.Callback by delegate {
    var sink: ((MotionEvent) -> Unit)? = null

    override fun dispatchTouchEvent(event: MotionEvent?): Boolean {
      // Never let the recorder change what the app's own callback sees or throws.
      if (event != null) {
        try {
          sink?.invoke(event)
        } catch (ignored: Throwable) {
        }
      }
      return delegate.dispatchTouchEvent(event)
    }

    // Default methods of the interface: forwarded explicitly, delegation only covers abstract ones.
    override fun onProvideKeyboardShortcuts(data: MutableList<KeyboardShortcutGroup>?, menu: Menu?, deviceId: Int) =
      delegate.onProvideKeyboardShortcuts(data, menu, deviceId)

    override fun onPointerCaptureChanged(hasCapture: Boolean) = delegate.onPointerCaptureChanged(hasCapture)
  }

  private companion object {
    /** Weak both ways: a callback holds its window through the app's own (an activity, a dialog). */
    val wrapped = WeakHashMap<Window, WeakReference<Callback>>()
  }
}
