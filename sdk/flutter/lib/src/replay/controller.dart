import 'dart:async';
import 'dart:math';

import 'package:flutter/gestures.dart';

import '../config.dart';
import '../core/drops.dart';
import '../core/guard.dart';
import '../core/native.dart';
import '../core/sampling.dart';
import '../core/util.dart';
import '../engine.dart';
import 'capture.dart';

const _schemaUrl = 'https://opentelemetry.io/schemas/client-side-dev/0.1.0-dev';

/// After the last hidden screen was left, the transition out of it can still show it. The one of
/// iOS takes 500 ms.
const showDelay = Duration(seconds: 1);

enum _Plan { session, buffer }

/// Which sessions are recorded and how, consent, hidden screens, and the calls to the native
/// stream (`sdk/react-native/src/replay.ts` has the same rules).
class ReplayController implements OuoReplayEngine {
  ReplayController({
    required this.config,
    required this.native,
    required this.clock,
    required this.guard,
    required this.drops,
    required this.sampledFor,
    required this.onHidden,
    required bool allowed,
    required this.logsUrl,
    required this.scopeVersion,
  }) : options = config.replay,
       _allowed = allowed;

  final OuoConfig config;
  final OuoReplayOptions options;
  final NativeBridge native;
  final Clock clock;
  final Guard guard;
  final Drops drops;
  final bool? Function(String sessionId) sampledFor;
  final void Function(String reason) onHidden;
  final String logsUrl;
  final String scopeVersion;

  /// Set when the SDK is ready, before the first session.
  Map<String, Object> resource = const {};
  String? previousExit;

  late final Capturer _capturer = Capturer(
    options: options,
    clock: clock,
    guard: guard,
    onPicture: _send,
    onDropped: (_) => drops.count('replay', 'frame_dropped'),
  );

  _Plan? _active;
  bool _captured = false;
  String? _sessionId;
  String? _pendingStart;
  bool _paused = false;
  bool _allowed;
  bool _foreground = true;
  bool _screenHidden = false, _manualHidden = false;

  /// The two reasons of [_screenHidden].
  bool _pathHidden = false, _belowHidden = false;
  Timer? _showing;
  final _lastCounters = <String, int>{};

  bool get _hidden => _screenHidden || _manualHidden || _showing != null;

  void _native(String method, [Object? arguments]) => unawaited(native.call<Object>(method, arguments));

  _Plan? _planFor(String id) {
    if (!(sampledFor(id) ?? sampled(id, config.sampling.sessionRate, 'session'))) return null;
    if (sampled(id, options.sampleRate, 'replay')) return _Plan.session;
    return sampled(id, options.onErrorSampleRate, 'replay_on_error') ? _Plan.buffer : null;
  }

  void _start(String id) {
    if (_active != null) return;
    final plan = _planFor(id);
    if (plan == null) return guard.log('replay: this session is not in the sample');
    if (!_allowed) {
      _pendingStart = id;
      return;
    }
    if (_hidden) {
      // One mark per stretch and session.
      if (_pendingStart != id && !_paused) onHidden(_screenHidden ? 'screen' : 'manual');
      _pendingStart = id;
      return;
    }
    _pendingStart = null;
    _active = plan;
    _captured = false;
    _native('replayStart', {
      'sessionId': id,
      'projectId': config.projectId,
      'projectToken': config.projectToken,
      'logsUrl': logsUrl,
      'resource': resource,
      'schemaUrl': _schemaUrl,
      'scopeVersion': scopeVersion,
      'previousExit': ?previousExit,
      if (plan == _Plan.buffer) 'bufferSeconds': options.bufferDuration > Duration.zero ? max(1, options.bufferDuration.inSeconds) : 60,
      'debug': config.debug,
    });
    previousExit = null;
    guard.log('replay: started', plan.name);
    _update();
  }

