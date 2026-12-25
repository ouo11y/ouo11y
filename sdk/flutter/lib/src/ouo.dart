import 'dart:async' as async;
import 'dart:isolate' if (dart.library.js_interop) 'isolate_stub.dart';

import 'package:flutter/foundation.dart';

import 'config.dart';
import 'core/stub.dart' if (dart.library.io) 'core/core.dart';
import 'engine.dart';

/// ouo11y for Flutter. Start it first thing in `main`:
///
/// ```dart
/// void main() {
///   Ouo.init(const OuoConfig(
///     endpoint: 'https://otel.example.com',
///     projectId: 'shop',
///     projectToken: 'token',
///     service: OuoService(name: 'shop-app', version: '1.4.0+52'),
///   ));
///   runApp(const OuoRoot(child: MyApp()));
/// }
/// ```
///
/// No member ever throws. Before [init], after [shutdown], on web and on desktop all of them do
/// nothing.
abstract final class Ouo {
  static OuoEngine? _engine;
  static RawReceivePort? _errors;

  /// Starts the SDK. Returns at once: what needs native code goes on behind it, and what is
  /// recorded meanwhile is kept. A second call while it runs is ignored.
  static void init(OuoConfig config) {
    if (_engine case final e? when !e.closed) return;
    _safely(() => _engine = createEngine(config));
  }

  /// Completes when the session has started (or the SDK knows it cannot run). Never fails.
  static Future<void> get ready => _get((e) => e.ready) ?? Future.value();

  /// Ends the session, sends what is queued (at most `transport.shutdownDeadline`), and takes
  /// every hook out. [init] can be called again.
  static Future<void> shutdown() {
    final e = _engine;
    _engine = null;
    _errors?.close();
    _errors = null;
    return e == null ? Future.value() : _safely(e.shutdown) ?? Future.value();
  }

  /// Sends what is queued.
  static Future<void> flush() => _get((e) => e.flush()) ?? Future.value();

  static String? get sessionId => _get<String?>((e) => e.sessionId);

  /// Ends the session and starts a new one, for example at sign-out.
  static void restartSession() => _get((e) => e.restartSession());

  /// The signed-in user, or null at sign-out. [attributes] are sent as `ouo.attr.<key>`.
  static void setUser(String? id, {Attributes attributes = const {}}) =>
      _get((e) => e.setUser(id == null || id.isEmpty ? null : OuoUser(id, attributes: attributes)));

  /// Adds to what every later record carries as `ouo.attr.<key>`: a plan, a store, an experiment.
  /// Keys are letters, digits and `_`, at most 40; at most 20 of them.
  static void setAttributes(Attributes attributes) => _get((e) => e.setAttributes(attributes));
  static void removeAttribute(String key) => _get((e) => e.removeAttribute(key));

  /// Attributes for every later record under exactly these names. Replaces the previous set.
  static void setGlobalAttributes(Attributes attributes) => _get((e) => e.setGlobalAttributes(attributes));

  /// Consent, each kind on its own. Without telemetry consent nothing is stored or sent;
  /// withdrawing it deletes what was not sent.
  static void setConsent({bool? telemetry, bool? replay}) => _get((e) => e.setConsent(telemetry: telemetry, replay: replay));

  static void recordEvent(String name, {Attributes? attributes, String? body}) => _get((e) => e.recordEvent(name, attributes, body));

  /// An error the app caught.
  static void recordException(Object error, {StackTrace? stackTrace, Attributes? attributes}) => _get((e) => e.recordException(error, stackTrace, attributes));

  /// The screen the user is on, for navigation the [OuoNavigatorObserver] cannot see (tabs).
  static void trackNavigation(String path, {Attributes? attributes}) => _get((e) => e.trackNavigation(path, attributes));
  static void trackTap(String target, {String? path, OuoGesture gesture = OuoGesture.tap}) => _get((e) => e.trackTap(target, path, gesture));

