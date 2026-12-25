package dev.ouo.sdk.compose

import android.graphics.Matrix
import android.os.Build
import android.view.View
import androidx.compose.runtime.collection.MutableVector
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.DrawModifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.LayoutInfo
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.node.DelegatingNode
import androidx.compose.ui.node.DrawModifierNode
import androidx.compose.ui.node.ModifierNodeElement
import androidx.compose.ui.node.RootForTest
import androidx.compose.ui.platform.InspectableValue
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.ScrollAxisRange
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsConfiguration
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.SemanticsPropertyKey
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.style.TextOverflow
import dev.ouo.replay.ComposeWalker
import dev.ouo.replay.Slack
import dev.ouo.replay.core.Box
import dev.ouo.replay.core.RedactionRules
import dev.ouo.replay.core.ViewNode
import java.util.WeakHashMap

/**
 * Reads a Compose view for the replay's masks: every layout node, with what the semantics tree and
 * its modifiers say it shows, as nodes named after the view classes the redaction rules know, so
 * the options (`maskText`, `maskInputs`, …) mean the same in both.
 *
 * - Text with semantics: masked line by line, like a `TextView`.
 * - A field that takes text: masked whole, like an `EditText`; a password always.
 * - An image (`Image`, `Icon`, `Modifier.paint`, `Role.Image`): like an `ImageView`.
 * - A view inside (`AndroidView`): walked as a view.
 * - Any other drawing (`Canvas`, `drawBehind`, a library's own modifier) may be text, an image or a
 *   signature: masked whole, with what is in the element, unless it is Compose's or Material's own
 *   (backgrounds, borders, scrims, touch feedback) or the app said [ouoDecoration].
 *
 * It fails closed: what it cannot read throws, and the whole view is masked. It cannot know of what
 * a node draws outside its own bounds. It only reads: no layout is forced and no state is written. Main thread.
 */
internal class ComposeMasks : ComposeWalker {
  /** Nodes that were a password once: one whose text is shown ("show password") may no longer say so. */
  private val secrets = WeakHashMap<LayoutInfo, Boolean>()

  /** Whether a modifier of this class may draw. */
  private val draws = HashMap<Class<*>, Boolean>()

  override fun isComposeView(view: View): Boolean = view is RootForTest

  override fun walk(view: View, scope: ComposeWalker.Scope): List<ViewNode> {
    val root = view as RootForTest
    val top = root.semanticsOwner.unmergedRootSemanticsNode
    val semantics = HashMap<Int, SemanticsConfiguration>()
    collect(top, semantics)
    val out = ArrayList<ViewNode>()
    visit(top.layoutInfo, semantics, scope, out, inInput = false, depth = 0, Slack.NONE)
    return out
  }

  private fun collect(node: SemanticsNode, into: HashMap<Int, SemanticsConfiguration>) {
    into[node.id] = node.config
    for (c in node.children) collect(c, into)
  }

