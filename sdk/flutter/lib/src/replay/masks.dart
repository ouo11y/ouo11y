import 'dart:math' as math;
import 'dart:ui' as ui;

import 'package:flutter/foundation.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/widgets.dart';

import '../config.dart';
import '../widgets/pages.dart';
import '../widgets/widgets.dart';
import 'probe.dart';

/// Where a picture must be painted over, in the logical pixels of the captured boundary.
class Masks {
  final rects = <Rect>[];

  /// Inputs and `OuoMask`: touches in here are not sent.
  final sensitive = <Rect>[];
}

/// The masks cannot be placed: the picture must not be used.
class Unmaskable implements Exception {
  const Unmaskable(this.reason);
  final String reason;
  @override
  String toString() => reason;
}

/// A page nothing may be recorded of is on the screen, in part or below something see-through.
class ExcludedPage implements Exception {
  const ExcludedPage();
}

/// What an element inherits from those above it.
class _Scope {
  const _Scope({required this.clip, this.unmasked = false, this.forced = false, this.pinned = false, this.faded = false, this.blur = 0, this.obstacle});
  final Rect clip;

  /// Inside `OuoUnmask`.
  final bool unmasked;

  /// Inside `OuoMask`.
  final bool forced;

  /// Painted somewhere else in the tree than where its element is: nothing is known to cover it.
  final bool pinned;

  /// Inside something translucent or filtered: cannot hide what is below.
  final bool faded;

  /// How far a blur above spreads the pixels.
  final double blur;

  /// Set while the pixels on screen are not where the tree says; a mask here cannot be placed.
  final String? obstacle;

  _Scope copy({Rect? clip, bool? unmasked, bool? forced, bool? pinned, bool? faded, double? blur, String? obstacle}) => _Scope(
    clip: clip ?? this.clip,
    unmasked: unmasked ?? this.unmasked,
    forced: forced ?? this.forced,
    pinned: pinned ?? this.pinned,
    faded: faded ?? this.faded,
    blur: blur ?? this.blur,
    obstacle: obstacle ?? this.obstacle,
  );
}

class _Mask {
  _Mask(this.rect, this.layer, this.pinned, this.sensitive);
  final Rect rect;

  /// Paint order of its overlay entry.
  final int layer;
  final bool pinned;
  final bool sensitive;
}

/// Finds what to mask by walking the element tree of a frame that was just drawn. Reads only.
///
/// The rule in doubt is to mask: a leaf of a class it does not know, a painter it cannot account
/// for. Where no mask can be right it throws [Unmaskable], and [ExcludedPage] when there may be no
/// picture at all.
class MaskFinder {
  MaskFinder(this.options, {this.excluded});
  final OuoReplayOptions options;

  /// Whether nothing may be recorded of the page with this name.
  final bool Function(String name)? excluded;
  final _probe = PaintProbe();
  final _imageDecorated = <Type, bool>{};

  late RenderObject _root;
  late Rect _screen;
  Set<Element> _excluded = const {};
  final _masks = <_Mask>[];
  final _covers = <({Rect rect, int layer})>[];
  int _layer = 0;

  Masks find(Element boundary, RenderRepaintBoundary root) {
    _root = root;
    _screen = Offset.zero & root.size;
    _masks.clear();
    _covers.clear();
    _layer = 0;
    if (excluded case final test?) _excluded = Pages.where(test);
    boundary.visitChildren((e) => _visit(e, root, Matrix4.identity(), _Scope(clip: _screen)));
    final out = Masks();
    for (final m in _masks) {
      var parts = [m.rect];
      if (!m.pinned) {
        for (final c in _covers) {
          if (c.layer > m.layer) parts = [for (final p in parts) ..._without(p, c.rect)];
        }
      }
      out.rects.addAll(parts);
      if (m.sensitive) out.sensitive.addAll(parts);
    }
    return out;
  }

  /// What is left of [r] once [cover] lies over it.
  static List<Rect> _without(Rect r, Rect cover) {
    final c = r.intersect(cover);
    if (c.isEmpty) return [r];
    return [
      Rect.fromLTRB(r.left, r.top, r.right, c.top),
      Rect.fromLTRB(r.left, c.bottom, r.right, r.bottom),
      Rect.fromLTRB(r.left, c.top, c.left, c.bottom),
      Rect.fromLTRB(c.right, c.top, r.right, c.bottom),
    ].where((p) => !p.isEmpty).toList();
  }

