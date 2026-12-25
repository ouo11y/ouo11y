import 'dart:async';
import 'dart:io';
import 'dart:math' as math;
import 'dart:ui' as ui;

import 'package:flutter/foundation.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/scheduler.dart';
import 'package:flutter/services.dart' show FlutterVersion;
import 'package:flutter/widgets.dart';

import '../config.dart';
import '../core/guard.dart';
import '../core/util.dart';
import '../widgets/widgets.dart';
import 'masks.dart';

/// A masked picture: RGBA, `width * height * 4` bytes.
typedef Picture = ({Uint8List pixels, int width, int height, double scale, int at});

/// Longest side of a picture, as in the other mobile SDKs.
const maxSide = 1000;

/// Takes a masked picture of [OuoRoot] right after a frame was drawn, at most one per
/// [OuoReplayOptions.frameInterval]; a still screen takes none.
///
/// The masks are found while the painted layers go into the frame, before any other code can run,
/// and the picture is taken of the same layers: they stay as they are until the next paint, whatever
/// the app changes in between. The pixels are painted over before they leave this class.
class Capturer {
  Capturer({
    required this.options,
    required this.clock,
    required this.guard,
    required this.onPicture,
    required this.onDropped,
    bool Function(String name)? excluded,
    bool? android,
    this.readBack = _bytes,
  }) : _android = android ?? Platform.isAndroid,
       _finder = MaskFinder(options, excluded: excluded);

  final OuoReplayOptions options;
  final Clock clock;
  final Guard guard;

  /// Completes when the picture was taken over: no other one is taken before that.
  final Future<void> Function(Picture picture, String reason, bool keyframe) onPicture;

  /// No picture could be used, and why.
  final void Function(String reason) onDropped;
  final bool _android;

  @visibleForTesting
  final Future<ByteData?> Function(ui.Image image) readBack;
  final MaskFinder _finder;

  bool _running = false;
  bool _busy = false;
  int _nextAtUs = 0;
  Timer? _timer;
  String _reason = 'timer';
  bool _keyframe = false;

  /// Goes up when what may be recorded changes; a picture begun before that is thrown away.
  int _epoch = 0;
  int _faults = 0;

  /// Whether this frame has [OuoRoot] in it, and what was found there when a picture was due.
  bool _composited = false;
  _Found? _found;

  /// Null: not known for what is on the screen now.
  List<Rect>? _sensitive;

  static const _maxFaults = 20;

  /// Zero or less is no interval: the default. Never more than ten pictures a second.
  late final int _intervalUs = options.frameInterval > Duration.zero ? math.max(options.frameInterval.inMicroseconds, 100000) : 1000000;

  /// Flutter 3.50.0 to 3.50.2 can read back another texture's pixels on Vulkan (flutter/flutter
  /// 196627, 198223): a picture the masks were not made for.
  static bool supported({bool? android, String? version = FlutterVersion.version}) =>
      !((android ?? Platform.isAndroid) && const {'3.50.0', '3.50.1', '3.50.2'}.contains(version));

  static Capturer? _current;
  static bool _registered = false;

  bool get running => _running;

  void start() {
    if (_running) return;
    _running = true;
    _current = this;
    if (!_registered) {
      _registered = true;
      // Runs after the binding's own, which draws the frame, and before every post-frame
      // callback. Cannot be taken out again, so there is one for the process.
      SchedulerBinding.instance.addPersistentFrameCallback((_) => _current?._drawn());
      RenderReplayBoundary.onComposited = (b) => _current?._onComposited(b);
    }
    request('timer', keyframe: true);
  }

  void stop() {
    if (!_running) return;
    _running = false;
    _epoch++;
    _timer?.cancel();
    _timer = null;
    _sensitive = null;
    _found = null;
    if (identical(_current, this)) _current = null;
  }

  /// A picture of the next frame, also when nothing on the screen changes.
  void request(String reason, {bool keyframe = false}) {
    if (!_running) return;
    _reason = reason;
    _keyframe = _keyframe || keyframe;
    _wait(0);
  }

  /// The screen changed, or a finger came down: the places of the last picture may be old.
  void forgetSensitive() => _sensitive = null;

  /// Whether a touch at [p] must not be told. In doubt it must not.
  bool isSensitive(Offset p) {
    try {
      return (_sensitive ??= _find()?.sensitive ?? const [Rect.largest]).any((r) => r.contains(p));
    } catch (_) {
      return true;
    }
  }

  /// The masks of what was laid out last.
  Masks? _find() {
    final context = OuoRootState.current?.boundary.currentContext;
    final ro = context?.findRenderObject();
    if (context is! Element || ro is! RenderRepaintBoundary || !ro.attached || !ro.hasSize || ro.size.isEmpty) return null;
    return _finder.find(context, ro);
  }

  /// Asks for a frame in [us]: the last change of a burst gets its picture too.
  void _wait(int us) {
    _timer?.cancel();
    _timer = clock.timer(
      Duration(microseconds: us),
      () => guard.run('timer.capture', () {
        _timer = null;
        if (_running && SchedulerBinding.instance.framesEnabled) SchedulerBinding.instance.scheduleFrame();
        _nextAtUs = 0;
      }),
    );
  }

