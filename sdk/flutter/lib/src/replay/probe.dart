import 'dart:typed_data';
import 'dart:ui';

import 'package:flutter/widgets.dart';

/// A canvas that draws nothing and notes whether a painter draws something that could be read:
/// text, an image, a picture, a shader that samples one, or a call this class does not know.
class ProbeCanvas implements Canvas {
  ProbeCanvas(this._size);
  final Size _size;
  bool readable = false;
  int _saves = 1;

  void _paint(Paint p) {
    final s = p.shader;
    if (s != null && s is! Gradient) readable = true;
    if (p.imageFilter != null) readable = true;
  }

  @override
  void save() => _saves++;
  @override
  void saveLayer(Rect? bounds, Paint paint) {
    _saves++;
    _paint(paint);
  }

  @override
  void restore() => _saves = _saves > 1 ? _saves - 1 : 1;
  @override
  void restoreToCount(int count) => _saves = count < 1 ? 1 : count;
  @override
  int getSaveCount() => _saves;
  @override
  void translate(double dx, double dy) {}
  @override
  void scale(double sx, [double? sy]) {}
  @override
  void rotate(double radians) {}
  @override
  void skew(double sx, double sy) {}
  @override
  void transform(Float64List matrix4) {}
  @override
  Float64List getTransform() => Matrix4.identity().storage;
  @override
  void clipRect(Rect rect, {ClipOp clipOp = ClipOp.intersect, bool doAntiAlias = true}) {}
  @override
  void clipRRect(RRect rrect, {bool doAntiAlias = true}) {}
  @override
  void clipPath(Path path, {bool doAntiAlias = true}) {}
  @override
  Rect getLocalClipBounds() => Offset.zero & _size;
  @override
  Rect getDestinationClipBounds() => Offset.zero & _size;
  @override
  void drawColor(Color color, BlendMode blendMode) {}
  @override
  void drawLine(Offset p1, Offset p2, Paint paint) => _paint(paint);
  @override
  void drawPaint(Paint paint) => _paint(paint);
  @override
  void drawRect(Rect rect, Paint paint) => _paint(paint);
  @override
  void drawRRect(RRect rrect, Paint paint) => _paint(paint);
  @override
  void drawDRRect(RRect outer, RRect inner, Paint paint) => _paint(paint);
  @override
  void drawOval(Rect rect, Paint paint) => _paint(paint);
  @override
  void drawCircle(Offset c, double radius, Paint paint) => _paint(paint);
  @override
  void drawArc(Rect rect, double startAngle, double sweepAngle, bool useCenter, Paint paint) => _paint(paint);
  @override
  void drawPath(Path path, Paint paint) => _paint(paint);
  @override
  void drawPoints(PointMode pointMode, List<Offset> points, Paint paint) => _paint(paint);
  @override
  void drawRawPoints(PointMode pointMode, Float32List points, Paint paint) => _paint(paint);
  @override
  void drawShadow(Path path, Color color, double elevation, bool transparentOccluder) {}

  /// drawParagraph, drawImage*, drawPicture, drawAtlas, drawVertices and whatever comes later.
  @override
  dynamic noSuchMethod(Invocation invocation) {
    readable = true;
    return null;
  }
}

/// Answers for painters and decorations. A type that once drew something readable is not asked
/// again: it is masked from then on.
class PaintProbe {
  final _readable = <Type>{};

  bool _ask(Object painter, Size size, void Function(Canvas canvas) paint) {
    final type = painter.runtimeType;
    if (_readable.contains(type)) return true;
    final canvas = ProbeCanvas(size);
    try {
      paint(canvas);
    } catch (_) {
      canvas.readable = true;
    }
    if (canvas.readable) _readable.add(type);
    return canvas.readable;
  }

  /// The "DEBUG" banner of `WidgetsApp` lies over the whole app and would hide all of it.
  static bool _isDebugBanner(CustomPainter p) => p is BannerPainter && p.message == 'DEBUG';

  bool painter(CustomPainter? p, Size size) => p != null && !_isDebugBanner(p) && _ask(p, size, (c) => p.paint(c, size));

  bool decoration(Decoration d, ImageConfiguration configuration) => switch (d) {
    BoxDecoration(:final image) => image != null,
    ShapeDecoration(:final image) => image != null,
    _ => _ask(d, configuration.size ?? Size.zero, (c) {
      final box = d.createBoxPainter(() {});
      try {
        box.paint(c, Offset.zero, configuration);
      } finally {
        box.dispose();
      }
    }),
  };
}
