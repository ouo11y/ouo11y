package dev.ouo.sdk.compose

import android.view.View
import android.view.ViewGroup
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.node.RootForTest
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import dev.ouo.replay.ViewWalker

/** What a tap hit in a Compose view. */
internal data class ComposeTarget(
  /** The name the app gave it ([ouoLabel], else its test tag, else its description for screen readers), null when it has none. Never the text it shows. */
  val label: String?,
  /** `Button`, `Checkbox`…: its role, else what it does. */
  val viewType: String,
  val path: String,
  /** The same for two taps on the same element. */
  val key: Any,
)

/** The Compose half of the SDK. Every call throws a `LinkageError` in an app without Compose: call it guarded. */
internal object ComposeIntegration {
  /** Lets the replay see into Compose views. Without it they are masked whole. */
  fun install() {
    // Throws when Compose is not there, before anything uses it.
    RootForTest::class.java.name
    ViewWalker.composeWalker = ComposeMasks()
  }
}

private const val MAX_PATH = 20
private const val MAX_LABEL = 128

/** What is under ([x], [y]) of [view] when it is a Compose view (or the holder of the views in it); null when it is not or nothing is there. Main thread. */
internal fun composeTapTarget(view: View, x: Float, y: Float): ComposeTarget? {
  var root: View = view
  var at = Offset(x, y)
  if (root !is RootForTest) {
    val parent = root.parent as? ViewGroup ?: return null
    if (parent !is RootForTest) return null
    at = Offset(x + root.left - parent.scrollX, y + root.top - parent.scrollY)
    root = parent
  }
  val path = ArrayList<SemanticsNode>()
  if (!hit((root as RootForTest).semanticsOwner.unmergedRootSemanticsNode, at, path)) return null
  val control = path.lastOrNull(::isControl)
  val inside = if (control == null) path else path.subList(path.indexOf(control), path.size)
  val named = inside.lastOrNull { label(it) != null }
  val subject = control ?: named ?: path.last()
  val name = named?.let(::label) ?: control?.let(::describedInside)
  val parts = ArrayList<String>()
  for (n in path.asReversed()) {
    if (parts.size == MAX_PATH) break
    val part = label(n) ?: if (n === subject) type(n) else continue
    if (parts.lastOrNull() != part) parts += part
  }
  return ComposeTarget(name, type(subject), parts.joinToString(" > "), System.identityHashCode(root) to subject.id)
}

/** The nodes from the root to the deepest one under [at], the topmost first when they overlap. */
private fun hit(node: SemanticsNode, at: Offset, path: MutableList<SemanticsNode>): Boolean {
  path += node
  for (c in node.children.asReversed()) if (hit(c, at, path)) return true
  if (node.boundsInRoot.contains(at)) return true
  path.removeAt(path.size - 1)
  return false
}

private fun isControl(n: SemanticsNode): Boolean {
  val c = n.config
  return c.contains(SemanticsActions.OnClick) || c.contains(SemanticsActions.OnLongClick) || c.contains(SemanticsActions.SetText) ||
    c.contains(SemanticsProperties.ToggleableState) || c.contains(SemanticsActions.SetProgress)
}

private fun label(n: SemanticsNode): String? {
  val c = n.config
  return (
    c.getOrNull(OuoSemantics.Label)?.takeIf { it.isNotEmpty() }
      ?: c.getOrNull(SemanticsProperties.TestTag)?.takeIf { it.isNotEmpty() }
      ?: c.getOrNull(SemanticsProperties.ContentDescription)?.firstOrNull { it.isNotEmpty() }
    )?.take(MAX_LABEL)
}

/** A button around an icon is called what the icon is. */
private fun describedInside(n: SemanticsNode): String? {
  for (c in n.children) (label(c) ?: describedInside(c))?.let { return it }
  return null
}

private fun type(n: SemanticsNode): String {
  val c = n.config
  c.getOrNull(SemanticsProperties.Role)?.toString()?.takeIf { it.isNotEmpty() && it != "Unknown" }?.let { return it }
  return when {
    c.contains(SemanticsActions.SetText) -> "TextField"
    c.contains(SemanticsActions.SetProgress) -> "Slider"
    c.contains(SemanticsActions.OnClick) || c.contains(SemanticsActions.OnLongClick) -> "Clickable"
    c.contains(SemanticsProperties.Text) -> "Text"
    else -> "Element"
  }
}