  private fun visit(info: LayoutInfo, semantics: Map<Int, SemanticsConfiguration>, scope: ComposeWalker.Scope, out: MutableList<ViewNode>, inInput: Boolean, depth: Int, slack: Slack) {
    if (!info.isPlaced) return
    check(depth < MAX_DEPTH) { "too deep" }
    val config = semantics[info.semanticsId]
    val modifiers = info.getModifierInfo()
    val outer = modifiers.firstOrNull()?.coordinates ?: info.coordinates
    val hosted = LayoutTree.hostedView(info)
    val children = LayoutTree.children(info)
    val nodes = ArrayList<ViewNode>()

    val input = config != null && isInput(config)
    if (input || config != null && isSecret(info, config)) {
      nodes += ViewNode(EDIT_TEXT, frame = scope.box(outer, slack), secure = isSecret(info, config!!))
    }
    val text = config?.getOrNull(SemanticsProperties.Text)
    if (text != null && !input && text.any { it.text.isNotEmpty() }) {
      nodes += ViewNode(TEXT_VIEW, frame = EVERYWHERE, textLines = lines(info, config, scope, slack) ?: listOf(scope.box(outer, slack)))
    }
    if (config?.getOrNull(SemanticsProperties.Role) == Role.Image) nodes += ViewNode(IMAGE_VIEW, frame = scope.box(outer, slack))
    val ours = modifiers.mapNotNull { it.modifier as? OuoElement }
    if (hosted != null) {
      nodes += scope.view(hosted, placement(info.coordinates), slack.dx, slack.dy)
    } else {
      val leaf = children.none { it.isPlaced }
      val decoration = ours.any { it.decoration }
      for (m in modifiers) {
        if (m.modifier is OuoElement) continue
        val name = drawing(m.modifier, leaf, hasText = text != null, inInput = inInput || input, decoration = decoration) ?: continue
        nodes += ViewNode(name, frame = scope.box(m.coordinates, slack))
      }
      val inside = if (scope.mayStretch && config != null) slack.inside(info.width, info.height, atEnd(config, SemanticsProperties.HorizontalScrollAxisRange), atEnd(config, SemanticsProperties.VerticalScrollAxisRange)) else slack
      for (c in children) visit(c, semantics, scope, nodes, inInput || input, depth + 1, inside)
    }
    // Of a mask and an unmask on one element, the mask wins.
    val masked = ours.mapNotNull { it.masked }.takeIf { it.isNotEmpty() }?.contains(true)
    if (masked == null) out += nodes
    else out += ViewNode(NEUTRAL, frame = scope.box(outer, slack), tag = if (masked) RedactionRules.MASK_TAG else RedactionRules.UNMASK_TAG, children = nodes)
  }

