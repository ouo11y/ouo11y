import 'dart:async';
import 'dart:convert';
import 'dart:io';

import '../config.dart';
import 'errors.dart';
import 'guard.dart';
import 'otlp.dart';
import 'privacy.dart';
import 'telemetry.dart';
import 'util.dart';

/// Records requests: one client span each, `http.request` or `http.request.failed` on the
/// timeline, and a `traceparent` for the URLs the app listed.
class RequestTracer {
  RequestTracer({
    required this.config,
    required this.telemetry,
    required this.guard,
    required this.linker,
    required this.sanitizeUrl,
    required this.sessionId,
    required this.mayPropagate,
    required List<String> ownUrls,
    required this.endSpan,
    required this.emit,
  }) : _own = ownUrls;
  final OuoConfig config;
  final Telemetry telemetry;
  final Guard guard;
  final TraceLinker linker;
  final UrlSanitizer sanitizeUrl;
  final String? Function() sessionId;

  /// Consent was given: ids go to other servers too.
  final bool Function() mayPropagate;
  final void Function(SpanData span) endSpan;
  final void Function(String name, Map<String, Object> attributes, {String? body, OuoLogLevel severity, SpanContext? span}) emit;
  final List<String> _own;
  bool active = true;

  /// Null when this request is not recorded.
  TracedRequest? start(String method, Uri uri) {
    if (!active || guard.disabled) return null;
    return guard.run<TracedRequest?>('http.start', () {
      final url = uri.toString();
      // The SDK's own uploads are never traced.
      if (_own.any((o) => url == o || url.startsWith('$o?')) || matchesAny(url, config.tracing.ignoreUrls)) return null;
      final verb = method.toUpperCase();
      final recorded = sanitizeUrl(url);
      // The parts come from what may be recorded, not from the request.
      final shown = Uri.tryParse(recorded);
      final span = telemetry.startSpan(
        'HTTP $verb',
        kind: OuoSpanKind.client,
        attributes: {
          'http.request.method': verb,
          'url.full': recorded,
          if (shown != null && shown.host.isNotEmpty) ...{
            'server.address': shown.host,
            'url.scheme': shown.scheme,
            'url.path': shown.path.isEmpty ? '/' : shown.path,
            if (shown.port > 0) 'server.port': shown.port,
          },
        },
      );
      final headers = <String, String>{};
      if (mayPropagate() && propagatesTo(uri, config.tracing.propagateTo)) {
        headers['traceparent'] = traceparent(span.context);
        if (config.tracing.sessionBaggage) {
          if (sessionId() case final id?) headers['baggage'] = 'session.id=$id';
        }
      }
      return TracedRequest._(this, span, verb, recorded, headers);
    });
  }
}

String traceparent(SpanContext c) => '00-${c.traceId}-${c.spanId}-${c.sampled ? '01' : '00'}';

class TracedRequest implements OuoRequest {
  TracedRequest._(this._tracer, this._span, this._method, this._url, this.headers);
  final RequestTracer _tracer;
  final SpanData _span;
  final String _method;
  final String _url;
  @override
  final Map<String, String> headers;
  bool _done = false;

  Map<String, Object> get _attributes => {'http.request.method': _method, 'url.full': _url};

  void _end(void Function() fn) {
    if (_done) return;
    _done = true;
    _tracer.guard.run('http.end', () {
      _tracer.telemetry.finish(_span);
      fn();
      _tracer.endSpan(_span);
    });
  }

  @override
  void finished(int statusCode) => _end(() {
    _span.attributes['http.response.status_code'] = statusCode;
    if (statusCode >= 500 || statusCode <= 0) {
      _span
        ..error = true
        ..statusMessage = 'HTTP $statusCode';
      _failed(statusCode, null);
    } else if (_tracer.config.timeline.requests) {
      _tracer.emit('http.request', {..._attributes, 'http.response.status_code': statusCode}, body: '$_method $_url', span: _span.context);
    }
  });

  @override
  void failed(Object error, [StackTrace? stackTrace]) => _error(error, cancelled: false);

  void _error(Object error, {required bool cancelled}) => _end(() {
    final type = cancelled ? 'AbortError' : errorType(error);
    _span
      ..attributes['error.type'] = type
      ..error = true
      ..statusMessage = cancelled ? 'aborted' : _tracer.sanitizeUrl.inText(errorMessage(error));
    // The app cancelling is not a failed backend.
    if (!cancelled) _failed(0, type);
    _tracer.linker.remember(error, _span.context);
  });

  void _failed(int status, String? type) {
    _span.attributes['ouo.http.failed'] = true;
    _tracer.emit(
      'http.request.failed',
      {..._attributes, 'http.response.status_code': status, 'error.type': ?type},
      body: '$_method $_url',
      severity: OuoLogLevel.error,
      span: _span.context,
    );
    _tracer.linker.failedRequest(_span.context);
  }
}

