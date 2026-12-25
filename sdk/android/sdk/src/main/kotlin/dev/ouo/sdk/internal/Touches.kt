package dev.ouo.sdk.internal

import android.app.Activity
import android.view.KeyboardShortcutGroup
import android.view.Menu
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.ViewTreeObserver
import android.view.Window
import dev.ouo.sdk.R
import dev.ouo.sdk.core.Attrs
import dev.ouo.sdk.core.Clock
import dev.ouo.sdk.core.Frustration
import dev.ouo.sdk.core.Gestures
import dev.ouo.sdk.core.Guard
import dev.ouo.sdk.core.TapTarget
import java.lang.ref.WeakReference
import java.util.WeakHashMap

/**
 * Touches on the app's windows as `ui.tap` records: what was touched and how, never its text
 * (SIG-39). It looks on through the window's callback and changes nothing: the app's callback gets
 * every event and its answer is returned. Main thread.
 */
internal class Touches(
  private val guard: Guard,
  private val clock: Clock,
  private val record: Boolean,
  private val labels: Boolean,
  private val screen: () -> String,
  private val onActivity: () -> Unit,
  private val emit: (attributes: Attrs, body: String, timeMs: Long) -> Unit,
  private val frustration: Frustration?,
) {
  /** Weak both ways: a callback holds its window through the app's own (an activity, a dialog). */
  private val wrapped = WeakHashMap<Window, WeakReference<Callback>>()
  private val focus = WeakHashMap<Activity, ViewTreeObserver.OnWindowFocusChangeListener>()

  private class Touch(val target: TapTarget?, val x: Float, val y: Float, val at: Long, val mono: Long, val density: Float, val screen: String)

  private var touch: Touch? = null

  fun attach(a: Activity) {
    attach(a.window ?: return)
    if (focus.containsKey(a)) return
    // The activity's window loses the focus to a dialog: that window's touches count too.
    val l = ViewTreeObserver.OnWindowFocusChangeListener { has -> if (!has) guard.run("touch.windows") { dialogWindows().forEach(::attach) } }
    a.window.decorView.viewTreeObserver.addOnWindowFocusChangeListener(l)
    focus[a] = l
  }

  fun detach(a: Activity) {
    focus.remove(a)?.let { a.window?.decorView?.viewTreeObserver?.takeIf { o -> o.isAlive }?.removeOnWindowFocusChangeListener(it) }
    detach(a.window ?: return)
  }

  private fun attach(w: Window) {
    val now = w.callback ?: return
    val ours = wrapped[w]?.get()
    // Still in the chain (another SDK may have wrapped it): one record per touch.
    if (ours != null && ours.active) return
    val c = Callback(now, WeakReference(w))
    w.callback = c
    wrapped[w] = WeakReference(c)
  }

  private fun detach(w: Window) {
    val c = wrapped.remove(w)?.get() ?: return
    c.active = false
    if (w.callback === c) w.callback = c.delegate
  }

  fun close() {
    for (a in focus.keys.toList()) guard.host("touch.detach") { detach(a) }
    for (w in wrapped.keys.toList()) guard.host("touch.detach") { detach(w) }
    frustration?.endBurst()
  }

  /** `Ouo.trackTap`. */
  fun manual(target: String) {
    if (!record || target.isEmpty()) return
    send(TapTarget(target, target, "", target), "tap", clock.now(), screen())
  }

  private fun seen(w: View?, e: MotionEvent) {
    when (e.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        onActivity()
        // Now: the touch may take the view away.
        val target = if (record && w != null) guard.run("touch.target") { Targets.find(w, e.x, e.y) } else null
        touch = Touch(target, e.x, e.y, clock.now(), clock.mono(), w?.resources?.displayMetrics?.density ?: 1f, screen())
      }
      MotionEvent.ACTION_POINTER_DOWN -> touch = null
      MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
        val t = touch ?: return
        touch = null
        val target = t.target ?: return
        val d = if (t.density > 0) t.density else 1f
        val held = clock.mono() - t.mono
        var gesture = Gestures.of(held, (e.x - t.x) / d.toDouble(), (e.y - t.y) / d.toDouble())
        // Taken away: a parent or the system handled it, nobody tapped. But a finger at rest for as
        // long as Android's own long press (400 ms since Android 10) made one: the screen it opened
        // took the touch before the finger left.
        if (e.actionMasked == MotionEvent.ACTION_CANCEL && gesture != "swipe") {
          val still = kotlin.math.hypot(e.x - t.x, e.y - t.y) / d < STILL_DP
          if (!still || held < android.view.ViewConfiguration.getLongPressTimeout()) return
          gesture = "long_press"
        }
        send(target, gesture, t.at, t.screen)
      }
    }
  }

  private fun send(t: TapTarget, gesture: String, at: Long, screen: String) {
    val a = LinkedHashMap<String, Any>()
    val name = if (labels || t.viewType.isEmpty()) t.target else t.viewType
    a["ouo.ui.target"] = name
    a["ouo.ui.gesture"] = gesture
    if (labels && t.path != t.target) a["ouo.ui.path"] = t.path
    if (t.viewType.isNotEmpty()) a["ouo.ui.view_type"] = t.viewType
    if (screen.isNotEmpty()) a["app.screen.name"] = screen
    emit(a, Gestures.body(gesture, name, t.viewType.ifEmpty { null }, screen), at)
    if (gesture == "tap") frustration?.tap(t.key, a, at)
  }

  private inner class Callback(val delegate: Window.Callback, private val window: WeakReference<Window>) : Window.Callback by delegate {
    @Volatile var active = true

    override fun dispatchTouchEvent(event: MotionEvent?): Boolean {
      if (active && event != null) guard.run("touch") { seen(window.get()?.peekDecorView(), event) }
      return delegate.dispatchTouchEvent(event)
    }

    // Default methods of the interface: delegation covers only the abstract ones.
    override fun onProvideKeyboardShortcuts(data: MutableList<KeyboardShortcutGroup>?, menu: Menu?, deviceId: Int) =
      delegate.onProvideKeyboardShortcuts(data, menu, deviceId)

    override fun onPointerCaptureChanged(hasCapture: Boolean) = delegate.onPointerCaptureChanged(hasCapture)
  }

  private companion object {
    /** Half of Android's own touch slop: less is a finger at rest. */
    const val STILL_DP = 4f

    /** The windows of the dialogs that are open, through the list the framework keeps; empty when it is not readable. */
    fun dialogWindows(): List<Window> = try {
      val global = Class.forName("android.view.WindowManagerGlobal")
      val instance = global.getMethod("getInstance").invoke(null)
      val views = global.getDeclaredField("mViews").apply { isAccessible = true }.get(instance) as List<*>
      views.toList().mapNotNull { v ->
        if (v == null || v.javaClass.name != "com.android.internal.policy.DecorView") return@mapNotNull null
        runCatching { v.javaClass.getDeclaredField("mWindow").apply { isAccessible = true }.get(v) as? Window }.getOrNull()
      }
    } catch (e: Exception) {
      emptyList()
    }
  }
}

