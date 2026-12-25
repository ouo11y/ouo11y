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
/// Masks and picture are read in one synchronous step, before any other code can run: what is
/// under a mask in one is under it in the other. The pixels are painted over before they leave
/// this class.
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

  void _drawn() {
    if (!_running || _busy) return;
    final left = _nextAtUs - clock.elapsedUs();
    if (left > 0) {
      if (_timer == null) _wait(left);
      return;
    }
    _timer?.cancel();
    _timer = null;
    _busy = true;
    final epoch = _epoch;
    // The part up to the engine's `toImage` runs now; only what follows waits.
    unawaited(
      _take(epoch)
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

  Future<void> _take(int epoch) async {
    final state = OuoRootState.current;
    final context = state?.boundary.currentContext;
    final ro = context?.findRenderObject();
    if (context is! Element || ro is! RenderRepaintBoundary || !ro.attached || !ro.hasSize || ro.size.isEmpty) return;
    final scale = math.min(1.0, maxSide / ro.size.longestSide);
    final at = clock.now();
    final masks = _finder.find(context, ro);
    final image = await _image(ro, scale);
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

  static Future<ui.Image> _image(RenderRepaintBoundary ro, double scale) => ro.toImage(pixelRatio: scale);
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
