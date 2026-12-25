import 'dart:async';
import 'dart:math';
import 'dart:ui' show FramePhase;

import 'package:flutter/scheduler.dart';

import 'guard.dart';
import 'util.dart';

/// One drawn frame, in epoch milliseconds: from the start of its build to the end of its raster.
class FrameSample {
  const FrameSample({required this.start, required this.end, required this.workMs});

  FrameSample.of(FrameTiming t)
    : end = t.timestampInMicroseconds(FramePhase.rasterFinishWallTime) / 1000,
      start =
          (t.timestampInMicroseconds(FramePhase.rasterFinishWallTime) -
              (t.timestampInMicroseconds(FramePhase.rasterFinish) - t.timestampInMicroseconds(FramePhase.buildStart))) /
          1000,
      workMs = max(t.buildDuration.inMicroseconds, t.rasterDuration.inMicroseconds) / 1000;
  final double start;
  final double end;

  /// The longer of build and raster. They run in parallel, so a frame is late when either takes
  /// more than one refresh of the display.
  final double workMs;
}

class _Window {
  _Window(this.kind, this.screen, this.start);
  final String kind;
  final String? screen;
  final int start;
  int total = 0, slow = 0, frozen = 0;
  double delay = 0;
}

class _Display {
  _Display(this.screen, this.changedAt, this.startAt);
  final String screen;

  /// The first frame that began after this shows the screen.
  final int changedAt;

  /// Where the time is measured from: the process start for the first screen. Null: not measurable.
  final int? startAt;
  double? shownAt, fullAt;
  int? fullRequestedAt;
  Timer? timer;
}

/// App start, time to initial and full display per screen, slow and frozen frames, from the
/// engine's own frame timings.
class Vitals {
  Vitals({required this.clock, required this.guard, required this.emit, required this.requestFrame, required this.refreshRate});
  final Clock clock;
  final Guard guard;
  final void Function(String name, Map<String, Object> attributes, int at) emit;

  /// A still screen draws nothing: after `reportFullyDisplayed` one frame is asked for.
  final void Function() requestFrame;
  final double Function() refreshRate;

  static const fullDisplayTimeout = Duration(seconds: 30);

  ({int processStartMs, String type})? _start;
  bool _startKnown = false, _startDone = false;
  double? _firstFrame;
  String? _firstScreen, _screen;
  _Display? _display;
  late _Window? _window = _Window('app_start', null, clock.now());

  /// What native code knows of the launch, or null when a start time would mean nothing (the
  /// process was started in the background, the SDK long after the app).
  void started(({int processStartMs, String type})? info) {
    _start = info;
    _startKnown = true;
    _emitStart();
    if (_display case final d? when d.fullAt != null) _emitDisplay(d);
  }

  static bool _valid(double ms) => ms.isFinite && ms >= 0 && ms <= 3600000;
  static double _ms(double v) => (v * 1000).roundToDouble() / 1000;

  void frames(List<FrameSample> list) {
    final expected = 1000 / (refreshRate() > 0 ? refreshRate() : 60);
    for (final f in list) {
      _firstFrame ??= f.end;
      if (_window case final w? when f.end >= w.start) {
        w.total++;
        if (f.workMs >= 700) {
          w.frozen++;
        } else if (f.workMs > expected) {
          w.slow++;
        }
        w.delay += max(0, f.workMs - expected);
      }
      final d = _display;
      if (d == null) continue;
      if (d.shownAt == null && f.start >= d.changedAt) {
        d.shownAt = f.end;
        if (d.fullRequestedAt == null) d.timer = clock.timer(fullDisplayTimeout, () => guard.run('timer.vitals', () => _emitDisplay(d)));
      }
      if (d.fullAt == null && d.fullRequestedAt != null && f.start >= d.fullRequestedAt!) d.fullAt = f.end;
      if (d.shownAt != null && d.fullAt != null) _emitDisplay(d);
    }
    _emitStart();
  }

  void _emitStart() {
    final first = _firstFrame;
    if (_startDone || !_startKnown || first == null) return;
    _startDone = true;
    final s = _start;
    if (s == null) return;
    final duration = first - s.processStartMs;
    if (!_valid(duration)) return;
    _emit('ouo.app.start', {
      'ouo.app.start.type': s.type,
      'ouo.app.start.duration_ms': _ms(duration),
      if (_firstScreen case final n?) 'app.screen.name': n,
    }, first.round());
  }

  void _emit(String name, Map<String, Object> attributes, int at) => emit(name, {...attributes, 'ouo.vital.source': 'ouo'}, at);

  void navigated(String screen) {
    if (screen.isEmpty || screen == _screen) return;
    final first = _screen == null;
    _screen = screen;
    if (first) _firstScreen = screen;
    _emitDisplay(_display);
    final now = clock.now();
    _display = _Display(screen, now, first ? null : now);
    _closeWindow();
    _window = _Window('screen', screen, now);
  }

  /// False when it came too late or twice.
  bool fullyDisplayed() {
    final d = _display;
    if (d == null || d.fullRequestedAt != null) return false;
    d.fullRequestedAt = clock.now();
    d.timer?.cancel();
    requestFrame();
    return true;
  }

  void _emitDisplay(_Display? d) {
    if (d == null || !identical(d, _display)) return;
    // The first screen is measured from the process start, which may not have arrived yet.
    if (d.startAt == null && !_startKnown) return;
    _display = null;
    d.timer?.cancel();
    final from = d.startAt ?? _start?.processStartMs;
    final shown = d.shownAt;
    if (from == null || shown == null || !_valid(shown - from)) return;
    final full = d.fullAt == null ? null : max(d.fullAt!, shown) - from;
    _emit('ouo.screen.display', {
      'app.screen.name': d.screen,
      'ouo.screen.ttid_ms': _ms(shown - from),
      if (full != null && _valid(full)) 'ouo.screen.ttfd_ms': _ms(full),
    }, shown.round());
  }

  void _closeWindow() {
    final w = _window;
    _window = null;
    if (w == null || w.total == 0) return;
    final end = clock.now();
    final period = (end - w.start).toDouble();
    if (!_valid(period) || period == 0) return;
    _emit('app.jank', {
      'ouo.vital.window': w.kind,
      if (w.screen case final s?) 'app.screen.name': s,
      'app.jank.frame_count': w.slow + w.frozen,
      'app.jank.period': period / 1000,
      'app.jank.threshold': 1 / (refreshRate() > 0 ? refreshRate() : 60),
      'ouo.frames.total': w.total,
      'ouo.frames.slow': w.slow,
      'ouo.frames.frozen': w.frozen,
      'ouo.frames.delay_ms': _ms(w.delay),
    }, end);
  }

  void background() {
    _emitDisplay(_display);
    _closeWindow();
  }

  void foreground() => _window ??= _Window('screen', _screen, clock.now());
}