  void _visit(Element e, RenderObject parent, Matrix4 toRoot, _Scope scope) {
    final w = e.widget;
    var s = scope;
    if (w is OuoMask) {
      s = s.copy(forced: true);
    } else if (w is OuoUnmask) {
      s = s.copy(unmasked: true);
    } else if (w is SnapshotWidget && w.controller.allowSnapshotting) {
      // Shows an old picture of its child: a page transition on Android.
      s = s.copy(obstacle: 'snapshot');
    } else if (w is ImageFiltered && w.enabled) {
      // A blur stays within three sigmas; its sigma cannot be read, so a wide margin.
      s = _isBlur(w.imageFilter) ? s.copy(blur: 32, faded: true) : s.copy(obstacle: 'image_filter');
    }

    if (e is! RenderObjectElement) {
      if (options.maskImages && _hasImageDecoration(w)) {
        final ro = e.renderObject;
        // Its picture is painted by an ancestor (`Ink`), in the bounds of this widget.
        if (ro is RenderBox && ro.hasSize && ro.attached) _add(Offset.zero & ro.size, _transformOf(ro), s, _Kind.image);
      }
      e.visitChildren((c) => _visit(c, parent, toRoot, s));
      return;
    }

    final ro = e.renderObject;
    if (!ro.attached || ro is RenderView) return;
    if (ro is RenderBox && !ro.hasSize) return;
    if (ro is RenderSliver && ro.geometry == null) return;
    final Matrix4 matrix;
    if (identical(ro.parent, parent)) {
      matrix = toRoot.clone();
      parent.applyPaintTransform(ro, matrix);
      s = _clipped(s, parent, ro, toRoot);
    } else {
      // An OverlayPortal child: hangs under the overlay, not under this element.
      matrix = _transformOf(ro);
      s = s.copy(pinned: true, clip: _screen);
    }
    // What a sliver list keeps alive but does not show is placed with a zero matrix.
    if (matrix.storage.every((v) => v == 0)) return;
    if (ro is RenderOffstage && ro.offstage) return;
    // Also while it is see-through or moved out: a part of it may fly over the next page (`Hero`).
    if (_excluded.contains(e)) throw const ExcludedPage();
    if (s.clip.isEmpty) return;
    if ((ro is RenderOpacity && ro.opacity == 0) ||
        (ro is RenderAnimatedOpacityMixin && ro.opacity.value == 0) ||
        (ro is RenderSliverOpacity && ro.opacity == 0))
      return;
    if (ro is RenderOpacity && ro.opacity < 1 ||
        ro is RenderSliverOpacity && ro.opacity < 1 ||
        ro is RenderAnimatedOpacityMixin && ro.opacity.value < 1 ||
        ro is RenderShaderMask ||
        ro is RenderBackdropFilter ||
        w is ColorFiltered)
      s = s.copy(faded: true);

    if (ro is RenderListWheelViewport && _holdsSecret(e)) s = s.copy(forced: true);
    _inspect(ro, w, matrix, s);
    if (ro is RenderListWheelViewport) return;
    if (_isOverlay(e)) {
      // Each entry paints over those before it.
      e.debugVisitOnstageChildren((c) {
        _layer++;
        _visit(c, ro, matrix, s);
        _layer++;
      });
    } else if (ro is RenderIndexedStack) {
      e.debugVisitOnstageChildren((c) => _visit(c, ro, matrix, s));
    } else {
      e.visitChildren((c) => _visit(c, ro, matrix, s));
    }
  }

  static bool _holdsSecret(Element e) {
    var found = false;
    void look(Element c) {
      final w = c.widget;
      found = found || w is OuoMask || (w is EditableText && w.obscureText);
      if (!found) c.visitChildren(look);
    }

    e.visitChildren(look);
    return found;
  }

  /// The multi-child element an `Overlay` builds.
  static bool _isOverlay(RenderObjectElement e) {
    if (e is! MultiChildRenderObjectElement) return false;
    var overlay = false;
    var steps = 0;
    e.visitAncestorElements((a) {
      overlay = a.widget is Overlay;
      // Only wrappers without a render object may lie between them.
      return !overlay && a is! RenderObjectElement && ++steps < 8;
    });
    return overlay;
  }

  Matrix4 _transformOf(RenderObject ro) => ro.getTransformTo(_root);

