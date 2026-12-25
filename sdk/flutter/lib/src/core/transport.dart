import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:isolate';
import 'dart:typed_data';

import 'drops.dart';
import 'guard.dart';
import 'outbox.dart';
import 'util.dart';

const _sendTimeout = Duration(seconds: 15);

/// Sends one gzipped OTLP request. Made through `HttpClient()`, so the app's own `HttpOverrides`
/// (a proxy, a private CA) apply to the SDK as well.
class HttpSender {
  HttpSender(this.endpoint, String projectId, String projectToken) : _auth = 'Basic ${base64Encode(utf8.encode('$projectId:$projectToken'))}';
  final String endpoint;
  final String _auth;
  HttpClient? _client;

  Uri uri(Signal signal) => Uri.parse('$endpoint/v1/${signal.path}');

  Future<SendResult> send(Signal signal, Uint8List body) async {
    final client = _client ??= HttpClient()..connectionTimeout = _sendTimeout;
    HttpClientRequest? request;
    try {
      return await () async {
        final r = request = await client.postUrl(uri(signal));
        r.followRedirects = false;
        r.headers
          ..set(HttpHeaders.authorizationHeader, _auth)
          ..set(HttpHeaders.contentTypeHeader, 'application/json')
          ..set(HttpHeaders.contentEncodingHeader, 'gzip');
        r.contentLength = body.length;
        r.add(body);
        final response = await r.close();
        final text = await _read(response);
        final ok = response.statusCode >= 200 && response.statusCode < 300;
        return (
          status: response.statusCode,
          retryAfterMs: parseRetryAfter(response.headers.value(HttpHeaders.retryAfterHeader), DateTime.now()),
          rejected: ok ? partialRejected(text) : 0,
        );
      }().timeout(_sendTimeout);
    } catch (_) {
      request?.abort();
      return (status: 0, retryAfterMs: null, rejected: 0);
    }
  }

  /// The answer up to 64 KB; the rest is read and thrown away so the connection can be reused.
  Future<String> _read(HttpClientResponse response) async {
    final bytes = BytesBuilder(copy: false);
    await for (final chunk in response) {
      if (bytes.length < 65536) bytes.add(chunk);
    }
    return utf8.decode(bytes.takeBytes(), allowMalformed: true);
  }

  void close() {
    _client?.close();
    _client = null;
  }
}

int? parseRetryAfter(String? value, DateTime now) {
  if (value == null) return null;
  final seconds = num.tryParse(value.trim());
  if (seconds != null) return seconds.isFinite && seconds > 0 ? (seconds * 1000).round() : 0;
  try {
    final ms = HttpDate.parse(value).difference(now).inMilliseconds;
    return ms > 0 ? ms : 0;
  } catch (_) {
    return null;
  }
}

/// Records a 2xx answer refused: `{"partialSuccess":{"rejectedLogRecords":"3"}}`.
int partialRejected(String body) {
  if (!body.contains('artial')) return 0;
  try {
    final json = jsonDecode(body) as Map<String, Object?>;
    final p = (json['partialSuccess'] ?? json['partial_success']) as Map<String, Object?>?;
    final n = p?['rejectedLogRecords'] ?? p?['rejectedSpans'] ?? p?['rejected_log_records'] ?? p?['rejected_spans'];
    final count = n is num ? n.toInt() : int.tryParse('$n') ?? 0;
    return count > 0 ? count : 0;
  } catch (_) {
    return 0;
  }
}

Uint8List _gzip(Uint8List bytes) => Uint8List.fromList(gzip.encode(bytes));

/// Large bodies are compressed on another isolate: the UI isolate has a frame to draw.
Future<Uint8List> compress(Uint8List bytes) async {
  if (bytes.length > 32 * 1024) {
    try {
      return await Isolate.run(() => _gzip(bytes));
    } catch (_) {
      // No isolate to be had: here, then.
    }
  }
  return _gzip(bytes);
}

/// Collects records and hands them to the [Outbox] in requests of a bounded size.
class Batcher<T> {
  Batcher({
    required this.signal,
    required this.delay,
    required this.maxQueue,
    required this.maxRequestBytes,
    required this.encode,
    required this.outbox,
    required this.drops,
    required this.guard,
    required this.clock,
    required this.counted,
    required this.keep,
  });
  final Signal signal;
  final Duration delay;
  final int maxQueue;
  final int maxRequestBytes;
  final String Function(List<T>) encode;
  final Outbox outbox;
  final Drops drops;
  final Guard guard;
  final Clock clock;

  /// False for the SDK's own drop report, which is never counted as a drop.
  final bool Function(T) counted;
  final bool Function(T) keep;

  static const maxBatch = 64;
  final _queue = <T>[];
  Timer? _timer;
  Future<void> _tail = Future.value();

  void add(T item) {
    if (_queue.length >= maxQueue) {
      if (counted(item)) drops.count(signal.name, 'queue_full');
      return;
    }
    _queue.add(item);
    if (_queue.length >= maxBatch) {
      unawaited(flush());
    } else {
      _timer ??= clock.timer(delay, () => unawaited(flush()));
    }
  }

  /// Done when everything added so far is stored.
  Future<void> flush() {
    _timer?.cancel();
    _timer = null;
    if (_queue.isEmpty) return _tail;
    final items = _queue.toList();
    _queue.clear();
    return _tail = _tail.then(
      (_) => guard.runAsync('export', () async {
        for (var i = 0; i < items.length; i += maxBatch) {
          await _export(items.sublist(i, i + maxBatch > items.length ? items.length : i + maxBatch));
        }
      }),
    );
  }

  Future<void> _export(List<T> items) async {
    final bytes = utf8.encode(encode(items));
    if (bytes.length > maxRequestBytes) {
      if (items.length == 1) {
        if (counted(items.single)) drops.count(signal.name, 'too_large');
        return;
      }
      final half = (items.length + 1) ~/ 2;
      await _export(items.sublist(0, half));
      return _export(items.sublist(half));
    }
    await outbox.put(signal, await compress(bytes), records: items.where(counted).length, keep: items.any(keep));
  }

  void stop() {
    _timer?.cancel();
    _timer = null;
    _queue.clear();
  }
}
