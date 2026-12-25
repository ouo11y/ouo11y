import 'dart:async';
import 'dart:io';

import 'dart:ui' show ErrorCallback;

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

import 'drops.dart';
import 'guard.dart';
import 'otlp.dart';
import 'util.dart';

/// The type of an error. By `is` for the common ones: in an obfuscated build `runtimeType` prints
/// a made-up name.
String errorType(Object e) => switch (e) {
  FlutterError() => 'FlutterError',
  AssertionError() => 'AssertionError',
  RangeError() => 'RangeError',
  ArgumentError() => 'ArgumentError',
  TypeError() => 'TypeError',
  NoSuchMethodError() => 'NoSuchMethodError',
  UnimplementedError() => 'UnimplementedError',
  UnsupportedError() => 'UnsupportedError',
  StateError() => 'StateError',
  ConcurrentModificationError() => 'ConcurrentModificationError',
  StackOverflowError() => 'StackOverflowError',
  OutOfMemoryError() => 'OutOfMemoryError',
  FormatException() => 'FormatException',
  TimeoutException() => 'TimeoutException',
  MissingPluginException() => 'MissingPluginException',
  PlatformException() => 'PlatformException',
  HandshakeException() => 'HandshakeException',
  TlsException() => 'TlsException',
  SocketException() => 'SocketException',
  HttpException() => 'HttpException',
  FileSystemException() => 'FileSystemException',
  String() => 'Error',
  _ => _runtimeType(e),
};

String _runtimeType(Object e) {
  try {
    // What `Exception('...')` creates.
    final t = e.runtimeType.toString();
    return t == '_Exception' ? 'Exception' : t;
  } catch (_) {
    return 'Error';
  }
}

String errorMessage(Object e) => switch (e) {
  // Not the source text that failed to parse: it can hold anything.
  FormatException(:final message, :final offset) => offset == null ? message : '$message (at offset $offset)',
  // Not `details`: whatever the plugin put there.
  PlatformException(:final code, :final message) => message == null ? code : '$code: $message',
  _ => _stripPrefix(safeString(e)),
};

String _stripPrefix(String s) => s.startsWith('Exception: ') ? s.substring(11) : s;

/// What `--split-debug-info` leaves of a stack trace, and what `flutter symbolize` needs: the build
/// id of the symbols and where the code was loaded.
Map<String, Object> dartStackAttributes(String stack) {
  final base = RegExp(r'isolate_dso_base: ([0-9a-f]+)').firstMatch(stack)?[1];
  if (base == null) return const {};
  final build = RegExp(r"build_id: '([0-9a-f]+)'").firstMatch(stack)?[1];
  final arch = RegExp(r'os: (\w+) arch: (\w+)').firstMatch(stack);
  return {
    'ouo.dart.obfuscated': true,
    'ouo.dart.load_address': '0x$base',
    if (build != null) 'ouo.dart.build_id': build,
    if (arch != null) 'ouo.dart.arch': arch[2]!,
  };
}

Map<String, Object> exceptionAttributes(Object error, StackTrace? stack, {required bool handled, required String kind}) {
  // An empty trace says less than the one the error carries.
  final own = error is Error ? error.stackTrace : null;
  final text = safeString(stack ?? own ?? '');
  return {
    'exception.type': errorType(error),
    'exception.message': errorMessage(error),
    'exception.stacktrace': text,
    'ouo.exception.fatal': false,
    'ouo.exception.handled': handled,
    'ouo.exception.kind': kind,
    ...dartStackAttributes(text),
  };
}

/// Marks per object, for the values that can carry one (not strings, numbers or records). They
/// last two seconds: `throw const NoNetwork()` is the same object each time.
class ObjectMarks<T extends Object> {
  ObjectMarks(this._clock);
  final Clock _clock;
  final _marks = Expando<({T value, int us})>();
  T? operator [](Object? o) {
    try {
      final m = o == null ? null : _marks[o];
      return m == null || _clock.elapsedUs() - m.us > 2000000 ? null : m.value;
    } catch (_) {
      return null;
    }
  }

  void set(Object o, T value) {
    try {
      _marks[o] = (value: value, us: _clock.elapsedUs());
    } catch (_) {
      // A string, a number: cannot be told apart from an equal one, so not marked.
    }
  }
}

