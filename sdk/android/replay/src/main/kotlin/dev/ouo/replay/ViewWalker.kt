package dev.ouo.replay

import android.graphics.Canvas
import android.graphics.Matrix
import android.graphics.RectF
import android.os.Build
import android.text.InputType
import android.text.Layout
import android.text.method.PasswordTransformationMethod
import android.view.View
import android.view.ViewGroup
import android.view.animation.AlphaAnimation
import android.view.animation.Animation
import android.view.animation.AnimationSet
import android.widget.EditText
import android.widget.TextView
import dev.ouo.replay.core.Box
import dev.ouo.replay.core.RedactionRules
import dev.ouo.replay.core.ReplayMaskRegistry
import dev.ouo.replay.core.ViewNode
import java.lang.ref.WeakReference
import java.util.IdentityHashMap
import java.util.WeakHashMap

/**
 * Reads what a Compose view shows. This module does not depend on Compose: the native SDK, which
 * does, sets [ViewWalker.composeWalker]; without one (React Native) a Compose view is masked whole.
 */
internal interface ComposeWalker {
  /** [view] is the view Compose draws in (`AndroidComposeView`), whatever R8 called its class. */
  fun isComposeView(view: View): Boolean

  /**
   * The nodes inside [view], with the class names the redaction rules know, or null when they
   * cannot be read: the view is masked whole, as it is when this throws.
   */
  fun walk(view: View, scope: Scope): List<ViewNode>?

  interface Scope {
    /** [ViewWalker.mayStretch]. */
    val mayStretch: Boolean

    /** A rectangle of the Compose view's own pixels, in window pixels. */
    fun box(left: Float, top: Float, right: Float, bottom: Float): Box

    /** Walks a view Compose hosts (`AndroidView`); [placement] maps its pixels to the Compose view's, [dx] and [dy] are its slack ([Slack]). */
    fun view(hosted: View, placement: Matrix, dx: Float, dy: Float): ViewNode
  }
}

/** How far something can be drawn from where the layout has it, because a list around it is stretched past its end (Android 12). */
internal class Slack(val dx: Float, val dy: Float) {
  /** Inside a container of this size that is stretched along the given axes. */
  fun inside(width: Int, height: Int, x: Boolean, y: Boolean): Slack =
    if (!x && !y) this else Slack(dx + if (x) width * STRETCH else 0f, dy + if (y) height * STRETCH else 0f)

  companion object {
    val NONE = Slack(0f, 0f)

    /** Android's stretch moves a point by 3.2 % of the container at most (`EdgeEffect`: 0.016 linear, 0.016 exponential). */
    const val STRETCH = 0.035f
  }
}

/**
 * Walks a window's view tree on the main thread into the platform-neutral [ViewNode] tree the
 * [dev.ouo.replay.core.RedactionPlanner] reads: every view's bounds in window pixels through its
 * parents' offsets, scroll and transforms (a moving `Animated` transform moves its mask), its
 * visibility, alpha and string tag, and for text views the box of each laid-out line, so a label
 * is masked line by line instead of as one block (per-line text masks).
 *
 * Every walk also marks secure inputs (password input types, a password `TransformationMethod`,
 * password, card and one-time-code autofill hints), which nothing unmasks on the OTLP path, and
 * reads the host's view-level masks from [masks] by view id (a React tag in React Native): the one
 * registry every recorder reads.
 *
 * A view is not always drawn where the layout has it. A running `Animation`, and a view that left
 * its parent and is still drawn (animating out, in an overlay), is [ViewNode.adrift]; what is in a
 * list that a finger may have pulled past its end gets [Slack]. A copy of a view that somebody else
 * draws (a transition's bitmap) cannot be seen from here.
 */
