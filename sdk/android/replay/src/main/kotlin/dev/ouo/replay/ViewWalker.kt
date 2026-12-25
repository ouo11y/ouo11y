package dev.ouo.replay

import android.graphics.Matrix
import android.graphics.RectF
import android.os.Build
import android.text.InputType
import android.text.Layout
import android.text.method.PasswordTransformationMethod
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.TextView
import dev.ouo.replay.core.Box
import dev.ouo.replay.core.RedactionRules
import dev.ouo.replay.core.ReplayMaskRegistry
import dev.ouo.replay.core.ViewNode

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
    /** A rectangle of the Compose view's own pixels, in window pixels. */
    fun box(left: Float, top: Float, right: Float, bottom: Float): Box

    /** Walks a view Compose hosts (`AndroidView`); [placement] maps its pixels to the Compose view's. */
    fun view(hosted: View, placement: Matrix): ViewNode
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
 */
internal class ViewWalker(
  private val maxDepth: Int = 64,
  private val masks: ReplayMaskRegistry = ReplayMaskRegistry.shared,
  /** [OuoReplayConfig.maskTagId]. */
  private val maskTagId: Int = 0,
) {
  private val superclasses = HashMap<Class<*>, List<String>>()

  /** Whether the last walk read a Compose view. */
  var readCompose = false
    private set

  fun walk(root: View): ViewNode {
    readCompose = false
    return visit(root, Matrix(), 0, masks.snapshot())
  }

  private fun visit(view: View, parent: Matrix, depth: Int, overrides: ReplayMaskRegistry.Snapshot): ViewNode {
    val m = Matrix(parent)
    if (depth > 0) {
      val p = view.parent as? View
      m.preTranslate((view.left - (p?.scrollX ?: 0)).toFloat(), (view.top - (p?.scrollY ?: 0)).toFloat())
    }
    return visitAt(view, m, depth, overrides)
  }

  /** [m] maps the view's box to the window, before the view's own transform. */
  private fun visitAt(view: View, m: Matrix, depth: Int, overrides: ReplayMaskRegistry.Snapshot): ViewNode {
    if (depth > 0 && !view.matrix.isIdentity) m.preConcat(view.matrix)
    val frame = map(m, 0f, 0f, view.width.toFloat(), view.height.toFloat())
    val hidden = view.visibility != View.VISIBLE
    val group = view as? ViewGroup
    val truncated = depth >= maxDepth && group != null && group.childCount > 0
    val tag = maskTag(view)
    if (!hidden && isCompose(view)) {
      val nodes = compose(view, m, depth, overrides)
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
      else (0 until group.childCount).mapNotNull { i -> group.getChildAt(i)?.let { visit(it, m, depth + 1, overrides) } }
    return ViewNode(
      className = view.javaClass.name,
      superclassNames = superclassNames(view.javaClass),
      frame = frame,
      hidden = hidden,
      alpha = view.alpha,
      tag = tag,
      textLines = if (hidden) null else textLines(view, m),
      truncated = truncated,
      children = children,
      secure = isSecure(view),
      maskOverride = overrides.override(view.id.takeIf { it > 0 }, tag),
    )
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

  private fun compose(view: View, m: Matrix, depth: Int, overrides: ReplayMaskRegistry.Snapshot): List<ViewNode>? {
    val walker = composeWalker ?: return null
    readCompose = true
    return try {
      walker.walk(view, object : ComposeWalker.Scope {
        override fun box(left: Float, top: Float, right: Float, bottom: Float): Box = map(m, left, top, right, bottom)

        override fun view(hosted: View, placement: Matrix): ViewNode = visitAt(hosted, Matrix(m).apply { preConcat(placement) }, depth + 1, overrides)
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
  private fun textLines(view: View, m: Matrix): List<Box>? {
    if (view is EditText) return null
    if (view is TextView) {
      if (view.text.isNullOrEmpty()) return if (view.hint.isNullOrEmpty()) emptyList() else null
      val layout = view.layout ?: return null
      // getTotalPaddingTop includes the offset of the vertical gravity, as onDraw translates.
      return lines(layout, m, (view.totalPaddingLeft - view.scrollX).toFloat(), (view.totalPaddingTop - view.scrollY).toFloat())
    }
    if (view.javaClass.name == PREPARED_TEXT) {
      // React Native's PreparedLayoutTextView (internal): it draws `preparedLayout.layout` at
      // (paddingLeft, paddingTop + verticalOffset).
      return runCatching {
        val prepared = view.javaClass.getMethod("getPreparedLayout").invoke(view) ?: return emptyList()
        val layout = prepared.javaClass.getMethod("getLayout").invoke(prepared) as Layout
        val dy = prepared.javaClass.getMethod("getVerticalOffset").invoke(prepared) as Float
        lines(layout, m, view.paddingLeft.toFloat(), view.paddingTop + dy)
      }.getOrNull()
    }
    return null
  }

  private fun lines(layout: Layout, m: Matrix, dx: Float, dy: Float): List<Box> =
    (0 until layout.lineCount).mapNotNull { i ->
      val l = layout.getLineLeft(i)
      val r = layout.getLineRight(i)
      if (r <= l) null
      else map(m, dx + l - LINE_SLOP, dy + layout.getLineTop(i), dx + r + LINE_SLOP, dy + layout.getLineBottom(i))
    }

  private fun map(m: Matrix, l: Float, t: Float, r: Float, b: Float): Box {
    val rect = RectF(l, t, r, b)
    m.mapRect(rect)
    return Box(rect.left, rect.top, rect.right, rect.bottom)
  }

  companion object {
    /** Set by the native SDK when the app has Compose. */
    @Volatile var composeWalker: ComposeWalker? = null

    /** The class name of a Compose view whose content was read: no rule masks it as a whole. */
    const val COMPOSE_READ = "ouo.ComposeView"

    const val PREPARED_TEXT = "com.facebook.react.views.text.PreparedLayoutTextView"

    /** Pixels added on both sides of a line: italic overhang and anti-aliasing reach past the advance. */
    const val LINE_SLOP = 2f

    /** Substrings of the autofill hints that mark a field secure (password, card data, one-time codes). */
    val SECURE_HINTS = listOf("password", "creditCard", "smsOTPCode", "otp", "2faAppOTPCode")
  }
}