/// One error reaching several hooks is one record, and an error thrown on every frame is a few.
class ReportedErrors {
  ReportedErrors(this._clock, this._drops);
  final Clock _clock;
  final Drops _drops;
  late final _seen = ObjectMarks<bool>(_clock);
  final _repeats = <int, ({int since, int count})>{};

  static const windowMs = 60000;
  static const maxPerWindow = 5;

  /// False when this object was reported just before.
  bool add(Object error) {
    if (_seen[error] ?? false) return false;
    _seen.set(error, true);
    return true;
  }

  /// A layout error comes back with every frame: the same one is sent [maxPerWindow] times a minute.
  bool allow(Map<String, Object> attributes) {
    final key = Object.hash(attributes['exception.type'], attributes['exception.message'], attributes['exception.stacktrace']);
    final now = _clock.now();
    var r = _repeats[key];
    if (r == null || now - r.since >= windowMs || now < r.since) {
      if (_repeats.length >= 100) _repeats.clear();
      r = (since: now, count: 0);
    }
    _repeats[key] = (since: r.since, count: r.count + 1);
    if (r.count < maxPerWindow) return true;
    _drops.count('log', 'repeated');
    return false;
  }
}

/// Which trace an error belongs to: the span it escaped from, the active one, or a request that
/// failed less than 2 s before.
class TraceLinker {
  TraceLinker(this._clock);
  final Clock _clock;
  late final _spans = ObjectMarks<SpanContext>(_clock);
  ({SpanContext span, int at})? _lastFailed;

  void remember(Object error, SpanContext span) {
    if (_spans[error] == null) _spans.set(error, span);
  }

  void failedRequest(SpanContext span) => _lastFailed = (span: span, at: _clock.elapsedUs());

  ({SpanContext span, String link})? find(Object error, SpanContext? active) {
    if (_spans[error] case final own?) return (span: own, link: 'span');
    if (active != null) return (span: active, link: 'active_span');
    final f = _lastFailed;
    if (f != null && _clock.elapsedUs() - f.at <= 2000000) return (span: f.span, link: 'failed_request');
    return null;
  }
}

/// `FlutterError.onError` and `PlatformDispatcher.onError`, chained: the handler that was there
/// runs exactly as before, whatever happens in ours.
class ErrorHooks {
  ErrorHooks(this._guard, this._report);
  final Guard _guard;
  final void Function(Object error, StackTrace? stack, Map<String, Object> extra) _report;

  bool _installed = false;
  FlutterExceptionHandler? _flutter, _previousFlutter;
  ErrorCallback? _platform, _previousPlatform;

  void install() {
    if (_installed) return;
    _installed = true;
    final previousFlutter = _previousFlutter = FlutterError.onError;
    _flutter = FlutterError.onError = (details) {
      // Silent: the framework itself says it is not worth a report (an image that did not load).
      if (_installed && !details.silent) {
        _guard.run(
          'FlutterError.onError',
          () => _report(details.exception, details.stack, {
            if (details.library case final l?) 'ouo.flutter.library': l,
            if (details.context case final c?) 'ouo.flutter.context': safeString(c),
          }),
        );
      }
      previousFlutter?.call(details);
    };
    final dispatcher = PlatformDispatcher.instance;
    final previousPlatform = _previousPlatform = dispatcher.onError;
    _platform = dispatcher.onError = (error, stack) {
      if (_installed) _guard.run('PlatformDispatcher.onError', () => _report(error, stack, const {}));
      // Without another handler the engine prints the error, as it does without the SDK.
      return previousPlatform?.call(error, stack) ?? false;
    };
  }

  void uninstall() {
    if (!_installed) return;
    _installed = false;
    // Only while it is still ours: a handler set later calls ours, which now only passes on.
    if (identical(FlutterError.onError, _flutter)) FlutterError.onError = _previousFlutter;
    if (identical(PlatformDispatcher.instance.onError, _platform)) PlatformDispatcher.instance.onError = _previousPlatform;
  }
}

/// `app.screen.name`: the last segment of the path, with the one before it when it is a parameter.
String screenName(String path) {
  final parts = path.split('/').where((p) => p.isNotEmpty).toList();
  if (parts.isEmpty) return path;
  return parts.last.startsWith(':') && parts.length > 1 ? '${parts[parts.length - 2]}/${parts.last}' : parts.last;
}