/// Every `HttpClient` made after `Ouo.init` goes through here: `package:http`, Dio,
/// `Image.network` and `WebSocket.connect` all use one. The overrides the app had keep making
/// the clients.
class OuoHttpOverrides extends HttpOverrides {
  OuoHttpOverrides._(this._previous, this._tracer);
  final HttpOverrides? _previous;
  final RequestTracer _tracer;

  // The global one, not the one of a zone the app may be calling from.
  static HttpOverrides? get _global => Zone.root.run(() => HttpOverrides.current);

  static void Function() install(RequestTracer tracer) {
    final previous = _global;
    final ours = OuoHttpOverrides._(previous, tracer);
    HttpOverrides.global = ours;
    return () {
      tracer.active = false;
      if (identical(_global, ours)) HttpOverrides.global = previous;
    };
  }

  @override
  HttpClient createHttpClient(SecurityContext? context) {
    final client = _previous?.createHttpClient(context) ?? super.createHttpClient(context);
    return _tracer.active ? _Client(client, _tracer) : client;
  }

  @override
  String findProxyFromEnvironment(Uri url, Map<String, String>? environment) =>
      _previous?.findProxyFromEnvironment(url, environment) ?? super.findProxyFromEnvironment(url, environment);
}

/// Forwards everything; only [open] and [openUrl] do more.
class _Client implements HttpClient {
  _Client(this._inner, this._tracer);
  final HttpClient _inner;
  final RequestTracer _tracer;

  @override
  Future<HttpClientRequest> openUrl(String method, Uri url) => _open(_tracer.start(method, url), () => _inner.openUrl(method, url));

  @override
  Future<HttpClientRequest> open(String method, String host, int port, String path) {
    final traced = _tracer.guard.run<TracedRequest?>('http.open', () {
      final split = path.indexOf('?');
      return _tracer.start(
        method,
        Uri(scheme: 'http', host: host, port: port, path: split < 0 ? path : path.substring(0, split), query: split < 0 ? null : path.substring(split + 1)),
      );
    });
    return _open(traced, () => _inner.open(method, host, port, path));
  }

  Future<HttpClientRequest> _open(TracedRequest? traced, Future<HttpClientRequest> Function() send) {
    if (traced == null) return send();
    final Future<HttpClientRequest> opened;
    try {
      opened = send();
    } catch (e) {
      traced.failed(e);
      rethrow;
    }
    return opened.then(
      (r) => _Request(r, traced),
      onError: (Object e, StackTrace s) {
        traced.failed(e);
        Error.throwWithStackTrace(e, s);
      },
    );
  }

  @override
  Future<HttpClientRequest> get(String host, int port, String path) => open('get', host, port, path);
  @override
  Future<HttpClientRequest> getUrl(Uri url) => openUrl('get', url);
  @override
  Future<HttpClientRequest> post(String host, int port, String path) => open('post', host, port, path);
  @override
  Future<HttpClientRequest> postUrl(Uri url) => openUrl('post', url);
  @override
  Future<HttpClientRequest> put(String host, int port, String path) => open('put', host, port, path);
  @override
  Future<HttpClientRequest> putUrl(Uri url) => openUrl('put', url);
  @override
  Future<HttpClientRequest> delete(String host, int port, String path) => open('delete', host, port, path);
  @override
  Future<HttpClientRequest> deleteUrl(Uri url) => openUrl('delete', url);
  @override
  Future<HttpClientRequest> head(String host, int port, String path) => open('head', host, port, path);
  @override
  Future<HttpClientRequest> headUrl(Uri url) => openUrl('head', url);
  @override
  Future<HttpClientRequest> patch(String host, int port, String path) => open('patch', host, port, path);
  @override
  Future<HttpClientRequest> patchUrl(Uri url) => openUrl('patch', url);

  @override
  Duration get idleTimeout => _inner.idleTimeout;
  @override
  set idleTimeout(Duration v) => _inner.idleTimeout = v;
  @override
  Duration? get connectionTimeout => _inner.connectionTimeout;
  @override
  set connectionTimeout(Duration? v) => _inner.connectionTimeout = v;
  @override
  int? get maxConnectionsPerHost => _inner.maxConnectionsPerHost;
  @override
  set maxConnectionsPerHost(int? v) => _inner.maxConnectionsPerHost = v;
  @override
  bool get autoUncompress => _inner.autoUncompress;
  @override
  set autoUncompress(bool v) => _inner.autoUncompress = v;
  @override
  String? get userAgent => _inner.userAgent;
  @override
  set userAgent(String? v) => _inner.userAgent = v;
  @override
  set authenticate(Future<bool> Function(Uri url, String scheme, String? realm)? f) => _inner.authenticate = f;
  @override
  void addCredentials(Uri url, String realm, HttpClientCredentials credentials) => _inner.addCredentials(url, realm, credentials);
  @override
  set connectionFactory(Future<ConnectionTask<Socket>> Function(Uri url, String? proxyHost, int? proxyPort)? f) => _inner.connectionFactory = f;
  @override
  set findProxy(String Function(Uri url)? f) => _inner.findProxy = f;
  @override
  set authenticateProxy(Future<bool> Function(String host, int port, String scheme, String? realm)? f) => _inner.authenticateProxy = f;
  @override
  void addProxyCredentials(String host, int port, String realm, HttpClientCredentials credentials) =>
      _inner.addProxyCredentials(host, port, realm, credentials);
  @override
  set badCertificateCallback(bool Function(X509Certificate cert, String host, int port)? callback) => _inner.badCertificateCallback = callback;
  @override
  set keyLog(void Function(String line)? callback) => _inner.keyLog = callback;
  @override
  void close({bool force = false}) => _inner.close(force: force);

