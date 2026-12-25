import 'package:flutter/foundation.dart';

/// Attributes of a record: strings, numbers and booleans. Other values are left out.
typedef Attributes = Map<String, Object?>;

/// Everything [Ouo.init] reads. Only the first four are required; an invalid one turns the SDK
/// into a no-op, any other invalid value falls back to its default. Nothing here ever throws.
@immutable
class OuoConfig {
  const OuoConfig({
    required this.endpoint,
    required this.projectId,
    required this.projectToken,
    required this.service,
    this.sampling = const OuoSampling(),
    this.session = const OuoSessionOptions(),
    this.replay = const OuoReplayOptions(),
    this.tracing = const OuoTracing(),
    this.errors = const OuoErrors(),
    this.timeline = const OuoTimeline(),
    this.vitals = true,
    this.privacy = const OuoPrivacy(),
    this.transport = const OuoTransport(),
    this.user,
    this.bundle,
    this.resource = const {},
    this.consentRequired = false,
    this.beforeSend,
    this.sanitizeUrl,
    this.selfDisableThreshold = 20,
    this.debug = false,
  });

  /// The Collector's OTLP/HTTP base URL, for example `https://otel.example.com`. Traces go to
  /// `/v1/traces`, events, logs and replay to `/v1/logs`.
  final String endpoint;

  /// Project id: the user name of the HTTP Basic credential. Has no `:`.
  final String projectId;

  /// Project token: the password of the credential. It can only write telemetry into one project,
  /// and is never written to a log line, a URL or a record.
  final String projectToken;

  final OuoService service;
  final OuoSampling sampling;
  final OuoSessionOptions session;
  final OuoReplayOptions replay;
  final OuoTracing tracing;
  final OuoErrors errors;
  final OuoTimeline timeline;

  /// App start, time to display per screen, slow and frozen frames.
  final bool vitals;

  final OuoPrivacy privacy;
  final OuoTransport transport;

  /// The user, when known at start. Later: `Ouo.setUser`.
  final OuoUser? user;

  /// The code-push patch the app runs (Shorebird and others).
  final OuoBundle? bundle;

  /// Extra resource attributes on everything the SDK sends. The SDK's own names win.
  final Attributes resource;

  /// Start with consent pending: nothing is stored or sent until `Ouo.setConsent`.
  final bool consentRequired;

  /// Sees every log record and span before it is kept or sent. Change the record and return it,
  /// or return null to drop it. A hook that throws leaves the record as it was. Replay does not
  /// pass here.
  final OuoRecord? Function(OuoRecord record)? beforeSend;

  /// Runs on every URL the SDK records, after its own sanitising.
  final String Function(String url)? sanitizeUrl;

  /// Internal errors after which the SDK turns itself off.
  final int selfDisableThreshold;

  /// Print what the SDK decides, with the prefix `[ouo]`. Never prints a record or the token.
  final bool debug;
}

/// What the app is. `version` ties errors to debug symbols: use the app's version and build.
@immutable
class OuoService {
  const OuoService({required this.name, required this.version, this.environment = 'production'});
  final String name;
  final String version;
  final String environment;
}

@immutable
class OuoSampling {
  const OuoSampling({this.sessionRate = 1, this.bypassPerSessionCap = 10});

  /// Share of sessions recorded, 0 to 1. Decided once per session.
  final double sessionRate;

  /// Unhandled errors are sent from unsampled sessions too, at most this many per session.
  final int bypassPerSessionCap;
}

@immutable
class OuoSessionOptions {
  const OuoSessionOptions({
    this.inactivityTimeout = const Duration(minutes: 30),
    this.maxDuration = const Duration(hours: 4),
    this.backgroundTimeout = const Duration(minutes: 15),
  });
  final Duration inactivityTimeout;
  final Duration maxDuration;
  final Duration backgroundTimeout;
}

/// Session replay. Off unless [enabled], and needs [OuoRoot] around the app. Text, inputs,
/// images, web views and platform views are black unless you say otherwise.
@immutable
class OuoReplayOptions {
  const OuoReplayOptions({
    this.enabled = false,
    this.sampleRate = 1,
    this.onErrorSampleRate = 0,
    this.bufferDuration = const Duration(seconds: 60),
    this.frameInterval = const Duration(seconds: 1),
    this.maskText = true,
    this.maskInputs = true,
    this.maskImages = true,
    this.maskPlatformViews = true,
    this.excludeScreens = const [],
  });
  final bool enabled;

  /// Share of the sampled sessions recorded whole.
  final double sampleRate;

