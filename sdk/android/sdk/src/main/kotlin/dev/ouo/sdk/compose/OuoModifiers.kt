package dev.ouo.sdk.compose

import androidx.compose.ui.Modifier
import androidx.compose.ui.node.ModifierNodeElement
import androidx.compose.ui.node.SemanticsModifierNode
import androidx.compose.ui.platform.InspectorInfo
import androidx.compose.ui.semantics.SemanticsPropertyKey
import androidx.compose.ui.semantics.SemanticsPropertyReceiver

/** Covers this element and everything in it in the replay, whatever the masking options say. A mask inside [ouoUnmask] wins. */
fun Modifier.ouoMask(): Modifier = this then OuoElement(masked = true)

/** Shows this element and everything in it in the replay, but for passwords and what is under an [ouoMask] inside it. */
fun Modifier.ouoUnmask(): Modifier = this then OuoElement(masked = false)

/**
 * What this element draws itself (`Canvas`, `drawBehind`, `drawWithContent`, `drawWithCache`) is
 * decoration, not content. The replay cannot tell a gradient from a signature, so without this it
 * covers such an element whole. What is inside the element is masked as ever.
 */
fun Modifier.ouoDecoration(): Modifier = this then OuoElement(decoration = true)

/** The name of this element in the taps the SDK reports. */
fun Modifier.ouoLabel(name: String): Modifier = this then OuoElement(label = name)

/** The properties the modifiers above set in the semantics tree, where test and inspection tools see them. */
internal object OuoSemantics {
  // The outer value stands: a container that merges its children must not take their mask or their name.
  val Masked = SemanticsPropertyKey<Boolean>("OuoMasked") { parent, _ -> parent }
  val Label = SemanticsPropertyKey<String>("OuoLabel") { parent, _ -> parent }
}

/** One of the modifiers above. The SDK reads it from the element itself, so `clearAndSetSemantics` cannot hide a mask. */
internal data class OuoElement(val masked: Boolean? = null, val label: String? = null, val decoration: Boolean = false) : ModifierNodeElement<OuoNode>() {
  override fun create() = OuoNode(masked, label)

  override fun update(node: OuoNode) {
    node.masked = masked
    node.label = label
  }

  override fun InspectorInfo.inspectableProperties() {
    name = if (label != null) "ouoLabel" else if (decoration) "ouoDecoration" else if (masked == true) "ouoMask" else "ouoUnmask"
    label?.let { properties["name"] = it }
  }
}

internal class OuoNode(var masked: Boolean?, var label: String?) : Modifier.Node(), SemanticsModifierNode {
  override fun SemanticsPropertyReceiver.applySemantics() {
    masked?.let { set(OuoSemantics.Masked, it) }
    label?.let { set(OuoSemantics.Label, it) }
  }
}