  _Scope _clipped(_Scope s, RenderObject parent, RenderObject child, Matrix4 parentToRoot) {
    Rect? clip;
    if (parent is RenderViewportBase) {
      // Its own answer leaves out what an overlap (a pinned header) covers.
      if (parent.clipBehavior != Clip.none) clip = Offset.zero & parent.size;
    } else {
      clip = parent.describeApproximatePaintClip(child);
    }
    if (clip == null || !clip.isFinite) return s;
    final r = _map(parentToRoot, clip);
    // The rectangle around a clip of another shape: what is in it does not fill it. True for every
    // class but those known to clip to a rectangle.
    final shaped = parent is RenderProxyBox && parent is! RenderFittedBox && !(parent is RenderClipRect && parent.clipper == null);
    return s.copy(faded: shaped || s.faded, clip: r.inflate(1 + s.blur).intersect(s.clip));
  }

  void _inspect(RenderObject ro, Widget w, Matrix4 m, _Scope s) {
    final bounds = ro is RenderBox ? Offset.zero & ro.size : ro.paintBounds;
    if (s.forced) return _add(bounds, m, s, _Kind.forced);
    switch (ro) {
      case RenderParagraph():
        _text(ro, m, s);
      case RenderEditable():
        final obscured = ro.obscureText;
        if (obscured || options.maskInputs) _add(bounds.inflate(2), m, s, obscured ? _Kind.secret : _Kind.input);
      case RenderImage():
        if (options.maskImages && ro.image != null) _add(bounds, m, s, _Kind.image);
      case TextureBox() || PlatformViewRenderBox() || RenderDarwinPlatformView():
        if (options.maskPlatformViews) _add(bounds, m, s, _Kind.platformView);
      case RenderDecoratedBox():
        if (options.maskImages && _probe.decoration(ro.decoration, ro.configuration.copyWith(size: ro.size))) _add(bounds, m, s, _Kind.image);
      case RenderDecoratedSliver():
        if (options.maskImages && _probe.decoration(ro.decoration, ro.configuration.copyWith(size: bounds.size))) _add(bounds, m, s, _Kind.image);
      case RenderCustomPaint():
        if (_probe.painter(ro.painter, ro.size) || _probe.painter(ro.foregroundPainter, ro.size)) _add(bounds, m, s, _Kind.painted);
      case RenderListWheelViewport():
        // Bends its children in a way only it knows.
        _add(bounds, m, s, _Kind.text);
      case RenderBackdropFilter():
        // A blur shows less than there was; anything else (a magnifier) shows it somewhere else.
        if (ro.enabled && !_backdropIsBlur(ro)) _add(bounds, m, s, _Kind.unknown);
      case RenderPhysicalModel():
        if (ro.color.a == 1 && ro.shape == BoxShape.rectangle) _cover(bounds, ro.borderRadius, m, s);
      case RenderPhysicalShape():
        if (ro.color.a == 1) _coverShape(ro, m, s);
      default:
        if (_isUnknownLeaf(ro)) _add(bounds, m, s, _Kind.unknown);
    }
  }

  static bool _isUnknownLeaf(RenderObject ro) {
    if (ro is RenderObjectWithChildMixin ||
        ro is ContainerRenderObjectMixin ||
        ro is SlottedContainerRenderObjectMixin ||
        ro is RenderAbstractViewport ||
        ro is RenderTable)
      return false;
    var children = false;
    ro.visitChildren((_) => children = true);
    return !children;
  }

  void _text(RenderParagraph ro, Matrix4 m, _Scope s) {
    if (!options.maskText) return;
    var characters = 0;
    var glyph = false;
    var size = ro.text.style?.fontSize ?? 14;
    var shadow = 0.0;
    ro.text.visitChildren((span) {
      final style = span.style;
      size = math.max(size, style?.fontSize ?? 0);
      for (final sh in style?.shadows ?? const <ui.Shadow>[]) {
        shadow = math.max(shadow, sh.offset.distance + sh.blurRadius * 2);
      }
      if (span is TextSpan) {
        for (final r in (span.text ?? '').runes) {
          if (r == 0x20 || r == 0x0a || r == 0x200b) continue;
          characters++;
          glyph = (r >= 0xe000 && r <= 0xf8ff) || r >= 0xf0000;
        }
      }
      return true;
    });
    // One glyph from a private range is an icon.
    if (characters == 0 || (characters == 1 && glyph)) return;
    // Glyphs may reach outside of their line box: accents, italics, script faces.
    final reach = math.max(2.0, ro.textScaler.scale(size) * 0.25) + shadow;
    _add((Offset.zero & ro.size).expandToInclude(Offset.zero & ro.textSize).inflate(reach), m, s, _Kind.text);
  }