/** Finds what a touch hit. */
internal object Targets {
  /** Compose draws its whole tree in one view; its integration looks inside. */
  @Volatile private var compose: ((View, Float, Float) -> TapTarget?)? = null

  /** Compose is optional: without it the classes behind this do not link, and nothing changes. */
  fun installCompose() {
    try {
      dev.ouo.sdk.compose.ComposeIntegration.install()
      compose = { v, x, y ->
        dev.ouo.sdk.compose.composeTapTarget(v, x, y)?.let { TapTarget(it.label ?: it.viewType, it.path.ifEmpty { it.viewType }, it.viewType, it.key) }
      }
    } catch (e: LinkageError) {
      compose = null
    }
  }

  private const val MAX_PATH = 20
  private val FRAMEWORK_IDS = setOf("content", "action_bar_root", "decor_content_parent")

  fun find(root: View, x: Float, y: Float): TapTarget? {
    val hit = deepest(root, x, y) ?: return null
    compose?.let { c ->
      val at = IntArray(2)
      val origin = IntArray(2)
      hit.getLocationInWindow(at)
      root.getLocationInWindow(origin)
      try {
        c(hit, x - (at[0] - origin[0]), y - (at[1] - origin[1]))?.let { return it }
      } catch (e: LinkageError) {
        // A Compose version without what this reads: a tap on the view as a whole.
        compose = null
      }
    }
    // The control: the nearest view that takes clicks; without one, whatever has a name.
    var control: View? = hit
    while (control != null && !control.isClickable && !control.isLongClickable) control = control.parent as? View
    val parts = ArrayList<String>()
    var labelled: View? = null
    var label: String? = null
    var v: View? = hit
    while (v != null && parts.size < MAX_PATH) {
      val l = label(v)
      if (label == null && l != null && (control == null || inside(v, control))) {
        label = l
        labelled = v
      }
      val part = l ?: type(v)
      if (parts.lastOrNull() != part && v !== root) parts.add(part)
      v = v.parent as? View
    }
    val subject = control ?: labelled ?: hit
    return TapTarget(label ?: type(subject), parts.joinToString(" > ").ifEmpty { type(subject) }, type(subject), System.identityHashCode(subject))
  }

  private fun inside(v: View, ancestor: View): Boolean {
    var p: View? = v
    while (p != null) {
      if (p === ancestor) return true
      p = p.parent as? View
    }
    return false
  }

  private fun deepest(v: View, x: Float, y: Float): View? {
    if (v.visibility != View.VISIBLE || x < 0 || y < 0 || x >= v.width || y >= v.height) return null
    if (v is ViewGroup) {
      for (i in v.childCount - 1 downTo 0) {
        val c = v.getChildAt(i) ?: continue
        val p = floatArrayOf(x + v.scrollX - c.left, y + v.scrollY - c.top)
        if (!c.matrix.isIdentity) android.graphics.Matrix().also { if (!c.matrix.invert(it)) return@also else it.mapPoints(p) }
        deepest(c, p[0], p[1])?.let { return it }
      }
    }
    return v
  }

  private fun type(v: View): String {
    // The nearest framework name of a subclass the app (or R8) named: `a` says nothing.
    var c: Class<*> = v.javaClass
    while (!(c.name.startsWith("android.") || c.name.startsWith("androidx.") || c.name.startsWith("com.google.android.material.")) && c.superclass != null) c = c.superclass!!
    return c.simpleName.ifEmpty { "View" }.removePrefix("AppCompat").removePrefix("Material")
  }

  /** The label the app set, else the name in its layout, else its description for screen readers. Never the text it shows. */
  private fun label(v: View): String? {
    (v.getTag(R.id.ouo_label) as? String)?.takeIf { it.isNotEmpty() }?.let { return it }
    if (v.id != View.NO_ID && (v.id ushr 24) != 0 && (v.id ushr 24) != 1) {
      try {
        v.resources.getResourceEntryName(v.id)?.takeIf { it !in FRAMEWORK_IDS }?.let { return it }
      } catch (e: android.content.res.Resources.NotFoundException) {
        // An id made at run time.
      }
    }
    return v.contentDescription?.toString()?.takeIf { it.isNotEmpty() }?.take(128)
  }
}
