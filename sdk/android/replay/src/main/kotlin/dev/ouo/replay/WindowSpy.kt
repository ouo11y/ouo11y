package dev.ouo.replay

import android.annotation.SuppressLint
import android.app.Activity
import android.view.View
import android.view.Window
import android.view.WindowManager
import dev.ouo.replay.core.Box

/**
 * Finds what to capture, RootViewsSpy-style (Square's curtains, Sentry's `RootViewsSpy`): the root
 * views of every window of the process, read from `WindowManagerGlobal.mViews` (a non-SDK field on
 * the "unsupported" list apps may read), so dialogs, sheets, popups and menus are recorded with the
 * activity under them. The list is only read, never replaced: other SDKs may have put their own
 * there. Falls back to the resumed activity's window when the field is not readable. Main thread only.
 */
internal object WindowSpy {
  /** The window to copy and the root view to walk; [window] is null for a root that is not a `DecorView` (a popup). */
  class Target(val root: View, val window: Window?)

  @SuppressLint("PrivateApi", "DiscouragedPrivateApi")
  private val globalViews: (() -> List<View>)? = runCatching {
    val cls = Class.forName("android.view.WindowManagerGlobal")
    val instance = cls.getMethod("getInstance").invoke(null)
    val field = cls.getDeclaredField("mViews").apply { isAccessible = true }
    val read: () -> List<View> = {
      @Suppress("UNCHECKED_CAST")
      (field.get(instance) as? List<View>)?.toList() ?: emptyList()
    }
    read()
    read
  }.getOrNull()

  @SuppressLint("PrivateApi", "DiscouragedPrivateApi")
  private val decorWindow = runCatching {
    Class.forName("com.android.internal.policy.DecorView").getDeclaredField("mWindow").apply { isAccessible = true }
  }.getOrNull()

  /** Root views in the order they were added, which is their z-order but for system-level overlays; just the activity's when the spy is not available. */
  fun rootViews(activity: Activity?): List<View> {
    val all = runCatching { globalViews?.invoke() }.getOrNull()
    if (!all.isNullOrEmpty()) return all.sortedBy { isOverlay(it) }
    return listOfNotNull(activity?.window?.peekDecorView())
  }

  /**
   * The windows a frame shows, bottom first. The first one is the frame: the lowest visible window
   * that covers the activity's place on the screen (the activity itself, or the one under it while
   * the activity is a dialog or is translucent). The others are drawn over it where they are. Empty
   * when nothing is on screen.
   */
  fun targets(activity: Activity?): List<Target> {
    val roots = rootViews(activity).filter(::isShown)
    val own = activity?.window?.peekDecorView()?.takeIf(::isShown) ?: roots.lastOrNull { windowOf(it) != null } ?: return emptyList()
    val place = bounds(own)
    val first = roots.indexOfFirst { r -> windowOf(r) != null && bounds(r).let { it.intersect(place) == place } }
    if (first < 0) return listOf(Target(own, windowOf(own)))
    val frame = bounds(roots[first])
    return listOf(Target(roots[first], windowOf(roots[first]))) + roots.drop(first + 1).filter { bounds(it).intersects(frame) }.map { Target(it, windowOf(it)) }
  }

  /** The window the frame is made of ([targets]). */
  fun captureTarget(activity: Activity?): Target? = targets(activity).firstOrNull()

  /** A window's place on the screen, in pixels. */
  fun bounds(root: View): Box {
    val at = IntArray(2)
    root.getLocationOnScreen(at)
    return Box(at[0].toFloat(), at[1].toFloat(), (at[0] + root.width).toFloat(), (at[1] + root.height).toFloat())
  }

  /** On screen now. A stopped activity's window stays in the list with its window visibility gone. */
  private fun isShown(root: View): Boolean =
    root.isAttachedToWindow && root.visibility == View.VISIBLE && root.windowVisibility == View.VISIBLE && root.width > 0 && root.height > 0

  private fun isOverlay(root: View): Boolean =
    ((root.layoutParams as? WindowManager.LayoutParams)?.type ?: 0) >= WindowManager.LayoutParams.FIRST_SYSTEM_WINDOW

  /** The `Window` of a `DecorView` (activity or dialog), null for other roots (popups, toasts). */
  fun windowOf(root: View): Window? = runCatching { decorWindow?.get(root) as? Window }.getOrNull()
}