  /// The user is active in a way the SDK cannot see: keeps the session alive.
  static void recordActivity() => _get((e) => e.recordActivity());

  /// The current screen shows its content (time to full display).
  static void reportFullyDisplayed() => _get((e) => e.reportFullyDisplayed());

  static OuoSpan startSpan(String name, {Attributes? attributes, OuoSpan? parent, OuoSpanKind kind = OuoSpanKind.internal}) =>
      _get((e) => e.startSpan(name, attributes: attributes, parent: parent, kind: kind)) ?? const NoopSpan();

  /// Runs [body] inside a span. Requests, logs and spans made in it belong to it. What it throws
  /// is recorded and thrown on.
  static T withSpan<T>(String name, T Function(OuoSpan span) body, {Attributes? attributes, OuoSpan? parent, OuoSpanKind kind = OuoSpanKind.internal}) {
    final e = _engine;
    return e == null ? body(const NoopSpan()) : e.withSpan(name, body, attributes: attributes, parent: parent, kind: kind);
  }

  /// For an HTTP client that does not use `dart:io`.
  static OuoRequest startRequest(String method, Uri url) => _get((e) => e.startRequest(method, url)) ?? const NoopRequest();

  static void log(OuoLogLevel level, String message, {Attributes? attributes, OuoSpan? span}) => _get((e) => e.log(level, message, attributes, span));

  /// What the user has to say. Returns its id, or null when [message] is empty.
  static String? feedback(String message, {String? contact, bool screenshot = false}) => _get<String?>((e) => e.feedback(message, contact, screenshot));

  static const replay = OuoReplay._();

  /// Runs [body] in a zone whose uncaught errors are recorded, then given to [onError]. The SDK
  /// does not need it: `PlatformDispatcher.onError` sees errors outside of zones.
  static R? runZonedGuarded<R>(R Function() body, void Function(Object error, StackTrace stack) onError) => async.runZonedGuarded(body, (error, stack) {
    _get((e) => e.unhandledError(error, stack));
    onError(error, stack);
  });

  /// Give it to `Isolate.spawn(onError: ...)` or `isolate.addErrorListener`: uncaught errors of
  /// that isolate are recorded here. Null when the SDK is off.
  static SendPort? get isolateErrorPort {
    if (_engine == null) return null;
    return _safely(() {
      final port = _errors ??= RawReceivePort()
        ..keepIsolateAlive = false
        ..handler = (Object? message) {
          if (message case [final Object? error, final Object? stack]) {
            _get((e) => e.unhandledError(RemoteError('$error', '${stack ?? ''}'), stack == null ? null : StackTrace.fromString('$stack')));
          }
        };
      return port.sendPort;
    });
  }

  static T? _get<T>(T Function(OuoEngine e) fn) {
    final e = _engine;
    return e == null ? null : _safely(() => fn(e));
  }

  /// The outermost guard; the engine has its own, which counts.
  static T? _safely<T>(T Function() fn) {
    try {
      return fn();
    } catch (_) {
      return null;
    }
  }

  /// Used by the SDK's widgets and tests.
  @internal
  static OuoEngine? get engine => _engine;
  @visibleForTesting
  static set engine(OuoEngine? e) => _engine = e;
}

/// `Ouo.replay`.
class OuoReplay {
  const OuoReplay._();
  bool get isRecording => Ouo._get((e) => e.replay.isRecording) ?? false;
  void start() => Ouo._get((e) => e.replay.start());
  void stop() => Ouo._get((e) => e.replay.stop());
  void pause() => Ouo._get((e) => e.replay.pause());
  void resume() => Ouo._get((e) => e.replay.resume());

  /// Record nothing until [showScreen]: for a screen that must never be seen.
  void hideScreen() => Ouo._get((e) => e.replay.hideScreen());
  void showScreen() => Ouo._get((e) => e.replay.showScreen());

  /// Send a buffered replay (`onErrorSampleRate`) now.
  void capture() => Ouo._get((e) => e.replay.capture());
}
