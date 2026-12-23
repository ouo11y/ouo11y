import 'package:flutter/rendering.dart';
import 'package:flutter/widgets.dart';

import '../config.dart';
import '../widgets/widgets.dart';

typedef Touched = ({String? label, String? path, String viewType});

const longPressMs = 500;
const swipeDistance = 10.0;

OuoGesture gestureOf(int heldMs, Offset moved) => moved.distance >= swipeDistance
    ? OuoGesture.swipe
    : heldMs >= longPressMs
    ? OuoGesture.longPress
    : OuoGesture.tap;

/// What is under [position]: the labels from the touched widget up to [root], and the kind of
/// control. Displayed text is never read, and widget class names are not used (an obfuscated
/// build has none).
Touched touchedWidget(Element root, Offset position, int viewId) {
  final hit = HitTestResult();
  WidgetsBinding.instance.hitTestInView(hit, position, viewId);
  RenderObject? target;
  for (final e in hit.path) {
    if (e.target case final RenderObject o) {
      target = o;
      break;
    }
  }
  final labels = <String>[];
  String? role;
  for (final e in target == null ? const <Element>[] : _pathTo(root, target)) {
    final w = e.widget;
    role ??= _roleOf(w);
    final l = _labelOf(w);
    if (l != null && l.isNotEmpty && labels.length < 20 && (labels.isEmpty || labels.last != l)) labels.add(l);
  }
  return (label: labels.firstOrNull, path: labels.length > 1 ? labels.join(' > ') : null, viewType: role ?? 'View');
}

/// The elements from the one that made [target] up to [root], innermost first.
List<Element> _pathTo(Element root, RenderObject target) {
  final chain = Set<RenderObject>.identity();
  for (RenderObject? o = target; o != null; o = o.parent) {
    chain.add(o);
  }
  final path = <Element>[];
  // Down the one child whose render object leads to the target.
  Element? cursor = root;
  while (cursor != null) {
    path.add(cursor);
    Element? next;
    cursor.visitChildElements((c) {
      if (next == null && chain.contains(c.renderObject)) next = c;
    });
    cursor = next;
  }
  if (identical(path.last.renderObject, target)) return path.reversed.toList();
  // An OverlayPortal child: its render object hangs elsewhere in the tree than its element.
  Element? found;
  void search(Element e) {
    if (found != null) return;
    if (e is RenderObjectElement && identical(e.renderObject, target)) {
      found = e;
    } else {
      e.visitChildElements(search);
    }
  }

  search(root);
  final hit = found;
  if (hit == null) return path.reversed.toList();
  final up = [hit];
  hit.visitAncestorElements((a) {
    up.add(a);
    return !identical(a, root);
  });
  return up;
}

String? _labelOf(Widget w) {
  if (w is OuoTag) return w.name;
  if (w.key case ValueKey<String>(:final value)) return value;
  if (w is Semantics) return w.properties.identifier ?? w.properties.label;
  return null;
}

String? _roleOf(Widget w) {
  if (w is EditableText) return 'textfield';
  if (w is! Semantics) return null;
  final p = w.properties;
  if (p.textField ?? false) return 'textfield';
  if (p.toggled != null) return 'switch';
  if (p.checked != null) return p.inMutuallyExclusiveGroup ?? false ? 'radio' : 'checkbox';
  if (p.slider ?? false) return 'slider';
  if (p.link ?? false) return 'link';
  if (p.button ?? false) return 'button';
  if (p.selected != null) return 'tab';
  if (p.image ?? false) return 'image';
  return null;
}
