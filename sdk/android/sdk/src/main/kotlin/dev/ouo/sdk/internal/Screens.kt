package dev.ouo.sdk.internal

import android.app.Activity
import android.os.Bundle
import androidx.fragment.app.DialogFragment
import androidx.fragment.app.Fragment
import androidx.fragment.app.FragmentActivity
import androidx.fragment.app.FragmentManager
import dev.ouo.sdk.OuoScreenNamer
import dev.ouo.sdk.core.Clock
import dev.ouo.sdk.core.Guard
import java.util.WeakHashMap

/**
 * Which screen shows, from Activities, Fragments and what the app says ([track]). Main thread.
 *
 * An activity that hosts fragments is not a screen of its own: its fragments are. Coming back to an
 * activity shows the last screen that was tracked inside it, so a Compose navigation graph keeps
 * its place although its controller reports nothing on a resume.
 */
internal class Screens(
  private val automatic: Boolean,
  private val namer: OuoScreenNamer?,
  private val guard: Guard,
  private val clock: Clock,
  private val onScreen: (from: String, to: String, startAt: Long?) -> Unit,
) {
  @Volatile var current = ""
    private set

  private var resumed: Activity? = null
  /** When the user's way to an activity began: its creation or its restart. */
  private val startedAt = WeakHashMap<Activity, Long>()
  private val lastInside = WeakHashMap<Activity, String>()
  private val fragments = WeakHashMap<Activity, FragmentWatch>()

  fun track(name: String, startAt: Long? = null) {
    if (name.isEmpty()) return
    resumed?.let { lastInside[it] = name }
    if (name == current) return
    val from = current
    current = name
    onScreen(from, name, startAt)
  }

  fun starting(a: Activity) {
    if (!startedAt.containsKey(a)) startedAt[a] = clock.now()
  }

  fun created(a: Activity) {
    if (automatic && hasFragments && a is FragmentActivity && !fragments.containsKey(a)) {
      fragments[a] = FragmentWatch(this).also { a.supportFragmentManager.registerFragmentLifecycleCallbacks(it, true) }
    }
  }

  fun resumed(a: Activity) {
    resumed = a
    val at = startedAt.remove(a)
    val inside = lastInside[a]
    if (inside != null) return track(inside, at)
    if (!automatic || (namer == null && hasFragments && FragmentWatch.hosts(a))) return
    name(a)?.let { track(it, at) }
  }

  fun paused(a: Activity) {
    if (resumed === a) resumed = null
  }

  fun destroyed(a: Activity) {
    if (hasFragments) fragments.remove(a)?.let { (a as? FragmentActivity)?.supportFragmentManager?.unregisterFragmentLifecycleCallbacks(it) }
  }

  fun close() {
    if (hasFragments) for ((a, w) in fragments) guard.host("fragments") { (a as? FragmentActivity)?.supportFragmentManager?.unregisterFragmentLifecycleCallbacks(w) }
    fragments.clear()
    startedAt.clear()
    lastInside.clear()
    resumed = null
  }

  /** The app's name for [screen], else its class; null when the app says it is none. */
  fun name(screen: Any): String? = if (namer != null) guard.host("screenNamer") { namer.name(screen) } else screen.javaClass.simpleName

  companion object {
    /** AndroidX Fragment is optional. */
    val hasFragments: Boolean = try {
      Class.forName("androidx.fragment.app.FragmentActivity", false, Screens::class.java.classLoader)
      true
    } catch (e: Throwable) {
      false
    }
  }
}

/** Only touched when AndroidX Fragment is in the app. */
internal class FragmentWatch(private val screens: Screens) : FragmentManager.FragmentLifecycleCallbacks() {
  override fun onFragmentResumed(fm: FragmentManager, f: Fragment) {
    Hooks.guard?.run("fragment.resumed") {
      // Dialogs show over a screen; a fragment without a view, or one that only hosts others, is none.
      // Not `isVisible`: the first fragment resumes before its window is attached.
      if (f is DialogFragment || f.view?.visibility != android.view.View.VISIBLE || f.isHidden || f.javaClass.name.startsWith("androidx.navigation.")) return@run
      screens.name(f)?.let { screens.track(it) }
    }
  }

  companion object {
    fun hosts(a: Activity): Boolean = a is FragmentActivity && a.supportFragmentManager.fragments.any { it.view != null && it !is DialogFragment }
  }
}

/** The guard of the running instance, for callbacks that outlive it. */
internal object Hooks {
  @Volatile var guard: Guard? = null
}

internal abstract class ActivityCallbacks : android.app.Application.ActivityLifecycleCallbacks {
  override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {}

  override fun onActivityStarted(activity: Activity) {}

  override fun onActivityResumed(activity: Activity) {}

  override fun onActivityPaused(activity: Activity) {}

  override fun onActivityStopped(activity: Activity) {}

  override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) {}

  override fun onActivityDestroyed(activity: Activity) {}
}