  void _add(Rect local, Matrix4 m, _Scope s, _Kind kind) {
    if (local.isEmpty) return;
    if (s.unmasked && kind.canUnmask && !s.forced) return;
    final r = _map(m, local).inflate(1 + s.blur).intersect(s.clip);
    if (r.isEmpty) return;
    if (s.obstacle case final o?) throw Unmaskable(o);
    _masks.add(_Mask(r, _layer, s.pinned, kind.sensitive));
  }

  void _cover(Rect local, BorderRadius? radius, Matrix4 m, _Scope s) {
    if (s.faded || s.obstacle != null || _layer == 0) return;
    final a = m.storage;
    // Turned or tilted: does not fill its bounding box.
    if (a[1] != 0 || a[4] != 0 || a[3] != 0 || a[7] != 0) return;
    var inset = 0.0;
    if (radius != null) {
      for (final c in [radius.topLeft, radius.topRight, radius.bottomLeft, radius.bottomRight]) {
        inset = math.max(inset, math.max(c.x, c.y));
      }
    }
    // The square inside a corner of radius r starts at 0.3 r.
    final r = _map(m, local.deflate(inset * 0.3)).intersect(s.clip);
    if (!r.isEmpty) _covers.add((rect: r, layer: _layer));
  }

  void _coverShape(RenderPhysicalShape ro, Matrix4 m, _Scope s) {
    if (s.faded || _layer == 0) return;
    final size = ro.size;
    final path = ro.clipper?.getClip(size);
    if (path == null) return;
    for (final inset in const [0.5, 4.0, 9.0, 13.0]) {
      final r = (Offset.zero & size).deflate(inset);
      if (r.isEmpty) return;
      final inside = [
        r.topLeft,
        r.topCenter,
        r.topRight,
        r.centerLeft,
        r.centerRight,
        r.bottomLeft,
        r.bottomCenter,
        r.bottomRight,
      ].every((p) => path.contains(p - (p.dx == r.right ? const Offset(0.01, 0) : Offset.zero) - (p.dy == r.bottom ? const Offset(0, 0.01) : Offset.zero)));
      if (inside) return _cover(r, null, m, s);
    }
  }

  Rect _map(Matrix4 m, Rect r) {
    final a = m.storage;
    for (final v in a) {
      if (!v.isFinite) throw const Unmaskable('transform');
    }
    if (a[3] != 0 || a[7] != 0) {
      // Perspective: a corner behind the eye has no place on the screen.
      for (final p in [r.topLeft, r.topRight, r.bottomLeft, r.bottomRight]) {
        if (a[3] * p.dx + a[7] * p.dy + a[15] < 0.01) throw const Unmaskable('perspective');
      }
    }
    final out = MatrixUtils.transformRect(m, r);
    if (out.hasNaN) throw const Unmaskable('transform');
    return out;
  }

  static final _blurType = ui.ImageFilter.blur().runtimeType;
  static bool _isBlur(ui.ImageFilter f) => f.runtimeType == _blurType;

  static bool _backdropIsBlur(RenderBackdropFilter ro) {
    try {
      // `filterConfig` is newer than the oldest Flutter this package supports.
      // ignore: deprecated_member_use
      return _isBlur(ro.filter);
    } catch (_) {
      // Made from an `ImageFilterConfig` that has no filter of its own: only a blur is one.
      return true;
    }
  }

  /// `Ink(decoration: BoxDecoration(image: ...))` paints its picture on the `Material` above it,
  /// where no render object shows it. Found by its `decoration`, as `Ink` lives in more than one
  /// package.
  bool _hasImageDecoration(Widget w) {
    if (w is! StatefulWidget) return false;
    final type = w.runtimeType;
    final known = _imageDecorated[type];
    if (known == false) return false;
    // Names are readable outside of release builds; asking there could stop a debugger.
    if (known == null && !kReleaseMode && !type.toString().startsWith('Ink')) return _imageDecorated[type] = false;
    try {
      final Object? d = (w as dynamic).decoration;
      _imageDecorated[type] = true;
      return (d is BoxDecoration && d.image != null) || (d is ShapeDecoration && d.image != null);
    } catch (_) {
      return _imageDecorated[type] = false;
    }
  }
}

enum _Kind {
  text,
  image,
  platformView,
  painted,
  unknown,
  input(sensitive: true),

  /// A password.
  secret(sensitive: true, canUnmask: false),

  /// Inside `OuoMask`.
  forced(sensitive: true, canUnmask: false);

  const _Kind({this.sensitive = false, this.canUnmask = true});
  final bool sensitive;
  final bool canUnmask;
}
