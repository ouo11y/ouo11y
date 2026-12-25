import 'package:flutter/widgets.dart';

import 'config.dart';

/// What [Ouo] forwards to. The real one is `core/core.dart`; on web and desktop there is none.
abstract interface class OuoEngine {
  Future<void> get ready;

  /// Turned itself off: `init` may start another.
  bool get closed;
  Future<void> shutdown();
  Future<void> flush();
  String? get sessionId;
  void restartSession();
  void setUser(OuoUser? user);
  void setAttributes(Attributes attributes);
  void removeAttribute(String key);
  void setGlobalAttributes(Attributes attributes);
  void setConsent({bool? telemetry, bool? replay});
  void recordEvent(String name, Attributes? attributes, String? body);
  void recordException(Object error, StackTrace? stackTrace, Attributes? attributes);

  /// An error nothing caught: from a zone or another isolate.
  void unhandledError(Object error, StackTrace? stackTrace);
  void trackNavigation(String path, Attributes? attributes);
  void trackTap(String target, String? path, OuoGesture gesture);
  void recordActivity();
  void reportFullyDisplayed();
  OuoSpan startSpan(String name, {Attributes? attributes, OuoSpan? parent, OuoSpanKind kind});
  T withSpan<T>(String name, T Function(OuoSpan span) body, {Attributes? attributes, OuoSpan? parent, OuoSpanKind kind});
  OuoRequest startRequest(String method, Uri url);
  void log(OuoLogLevel level, String message, Attributes? attributes, OuoSpan? span);
  String? feedback(String message, String? contact, bool screenshot);
  OuoReplayEngine get replay;

  /// From [OuoRoot]; without [root] when that has left the tree under the finger.
  void pointer(PointerEvent event, Element? root);

  /// From [OuoNavigatorObserver]: the page a swipe back uncovers, null when the swipe is over.
  void screenBelow(String? path);
}

abstract interface class OuoReplayEngine {
  bool get isRecording;
  void start();
  void stop();
  void pause();
  void resume();
  void hideScreen();
  void showScreen();
  void capture();
}

class NoopSpan implements OuoSpan {
  const NoopSpan();
  @override
  String get traceId => '';
  @override
  String get spanId => '';
  @override
  String get traceparent => '';
  @override
  void setAttribute(String name, Object value) {}
  @override
  void setAttributes(Attributes attributes) {}
  @override
  void setError([String? message]) {}
  @override
  void end() {}
}

class NoopRequest implements OuoRequest {
  const NoopRequest();
  @override
  Map<String, String> get headers => const {};
  @override
  void finished(int statusCode) {}
  @override
  void failed(Object error, [StackTrace? stackTrace]) {}
}