  /// Pictures are taken while recording, visible and not paused.
  void _update() {
    if (_active != null && !_paused && !_hidden && _foreground) {
      _capturer.start();
    } else if (_capturer.running) {
      _capturer.stop();
      if (_active != null) _native('replayGap');
    }
  }

  void _stop(String reason) {
    _capturer.stop();
    if (_active == null) return;
    _active = null;
    _native('replayEnd', {'reason': reason});
  }

  Future<void> _send(Picture p, String reason, bool keyframe) async {
    final ok = await native.call<bool>('replayFrame', {
      'pixels': p.pixels,
      'width': p.width,
      'height': p.height,
      'scale': p.scale,
      'reason': reason,
      'timestampMs': p.at,
      'keyframe': keyframe,
    });
    if (ok != false || _active == null) return;
    // The stream ended by itself (its size limit): nothing more to record for this session.
    guard.log('replay: the stream ended');
    _active = null;
    _capturer.stop();
  }

  void sessionStarted(String id) {
    if (id == _sessionId) return;
    _sessionId = id;
    if (_active == null) {
      _pendingStart = null;
      return _start(id);
    }
    if (_active == _Plan.session && _planFor(id) == _Plan.session) {
      _native('replayRotate', {'sessionId': id});
      if (_hidden && !_paused) onHidden(_screenHidden ? 'screen' : 'manual');
      _capturer.request('timer', keyframe: true);
      return;
    }
    // Recorded differently from the one before.
    _stop('session_end');
    _start(id);
  }

  /// First thing on a navigation: a hidden screen stops the pictures before it is drawn.
  void setScreen(String path) {
    _capturer.forgetSensitive();
    _pathHidden = screenExcluded(options.excludeScreens, path);
    _setHidden(screen: _pathHidden || _belowHidden, manual: _manualHidden);
  }

  /// The page below shows while the one on top is dragged away; null when that is over.
  void below(String? path) {
    _belowHidden = path != null && screenExcluded(options.excludeScreens, path);
    _setHidden(screen: _pathHidden || _belowHidden, manual: _manualHidden);
  }

  void screenChanged() {
    if (_active == null) return;
    _native('replaySetViewId', {'id': newId()});
    _capturer.request('navigation');
  }

  /// The screen the feedback is about, whole.
  void feedbackSent() => _capturer.request('feedback', keyframe: true);

  void _setHidden({required bool screen, required bool manual}) {
    final was = _screenHidden || _manualHidden;
    _screenHidden = screen;
    _manualHidden = manual;
    final now = screen || manual;
    if (was == now) return;
    if (!now) {
      _showing = clock.timer(
        showDelay,
        () => guard.run('timer.replay', () {
          _showing = null;
          if (_pendingStart case final id? when _active == null) _start(id);
          _update();
        }),
      );
      return;
    }
    if (_showing != null) {
      // Hidden again at once: the same stretch goes on.
      _showing!.cancel();
      _showing = null;
      return;
    }
    if (_active == null || _paused) return;
    _update();
    onHidden(screen ? 'screen' : 'manual');
  }

  /// A buffered replay is sent on the first unhandled error.
  void trigger(String trigger) {
    if (_active != _Plan.buffer || _captured) return;
    _captured = true;
    _native('replayCapture', {'trigger': trigger});
  }

  void lifecycle({required bool foreground}) {
    if (_foreground == foreground) return;
    _foreground = foreground;
    _update();
  }

  int? _pointer;
  int _movedAt = 0;
  Offset _at = Offset.zero;