  /** A list at one of its ends can be pulled past it, and Android 12 stretches what is in it. */
  private fun atEnd(config: SemanticsConfiguration, axis: SemanticsPropertyKey<ScrollAxisRange>): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return false
    val range = config.getOrNull(axis) ?: return false
    return range.value() <= 0f || range.value() >= range.maxValue()
  }

  private fun isInput(config: SemanticsConfiguration): Boolean =
    config.contains(SemanticsProperties.EditableText) || config.contains(SemanticsActions.SetText) || config.any { it.key.name == "InputText" }

  private fun isSecret(info: LayoutInfo, config: SemanticsConfiguration): Boolean {
    if (config.contains(SemanticsProperties.Password) || config.any { it.key.name == "IsSensitiveData" && it.value == true }) secrets[info] = true
    return secrets.containsKey(info)
  }

  /** The class name of what [m] draws on the node, null when it draws nothing or decoration. */
  private fun drawing(m: Modifier, leaf: Boolean, hasText: Boolean, inInput: Boolean, decoration: Boolean): String? {
    val name = m.javaClass.name
    if (name == PAINTER) return IMAGE_VIEW
    val own = name.startsWith("androidx.compose.")
    if (own && name.contains(DISAPPEARING)) return if (hasDisappearing(m)) RedactionRules.UNKNOWN_DRAWING else null
    if (own && (DECORATION.any { name.contains(it) } || INVISIBLE.any { name.contains(it) }) || !draws(m)) return null
    // Whose code draws: a lambda's own class says so, whatever modifier it is given to. It is never
    // run to find out what it draws: it is the app's, and may crash or change something.
    val origin = if (m is InspectableValue && name in LAMBDAS) m.inspectableElements.firstOrNull { it.name == "onDraw" }?.value?.javaClass?.name ?: "" else name
    return when {
      // A marquee moves what is in it while drawing: the layout does not say where it is.
      own && name.contains("Marquee") -> RedactionRules.UNKNOWN_DRAWING
      // The text of a node that has text semantics is masked by its lines; a field's, by the field.
      // The other modifiers of that package (selection, menus) sit on containers.
      origin.startsWith("androidx.compose.foundation.text.") ->
        if (inInput || hasText || !leaf && name !in LAMBDAS && !name.contains("String")) null else RedactionRules.UNKNOWN_DRAWING
      // Material's scrims, dividers, switches and progress bars are lambdas of its own.
      name in LAMBDAS && origin.startsWith("androidx.compose.") -> null
      name in LAMBDAS || !own || name == CACHED -> if (decoration) null else RedactionRules.UNKNOWN_DRAWING
      // A Compose modifier this was not written for: on a container it is a scroll bar, a shadow…
      else -> if (leaf && !decoration) RedactionRules.UNKNOWN_DRAWING else null
    }
  }

  /** Whether a lazy list draws items that left it (`animateItem` fades them out): the layout has them no more. */
  private fun hasDisappearing(m: Modifier): Boolean =
    try {
      val animator = m.javaClass.declaredFields.first { it.type.name.endsWith(".LazyLayoutItemAnimator") }.apply { isAccessible = true }.get(m)!!
      (animator.javaClass.getDeclaredField("disappearingItems").apply { isAccessible = true }.get(animator) as Collection<*>).isNotEmpty()
    } catch (e: Exception) {
      true
    }

  private fun draws(m: Modifier): Boolean = when (m) {
    is DrawModifier -> true
    is ModifierNodeElement<*> -> draws.getOrPut(m.javaClass) { makesDrawingNode(m.javaClass) }
    else -> false
  }

  /**
   * Whether the node of an element of this class may draw, by the type its `create` declares; the
   * app's `create` is not called. A node that delegates may, and so may one of a type that says nothing.
   */
  private fun makesDrawingNode(element: Class<*>): Boolean {
    val types = generateSequence<Class<*>>(element) { it.superclass }.takeWhile { it != ModifierNodeElement::class.java }
      .flatMap { it.declaredMethods.asSequence() }
      .filter { it.parameterTypes.isEmpty() && Modifier.Node::class.java.isAssignableFrom(it.returnType) }
      .map { it.returnType }.filter { it != Modifier.Node::class.java }.toList()
    return types.isEmpty() || types.any {
      DrawModifierNode::class.java.isAssignableFrom(it) || DelegatingNode::class.java.isAssignableFrom(it) || java.lang.reflect.Modifier.isAbstract(it.modifiers)
    }
  }

  /** The box of every line of the text, in window pixels; null when its layout is not known. */
  private fun lines(info: LayoutInfo, config: SemanticsConfiguration, scope: ComposeWalker.Scope, slack: Slack): List<Box>? {
    val results = ArrayList<TextLayoutResult>(1)
    if (config.getOrNull(SemanticsActions.GetTextLayoutResult)?.action?.invoke(results) != true) return null
    val layout = results.firstOrNull() ?: return null
    // Compose lays the text out again for this call, and some versions do so at density 1 when the
    // style has no font size, under the size of the real one: such lines would leave text uncovered.
    val at = info.coordinates
    if (layout.size != at.size || kotlin.math.abs(layout.multiParagraph.height - at.size.height) > 2f) return null
    val clip = if (layout.layoutInput.overflow == TextOverflow.Visible) null else at.boundsInRoot()
    return (0 until layout.lineCount).map { i ->
      val top = layout.getLineTop(i)
      val bottom = layout.getLineBottom(i)
      // Slanted and swashed glyphs reach out of their line's box.
      val slop = SLOP + (bottom - top) * 0.1f
      val r = at.inRoot(Rect(minOf(layout.getLineLeft(i), layout.getLineRight(i)) - slop, top - SLOP, maxOf(layout.getLineLeft(i), layout.getLineRight(i)) + slop, bottom + SLOP))
      (if (clip == null) r else r.intersect(clip)).let { if (it.width <= 0 || it.height <= 0) Box(0f, 0f, 0f, 0f) else scope.box(it, slack) }
    }
  }

  private fun LayoutCoordinates.inRoot(r: Rect): Rect {
    val p = listOf(r.topLeft, r.topRight, r.bottomLeft, r.bottomRight).map { localToRoot(it) }
    return Rect(p.minOf { it.x }, p.minOf { it.y }, p.maxOf { it.x }, p.maxOf { it.y })
  }

  /** Maps the pixels of a node to the Compose view's. */
  private fun placement(at: LayoutCoordinates): Matrix {
    val o = at.localToRoot(Offset.Zero)
    val x = at.localToRoot(Offset(UNIT, 0f))
    val y = at.localToRoot(Offset(0f, UNIT))
    return Matrix().apply {
      setPolyToPoly(floatArrayOf(0f, 0f, UNIT, 0f, 0f, UNIT), 0, floatArrayOf(o.x, o.y, x.x, x.y, y.x, y.y), 0, 3)
    }
  }

  private fun ComposeWalker.Scope.box(at: LayoutCoordinates, slack: Slack): Box = box(at.boundsInRoot(), slack)

  private fun ComposeWalker.Scope.box(r: Rect, slack: Slack): Box = box(r.left - slack.dx, r.top - slack.dy, r.right + slack.dx, r.bottom + slack.dy)

  private companion object {
    const val EDIT_TEXT = "android.widget.EditText"
    const val TEXT_VIEW = "android.widget.TextView"
    const val IMAGE_VIEW = "android.widget.ImageView"
    const val NEUTRAL = "ouo.ComposeNode"
    const val PAINTER = "androidx.compose.ui.draw.PainterElement"
    val LAMBDAS = setOf("androidx.compose.ui.draw.DrawBehindElement", "androidx.compose.ui.draw.DrawWithContentElement")
    const val CACHED = "androidx.compose.ui.draw.DrawWithCacheElement"

    /** What Compose's own modifiers of these names draw is a colour or an outline. */
    val DECORATION = listOf(
      "Background", "Border", "Clickable", "Toggleable", "Selectable", "Focusable", "Hoverable", "Indication", "Overscroll",
      "Draggable", "Scroll", "Shadow", "Ripple", "BringIntoView", "FocusedBounds",
    )

    /** Compose's own modifiers of these names draw nothing. Their classes say so too, until R8 has been over them. */
    val INVISIBLE = listOf(
      "Semantics", "PointerInput", "PointerHover", "KeyInput", "RotaryInput", "Focus", "GraphicsLayer", "Layout", "Padding", "Size", "Offset", "Fill",
      "Weight", "Align", "WrapContent", "AspectRatio", "Intrinsic", "Insets", "TestTag", "ZIndex", "OnPlaced", "OnGloballyPositioned", "Placement",
      "Prefetch", "Magnifier", "Transformable", "CompositionLocal", "DragAndDrop", "DropTarget", "SystemGesture", "KeepClear", "AnimateItem",
    )

    const val DISAPPEARING = "DisappearingItems"

    /** The lines are clipped already. */
    val EVERYWHERE = Box(-1e9f, -1e9f, 1e9f, 1e9f)
    const val SLOP = 2f
    const val UNIT = 100f
    const val MAX_DEPTH = 400
  }
}

/** The layout tree under a semantics node. Compose does not publish it; these two methods have kept their names since 1.5 (consumer-rules.pro keeps them). */
internal object LayoutTree {
  private var type: Class<*>? = null
  private var children: java.lang.reflect.Method? = null
  private var hosted: java.lang.reflect.Method? = null

  private fun open(info: LayoutInfo) {
    if (type === info.javaClass) return
    children = info.javaClass.getMethod("getZSortedChildren")
    hosted = info.javaClass.getMethod("getInteropView")
    type = info.javaClass
  }

  /** Bottom first. */
  fun children(info: LayoutInfo): List<LayoutInfo> {
    open(info)
    @Suppress("UNCHECKED_CAST")
    return (children!!.invoke(info) as MutableVector<LayoutInfo>).asMutableList()
  }

  fun hostedView(info: LayoutInfo): View? {
    open(info)
    return hosted!!.invoke(info) as View?
  }
}