internal class ViewWalker(
  private val maxDepth: Int = 64,
  private val masks: ReplayMaskRegistry = ReplayMaskRegistry.shared,
  /** [OuoReplayConfig.maskTagId]. */
  private val maskTagId: Int = 0,
  /** [OuoReplayConfig.coverOwnDrawing]. */
  private val coverOwnDrawing: Boolean = false,
) {
  private val superclasses = HashMap<Class<*>, List<String>>()

  /** Whether objects of this class draw with code of their own. */
  private val drawers = HashMap<Class<*>, Boolean>()

  /** Lists may be stretched now: a finger is or was just on the window, or it could not be seen. */
  var mayStretch = false

  /** The parent a view was last seen in, and the walk that saw it. */
  private class Seen(val parent: WeakReference<ViewGroup>, var walk: Int)

  private val seen = WeakHashMap<View, Seen>()
  private var walk = 0

  /** Where each group of this walk can draw its children. */
  private val areas = IdentityHashMap<View, Box>()

  /** Whether the last walk read a Compose view. */
  var readCompose = false
    private set

  fun walk(root: View): ViewNode {
    readCompose = false
    walk++
    areas.clear()
    val overrides = masks.snapshot()
    val whole = Box(0f, 0f, root.width.toFloat(), root.height.toFloat())
    val tree = visit(root, Matrix(), 0, overrides, whole, Slack.NONE)
    val left = left(root).map { (view, from) -> visit(view, Matrix(), 1, overrides, whole, Slack.NONE).copy(adrift = areas[from] ?: whole) }
    areas.clear()
    return if (left.isEmpty()) tree else ViewNode(WINDOW, frame = whole, children = listOf(tree) + left)
  }

  /**
   * The views seen in an earlier walk that are in no parent any more but still attached, so still
   * drawn: Android keeps one until its animation ends, or a transition moved it to an overlay.
   */
  private fun left(root: View): List<Pair<View, ViewGroup?>> {
    val out = ArrayList<Pair<View, ViewGroup?>>()
    val all = seen.entries.iterator()
    while (all.hasNext()) {
      val (view, s) = all.next()
      if (s.walk == walk) continue
      if (!view.isAttachedToWindow) {
        all.remove()
        continue
      }
      if (view.rootView !== root) continue
      val from = s.parent.get()
      val now = view.parent
      // Under a hidden parent it was not visited, and is not drawn.
      if (now === from && from != null && from.indexOfChild(view) >= 0) continue
      // Without a parent it is drawn only while it animates out: a list's recycled rows are attached too.
      if (if (now == null) view.animation != null else !inTree(view)) out += view to from
    }
    return out
  }

  private fun inTree(view: View): Boolean {
    var v = view
    while (true) {
      val p = v.parent as? ViewGroup ?: return v.parent != null
      if (p.indexOfChild(v) < 0) return false
      v = p
    }
  }

  private fun visit(view: View, parent: Matrix, depth: Int, overrides: ReplayMaskRegistry.Snapshot, area: Box, slack: Slack): ViewNode {
    val m = Matrix(parent)
    if (depth > 0) {
      val p = view.parent as? View
      m.preTranslate((view.left - (p?.scrollX ?: 0)).toFloat(), (view.top - (p?.scrollY ?: 0)).toFloat())
    }
    return visitAt(view, m, depth, overrides, area, slack)
  }

  /** [m] maps the view's box to the window, before the view's own transform; [area] is where its parent can draw it. */
  private fun visitAt(view: View, m: Matrix, depth: Int, overrides: ReplayMaskRegistry.Snapshot, area: Box, slack: Slack): ViewNode {
    (view.parent as? ViewGroup)?.takeIf { depth > 0 }?.let { p ->
      val s = seen[view]
      if (s != null && s.parent.get() === p) s.walk = walk else seen[view] = Seen(WeakReference(p), walk)
    }
    val node = read(view, m, depth, overrides, area, slack)
    return if (moves(view.animation)) node.copy(adrift = area) else node
  }

  /** Whether [a] draws its view elsewhere than its layout. Where it is now is not asked: that would move the animation on. */
  private fun moves(a: Animation?): Boolean = when (a) {
    null, is AlphaAnimation -> false
    is AnimationSet -> a.animations.any(::moves)
    else -> true
  }

  private fun read(view: View, m: Matrix, depth: Int, overrides: ReplayMaskRegistry.Snapshot, area: Box, slack: Slack): ViewNode {
    if (depth > 0 && !view.matrix.isIdentity) m.preConcat(view.matrix)
    val frame = map(m, 0f, 0f, view.width.toFloat(), view.height.toFloat(), slack)
    // A view that is gone is drawn until its animation ends.
    val hidden = view.visibility != View.VISIBLE && view.animation == null
    val group = view as? ViewGroup
    val truncated = depth >= maxDepth && group != null && group.childCount > 0
    val tag = maskTag(view)
    if (!hidden && isCompose(view)) {
      val nodes = compose(view, m, depth, overrides, area, slack)
      return ViewNode(
        className = if (nodes == null) RedactionRules.COMPOSE_VIEW else COMPOSE_READ,
        frame = frame,
        alpha = view.alpha,
        tag = tag,
        // It could be read and was not: a password may be in it, so not even an unmask shows it.
        truncated = nodes == null && composeWalker != null,
        children = nodes ?: emptyList(),
        maskOverride = overrides.override(view.id.takeIf { it > 0 }, tag),
      )
    }
    val children =
      if (hidden || truncated || group == null) emptyList()
      else {
        val inside = if (group.clipChildren) frame.intersect(area) else area
        areas[group] = inside
        val s = if (mayStretch) stretched(group, slack) else slack
        fun of(g: ViewGroup) = (0 until g.childCount).mapNotNull { i -> g.getChildAt(i)?.let { visit(it, m, depth + 1, overrides, inside, s) } }
        of(group) + (overlay(group)?.let(::of) ?: emptyList())
      }
    // A container's own drawing is a decoration of what is in it.
    val drawer = coverOwnDrawing && (group == null || group.childCount == 0) && drawsItself(view.javaClass)
    val classes = superclassNames(view.javaClass)
    return ViewNode(
      className = view.javaClass.name,
      superclassNames = if (drawer) classes + RedactionRules.UNKNOWN_DRAWING else classes,
      frame = frame,
      hidden = hidden,
      alpha = view.alpha,
      tag = tag,
      textLines = if (hidden || drawer) null else textLines(view, m, slack),
      truncated = truncated,
      children = children,
      secure = isSecure(view),
      maskOverride = overrides.override(view.id.takeIf { it > 0 }, tag),
    )
  }

  /**
   * The group that holds the views in [view]'s overlay, whose parent is not in the tree. Null when it
   * has none, or when this Android does not let us look: then [left] finds those it saw before.
   */
  private fun overlay(view: ViewGroup): ViewGroup? {
    val field = OVERLAY ?: return null
    return try {
      val o = field.get(view) ?: return null
      (OVERLAY_VIEW ?: return null).get(o) as? ViewGroup
    } catch (e: Throwable) {
      null
    }
  }

  /** A list at one of its ends (or one too short to scroll) can be pulled past it. */
  private fun stretched(g: ViewGroup, slack: Slack): Slack {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S || g.overScrollMode == View.OVER_SCROLL_NEVER) return slack
    val up = g.canScrollVertically(-1)
    val down = g.canScrollVertically(1)
    val left = g.canScrollHorizontally(-1)
    val right = g.canScrollHorizontally(1)
    val short = g.isScrollContainer && !up && !down && !left && !right
    return slack.inside(g.width, g.height, left != right || short, up != down || short)
  }

  /** A class outside Android's libraries on the way up from [cls] has a drawing method. */
  private fun drawsItself(cls: Class<*>): Boolean = drawers.getOrPut(cls) {
    try {
      generateSequence<Class<*>>(cls) { it.superclass }.takeWhile { c -> LIBRARIES.none { c.name.startsWith(it) } }
        .any { c -> c.declaredMethods.any { it.name in DRAWING && it.parameterTypes.firstOrNull() == Canvas::class.java } }
    } catch (e: Throwable) {
      // A class that names one the app does not have.
      true
    }
  }

  /** The view's string tag, and the one under [maskTagId]; of the two, a mask wins. */
  private fun maskTag(view: View): String? {
    val own = view.tag as? String
    if (maskTagId == 0 || own == RedactionRules.MASK_TAG) return own
    return (view.getTag(maskTagId) as? String)?.takeIf { it == RedactionRules.MASK_TAG || it == RedactionRules.UNMASK_TAG } ?: own
  }

  private fun isCompose(view: View): Boolean =
    try {
      composeWalker?.isComposeView(view) == true
    } catch (e: Throwable) {
      false
    } || view.javaClass.name == RedactionRules.COMPOSE_VIEW

  private fun compose(view: View, m: Matrix, depth: Int, overrides: ReplayMaskRegistry.Snapshot, area: Box, slack: Slack): List<ViewNode>? {
    val walker = composeWalker ?: return null
    readCompose = true
    return try {
      walker.walk(view, object : ComposeWalker.Scope {
        override val mayStretch = this@ViewWalker.mayStretch

        override fun box(left: Float, top: Float, right: Float, bottom: Float): Box = map(m, left, top, right, bottom, slack)

        override fun view(hosted: View, placement: Matrix, dx: Float, dy: Float): ViewNode =
          visitAt(hosted, Matrix(m).apply { preConcat(placement) }, depth + 1, overrides, area, Slack(slack.dx + dx, slack.dy + dy))
      })
    } catch (e: Throwable) {
      // A Compose this was not written for, or a tree changing under the walk.
      OuoReplay.count("replay.compose_failures")
      null
    }
  }

  private fun superclassNames(cls: Class<*>): List<String> =
    superclasses.getOrPut(cls) {
      val out = mutableListOf<String>()
      var c: Class<*>? = cls.superclass
      while (c != null && c != View::class.java && c != Any::class.java) {
        out.add(c.name)
        c = c.superclass
      }
      out
    }

  /** A password or other secure field. When it cannot be read, it is one (fails closed). */
  private fun isSecure(view: View): Boolean {
    if (view !is TextView) return false
    return try {
      val type = view.inputType
      val cls = type and InputType.TYPE_MASK_CLASS
      val variation = type and InputType.TYPE_MASK_VARIATION
      val password =
        (cls == InputType.TYPE_CLASS_TEXT &&
          (variation == InputType.TYPE_TEXT_VARIATION_PASSWORD ||
            variation == InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD ||
            variation == InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD)) ||
          (cls == InputType.TYPE_CLASS_NUMBER && variation == InputType.TYPE_NUMBER_VARIATION_PASSWORD)
      password || view.transformationMethod is PasswordTransformationMethod || hasSecureHint(view)
    } catch (e: Throwable) {
      true
    }
  }

  private fun hasSecureHint(view: View): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false
    val hints = view.autofillHints ?: return false
    return hints.any { h -> SECURE_HINTS.any { h.contains(it, ignoreCase = true) } }
  }

  /** Line boxes in window pixels; null when the layout is unknown (the whole view is masked). */
  private fun textLines(view: View, m: Matrix, slack: Slack): List<Box>? {
    // A chip lays its text out in a drawable.
    if (view is EditText || view.javaClass.name == CHIP || CHIP in superclassNames(view.javaClass)) return null
    if (view is TextView) {
      if (view.text.isNullOrEmpty()) return if (view.hint.isNullOrEmpty()) emptyList() else null
      val layout = view.layout ?: return null
      // getTotalPaddingTop includes the offset of the vertical gravity, as onDraw translates.
      return lines(layout, m, (view.totalPaddingLeft - view.scrollX).toFloat(), (view.totalPaddingTop - view.scrollY).toFloat(), slack)
    }
    if (view.javaClass.name == PREPARED_TEXT) {
      // React Native's PreparedLayoutTextView (internal): it draws `preparedLayout.layout` at
      // (paddingLeft, paddingTop + verticalOffset).
      return runCatching {
        val prepared = view.javaClass.getMethod("getPreparedLayout").invoke(view) ?: return emptyList()
        val layout = prepared.javaClass.getMethod("getLayout").invoke(prepared) as Layout
        val dy = prepared.javaClass.getMethod("getVerticalOffset").invoke(prepared) as Float
        lines(layout, m, view.paddingLeft.toFloat(), view.paddingTop + dy, slack)
      }.getOrNull()
    }
    return null
  }

  private fun lines(layout: Layout, m: Matrix, dx: Float, dy: Float, slack: Slack): List<Box> =
    (0 until layout.lineCount).mapNotNull { i ->
      val l = layout.getLineLeft(i)
      val r = layout.getLineRight(i)
      if (r <= l) null
      else map(m, dx + l - LINE_SLOP, dy + layout.getLineTop(i), dx + r + LINE_SLOP, dy + layout.getLineBottom(i), slack)
    }

  private fun map(m: Matrix, l: Float, t: Float, r: Float, b: Float, slack: Slack): Box {
    val rect = RectF(l, t, r, b)
    m.mapRect(rect)
    rect.inset(-slack.dx, -slack.dy)
    return Box(rect.left, rect.top, rect.right, rect.bottom)
  }

  companion object {
    /** Set by the native SDK when the app has Compose. */
    @Volatile var composeWalker: ComposeWalker? = null

    /** The class name of a Compose view whose content was read: no rule masks it as a whole. */
    const val COMPOSE_READ = "ouo.ComposeView"

    /** `View.getOverlay()` would make one for every view. */
    private val OVERLAY = field(View::class.java, "mOverlay")
    private val OVERLAY_VIEW = field(android.view.ViewOverlay::class.java, "mOverlayViewGroup")

    private fun field(c: Class<*>, name: String): java.lang.reflect.Field? =
      try {
        c.getDeclaredField(name).apply { isAccessible = true }
      } catch (e: Throwable) {
        null
      }

    const val WINDOW = "ouo.Window"
    const val CHIP = "com.google.android.material.chip.Chip"

    /** Whose views draw what the class rules know, or decoration. */
    val LIBRARIES = listOf("android.", "androidx.", "com.android.", "com.google.android.material.")
    val DRAWING = setOf("onDraw", "draw", "dispatchDraw", "drawChild", "onDrawForeground")

    const val PREPARED_TEXT = "com.facebook.react.views.text.PreparedLayoutTextView"

    /** Pixels added on both sides of a line: italic overhang and anti-aliasing reach past the advance. */
    const val LINE_SLOP = 2f

    /** Substrings of the autofill hints that mark a field secure (password, card data, one-time codes). */
    val SECURE_HINTS = listOf("password", "creditCard", "smsOTPCode", "otp", "2faAppOTPCode")
  }
}