  /// A member a later Dart adds to [HttpClient]: the package still compiles, and says so at the call.
  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

/// Forwards everything; adds the trace headers just before the first byte leaves (so a
/// `traceparent` the app sets is seen and left alone) and watches how the request ends.
class _Request implements HttpClientRequest {
  _Request(this._inner, this._traced);
  final HttpClientRequest _inner;
  final TracedRequest _traced;
  bool _headersAdded = false;
  bool _aborted = false;
  Future<HttpClientResponse>? _watched;

  void _addHeaders() {
    if (_headersAdded) return;
    _headersAdded = true;
    if (_traced.headers.isEmpty) return;
    _traced._tracer.guard.run('http.headers', () {
      if (_inner.headers.value('traceparent') != null) return;
      _traced.headers.forEach((name, value) {
        final own = name == 'baggage' ? _inner.headers.value(name) : null;
        _inner.headers.set(name, own == null ? value : '$own,$value');
      });
    });
  }

  Future<HttpClientResponse> _watch(Future<HttpClientResponse> response) => _watched ??= response.then(
    (r) {
      _traced.finished(r.statusCode);
      return r;
    },
    onError: (Object e, StackTrace s) {
      _traced._error(e, cancelled: _aborted);
      Error.throwWithStackTrace(e, s);
    },
  );

  @override
  Future<HttpClientResponse> close() {
    _addHeaders();
    return _watch(_inner.close());
  }

  @override
  Future<HttpClientResponse> get done => _watch(_inner.done);

  @override
  void abort([Object? exception, StackTrace? stackTrace]) {
    _aborted = true;
    _inner.abort(exception, stackTrace);
    // An app that only calls abort() gets no answer to watch.
    if (_watched == null) _traced._error(exception ?? 'aborted', cancelled: true);
  }

  @override
  void add(List<int> data) {
    _addHeaders();
    _inner.add(data);
  }

  @override
  void addError(Object error, [StackTrace? stackTrace]) => _inner.addError(error, stackTrace);

  @override
  Future<dynamic> addStream(Stream<List<int>> stream) {
    _addHeaders();
    return _inner.addStream(stream);
  }

  @override
  Future<dynamic> flush() {
    _addHeaders();
    return _inner.flush();
  }

  @override
  void write(Object? object) {
    _addHeaders();
    _inner.write(object);
  }

  @override
  void writeAll(Iterable<dynamic> objects, [String separator = '']) {
    _addHeaders();
    _inner.writeAll(objects, separator);
  }

  @override
  void writeCharCode(int charCode) {
    _addHeaders();
    _inner.writeCharCode(charCode);
  }

  @override
  void writeln([Object? object = '']) {
    _addHeaders();
    _inner.writeln(object);
  }

  @override
  bool get persistentConnection => _inner.persistentConnection;
  @override
  set persistentConnection(bool v) => _inner.persistentConnection = v;
  @override
  bool get followRedirects => _inner.followRedirects;
  @override
  set followRedirects(bool v) => _inner.followRedirects = v;
  @override
  int get maxRedirects => _inner.maxRedirects;
  @override
  set maxRedirects(int v) => _inner.maxRedirects = v;
  @override
  int get contentLength => _inner.contentLength;
  @override
  set contentLength(int v) => _inner.contentLength = v;
  @override
  bool get bufferOutput => _inner.bufferOutput;
  @override
  set bufferOutput(bool v) => _inner.bufferOutput = v;
  @override
  Encoding get encoding => _inner.encoding;
  @override
  set encoding(Encoding v) => _inner.encoding = v;
  @override
  String get method => _inner.method;
  @override
  Uri get uri => _inner.uri;
  @override
  HttpHeaders get headers => _inner.headers;
  @override
  List<Cookie> get cookies => _inner.cookies;
  @override
  HttpConnectionInfo? get connectionInfo => _inner.connectionInfo;

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}