  /// Share of the others that keep the last [bufferDuration] in memory and send it on the first
  /// unhandled error or `Ouo.replay.capture()`.
  final double onErrorSampleRate;
  final Duration bufferDuration;

  /// Shortest time between two pictures. A still screen costs nothing.
  final Duration frameInterval;
  final bool maskText;

  /// Passwords stay black whatever this says.
  final bool maskInputs;
  final bool maskImages;

  /// Web views, maps, camera and video.
  final bool maskPlatformViews;

  /// Screens that are never recorded: a name, a prefix ending in `*`, or a [RegExp].
  final List<Pattern> excludeScreens;
}

@immutable
class OuoTracing {
  const OuoTracing({this.enabled = true, this.propagateTo = const [], this.ignoreUrls = const [], this.sessionBaggage = false});

  /// Record requests made through `dart:io` (`package:http`, Dio, `Image.network`).
  final bool enabled;

  /// URLs that get a `traceparent` header: an origin with an optional path prefix
  /// (`https://api.shop.com/v2`), or a [RegExp] on the whole URL. None by default, and none
  /// before consent.
  final List<Pattern> propagateTo;

  /// URLs that are not recorded.
  final List<Pattern> ignoreUrls;

  /// Also send `baggage: session.id=...` to [propagateTo].
  final bool sessionBaggage;
}

@immutable
class OuoErrors {
  const OuoErrors({this.flutter = true, this.native = true});

  /// `FlutterError.onError` and `PlatformDispatcher.onError`.
  final bool flutter;

  /// Native crashes, hangs and terminations.
  final bool native;
}

@immutable
class OuoTimeline {
  const OuoTimeline({this.taps = true, this.tapLabels = true, this.appLifecycle = true, this.requests = true});
  final bool taps;

  /// Name a tap by its [OuoTag], key or semantics label. Off: by the kind of control only.
  /// Displayed text is never read.
  final bool tapLabels;
  final bool appLifecycle;
  final bool requests;
}

@immutable
class OuoPrivacy {
  const OuoPrivacy({this.urlQueryAllow = const [], this.keepUrlFragment = false});

  /// Query keys whose values are kept. All others become `REDACTED`.
  final List<String> urlQueryAllow;
  final bool keepUrlFragment;
}

@immutable
class OuoTransport {
  const OuoTransport({this.shutdownDeadline = const Duration(seconds: 2), this.maxRequestBytes = 1024 * 1024});
  final Duration shutdownDeadline;
  final int maxRequestBytes;
}

/// The signed-in user. [attributes] become `ouo.attr.<key>` on everything recorded from then on.
@immutable
class OuoUser {
  const OuoUser(this.id, {this.attributes = const {}});
  final String id;
  final Attributes attributes;
}

@immutable
class OuoBundle {
  const OuoBundle(this.id, {this.channel});
  final String id;
  final String? channel;
}

enum OuoRecordType { log, span }

/// What `beforeSend` sees: a copy, free to change.
class OuoRecord {
  OuoRecord({required this.type, required this.name, this.body, required this.attributes});
  final OuoRecordType type;

  /// The event name, or the span name (which the hook may change).
  String name;
  String? body;
  final Map<String, Object> attributes;
}

enum OuoLogLevel {
  trace(1, 'TRACE'),
  debug(5, 'DEBUG'),
  info(9, 'INFO'),
  warn(13, 'WARN'),
  error(17, 'ERROR'),
  fatal(21, 'FATAL');

  const OuoLogLevel(this.number, this.text);
  final int number;
  final String text;
}

enum OuoSpanKind {
  internal(1),
  server(2),
  client(3),
  producer(4),
  consumer(5);

  const OuoSpanKind(this.number);
  final int number;
}

enum OuoGesture {
  tap('tap', 'Tap'),
  longPress('long_press', 'Long press'),
  swipe('swipe', 'Swipe');

  const OuoGesture(this.wire, this.words);
  final String wire;
  final String words;
}

/// A piece of work being timed. Every method is safe to call after [end] and when the SDK is off.
abstract class OuoSpan {
  String get traceId;
  String get spanId;

  /// The W3C `traceparent` header of this span, empty when the SDK is off.
  String get traceparent;
  void setAttribute(String name, Object value);
  void setAttributes(Attributes attributes);
  void setError([String? message]);
  void end();
}

/// A request sent by a client the SDK does not see (`cronet_http`, `cupertino_http`, gRPC).
/// Send [headers] with it, then call one of the two ends.
abstract class OuoRequest {
  /// Trace headers for this URL; empty when it is not in `propagateTo`.
  Map<String, String> get headers;
  void finished(int statusCode);
  void failed(Object error, [StackTrace? stackTrace]);
}