  void _onComposited(RenderReplayBoundary boundary) {
    // Outside of a frame it is someone's screenshot of a layer above.
    if (_busy || SchedulerBinding.instance.schedulerPhase != SchedulerPhase.persistentCallbacks) return;
    if (!boundary.hasSize || boundary.size.isEmpty) return;
    final context = OuoRootState.current?.boundary.currentContext;
    if (context is! Element || !identical(context.renderObject, boundary)) return;
    _composited = true;
    if (_nextAtUs > clock.elapsedUs()) return;
    final found = _Found(boundary);
    // The walk asks painters of the app what they draw; one that takes a screenshot comes back here.
    _busy = true;
    try {
      found.masks = _finder.find(context, boundary);
    } catch (e) {
      found.error = e;
    } finally {
      _busy = false;
    }
    // A second time in one frame: painted again, or a screenshot. Either may be right, so both count.
    if (_found case final first? when identical(first.boundary, boundary)) found.join(first);
    _found = found;
  }

  void _drawn() {
    final found = _found;
    final composited = _composited;
    _found = null;
    _composited = false;
    if (!_running || _busy) return;
    if (found == null) {
      // Not due yet. Without the root in the frame there is nothing to wait for.
      if (composited && _timer == null) _wait(math.max(0, _nextAtUs - clock.elapsedUs()));
      return;
    }
    _timer?.cancel();
    _timer = null;
    _busy = true;
    final epoch = _epoch;
    // The part up to the engine's `toImage` runs now; only what follows waits.
    unawaited(
      _take(found, epoch)
          .catchError((Object e) {
            if (e is ExcludedPage) return;
            if (e is Unmaskable) return onDropped(e.reason);
            onDropped('error');
            guard.log('replay: no picture', e);
            if (++_faults >= _maxFaults) {
              guard.log('replay: off after $_faults failures');
              stop();
            }
          })
          .whenComplete(() {
            _busy = false;
            _nextAtUs = clock.elapsedUs() + _intervalUs;
          }),
    );
  }

  Future<void> _take(_Found found, int epoch) async {
    if (found.error case final e?) throw e;
    if (!found.boundary.attached) return;
    final masks = found.masks;
    final scale = math.min(1.0, maxSide / found.size.longestSide);
    final at = clock.now();
    final image = await found.boundary.picture(found.size, scale);
    final reason = _reason;
    final keyframe = _keyframe;
    final Uint8List pixels;
    final int width, height;
    try {
      width = image.width;
      height = image.height;
      final read = await readBack(image);
      if (read == null) throw StateError('no pixels');
      pixels = read.buffer.asUint8List(read.offsetInBytes, read.lengthInBytes);
      if (_android) {
        // Read twice: a driver that hands out the wrong texture seldom does it twice alike.
        final again = await readBack(image);
        if (again == null || !_same(read, again)) throw const Unmaskable('readback');
      }
    } finally {
      image.dispose();
    }
    if (pixels.length != width * height * 4) throw StateError('unexpected pixel format');
    if (epoch != _epoch) return;
    paintMasks(pixels, width, height, masks.rects, scale);
    _sensitive = masks.sensitive;
    _reason = 'timer';
    _keyframe = false;
    await onPicture((pixels: pixels, width: width, height: height, scale: scale, at: at), reason, keyframe);
    _faults = 0;
  }

  static Future<ByteData?> _bytes(ui.Image image) => image.toByteData();

  static bool _same(ByteData a, ByteData b) {
    if (a.lengthInBytes != b.lengthInBytes) return false;
    final x = a.buffer.asUint32List(a.offsetInBytes, a.lengthInBytes ~/ 4);
    final y = b.buffer.asUint32List(b.offsetInBytes, b.lengthInBytes ~/ 4);
    for (var i = 0; i < x.length; i++) {
      if (x[i] != y[i]) return false;
    }
    return true;
  }
}

/// What the tree said about the layers of one frame.
class _Found {
  _Found(this.boundary) : size = boundary.size;
  final RenderReplayBoundary boundary;
  final Size size;
  Masks masks = Masks();
  Object? error;

  void join(_Found other) {
    error ??= other.error;
    masks.rects.addAll(other.masks.rects);
    masks.sensitive.addAll(other.masks.sensitive);
  }
}

/// Opaque black over [rects] (logical pixels), each grown to whole pixels and one more: scaling
/// down mixes a pixel with its neighbours.
void paintMasks(Uint8List rgba, int width, int height, List<Rect> rects, double scale) {
  final pixels = rgba.buffer.asUint32List(rgba.offsetInBytes, width * height);
  for (final r in rects) {
    final left = math.max(0, (r.left * scale).floor() - 1);
    final top = math.max(0, (r.top * scale).floor() - 1);
    final right = math.min(width, (r.right * scale).ceil() + 1);
    final bottom = math.min(height, (r.bottom * scale).ceil() + 1);
    if (left >= right) continue;
    for (var y = top; y < bottom; y++) {
      pixels.fillRange(y * width + left, y * width + right, 0xff000000);
    }
  }
}