  void pointer(PointerEvent e) {
    if (_active == null || !_capturer.running) return;
    final phase = switch (e) {
      PointerDownEvent() => 'began',
      PointerMoveEvent() => 'moved',
      PointerUpEvent() || PointerCancelEvent() => 'ended',
      _ => null,
    };
    if (phase == null) return;
    if (phase == 'began') {
      _capturer.forgetSensitive();
      if (_pointer != null || _capturer.isSensitive(e.localPosition)) return;
      _pointer = e.pointer;
    }
    if (e.pointer != _pointer) return;
    // A cancel has no position, and an end inside a mask must not tell where: both end where the finger was last seen.
    if (e is! PointerCancelEvent && !_capturer.isSensitive(e.localPosition)) _at = e.localPosition;
    final now = clock.now();
    if (phase == 'moved') {
      if (now - _movedAt < 50 || _capturer.isSensitive(e.localPosition)) return;
      _movedAt = now;
    } else if (phase == 'ended') {
      _pointer = null;
    }
    _native('replayTouch', {'phase': phase, 'x': _at.dx, 'y': _at.dy, 'timestampMs': now});
  }

  Future<void> flush() async {
    if (_active != null) await native.call<Object>('replayFlush');
  }

  /// `Ouo.shutdown`.
  void end() {
    _showing?.cancel();
    _showing = null;
    _pendingStart = null;
    _stop('session_end');
  }

  bool get allowed => _allowed;

  void setAllowed(bool allowed) {
    if (allowed == _allowed) return;
    _allowed = allowed;
    if (!allowed) {
      if (_active != null) _pendingStart = _sessionId;
      _active = null;
      _capturer.stop();
      // Alone: an end record queued by a stop would be one more record without consent.
      _native('replayDiscard');
      return;
    }
    if (_pendingStart ?? _sessionId case final id?) _start(id);
  }

  static const _reasons = {
    'replay.frames_dropped': 'frame_dropped',
    'replay.events_dropped': 'event_dropped',
    'replay.store_refused': 'store_refused',
    'replay.rejected_status': 'rejected_status',
    'replay.partial_rejected': 'partial_rejected',
    'replay.evicted': 'outbox_evicted',
  };

  /// Adds what the native side dropped since the last call.
  Future<void> readDrops() async {
    final counters = await native.call<Map<Object?, Object?>>('replayDiagnostics');
    if (counters == null) return;
    _reasons.forEach((key, reason) {
      final v = counters[key];
      if (v is! num || v < 0) return;
      final before = _lastCounters[key] ?? 0;
      _lastCounters[key] = v.toInt();
      // Lower than before: the count started over.
      drops.count('replay', reason, v >= before ? v.toInt() - before : v.toInt());
    });
  }

  // ---- public API ----

  @override
  bool get isRecording => _capturer.running;

  @override
  void start() {
    _paused = false;
    if (_sessionId case final id? when _active == null) _start(id);
    _update();
  }

  @override
  void stop() {
    // As a pause too: the next session does not start it again.
    _paused = true;
    _pendingStart = null;
    _stop('stop');
  }

  @override
  void pause() {
    _paused = true;
    _update();
  }

  @override
  void resume() {
    _paused = false;
    _update();
  }

  @override
  void hideScreen() => _setHidden(screen: _screenHidden, manual: true);
  @override
  void showScreen() => _setHidden(screen: _screenHidden, manual: false);
  @override
  void capture() => trigger('manual');
}

/// A string matches the path or the screen's name whole, or as a prefix with a final `*`. A
/// pattern that fails hides the screen: it was given to keep something out.
bool screenExcluded(List<Pattern> patterns, String path) {
  if (path.isEmpty) return false;
  bool matches(Pattern p, String v) {
    if (p is String) return p.endsWith('*') ? v.startsWith(p.substring(0, p.length - 1)) : v == p;
    try {
      return p.allMatches(v).isNotEmpty;
    } catch (_) {
      return true;
    }
  }

  final name = path.substring(path.lastIndexOf('/') + 1);
  return patterns.any((p) => matches(p, path) || matches(p, name));
}

/// Replay is off.
class NoReplay implements OuoReplayEngine {
  const NoReplay();
  @override
  bool get isRecording => false;
  @override
  void start() {}
  @override
  void stop() {}
  @override
  void pause() {}
  @override
  void resume() {}
  @override
  void hideScreen() {}
  @override
  void showScreen() {}
  @override
  void capture() {}
}
