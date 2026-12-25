import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:ouo11y_flutter/ouo11y_flutter.dart';
import 'package:ouo11y_flutter/src/core/util.dart' show propagatesTo;

import 'support.dart';

void main() {
  late Rig rig;
  late HttpServer backend;
  late List<HttpHeaders> seen;
  late String url;
  setUp(() async {
    rig = await Rig.create();
    backend = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    seen = [];
    url = 'http://127.0.0.1:${backend.port}';
    backend.listen((r) async {
      seen.add(r.headers);
      if (r.uri.path == '/ws') {
        final s = await WebSocketTransformer.upgrade(r);
        s.listen(s.add);
        return;
      }
      if (r.uri.path == '/slow') await Future<void>.delayed(const Duration(milliseconds: 300));
      final body = await utf8.decodeStream(r);
      r.response.statusCode = int.tryParse(r.uri.path.split('/').last) ?? 200;
      r.response.write('echo:$body');
      await r.response.close();
    });
  });
  tearDown(() => backend.close(force: true));

  Future<String> send(HttpClient c, String method, String path, {String? body, Map<String, String> headers = const {}}) async {
    final r = await c.openUrl(method, Uri.parse('$url$path'));
    headers.forEach(r.headers.set);
    if (body != null) r.write(body);
    return utf8.decodeStream(await r.close());
  }

  Map<Object?, Object?> attrs(Map<String, Object?> span) => span['attributes']! as Map<Object?, Object?>;

  test('url.path comes from the cleaned URL', () async {
    await rig.start(config(rig.collector.url, sanitizeUrl: (u) => u.replaceAll(RegExp('/reset/[^/?]+'), '/reset/:token')));
    await send(HttpClient(), 'GET', '/reset/abc123secret');
    await Ouo.flush();
    expect(attrs(rig.collector.spans.single)['url.path'], '/reset/:token');
    expect(jsonEncode(rig.collector.requests.map((r) => r.body).toList()), isNot(contains('abc123secret')));
  });

  test('one client span and one step per request, trace headers only where listed', () async {
    await rig.start(config(rig.collector.url, tracing: OuoTracing(propagateTo: ['$url/api'], sessionBaggage: true)));
    final c = HttpClient();
    expect(await send(c, 'post', '/api/pay?card=4111', body: 'hi'), 'echo:hi');
    expect(await send(c, 'GET', '/other'), 'echo:');
    await Ouo.flush();
    final [api, other] = rig.collector.spans;
    expect((api['name'], api['kind']), ('HTTP POST', 3));
    expect(
      attrs(api),
      allOf(
        containsPair('url.full', '$url/api/pay?card=REDACTED'),
        containsPair('server.address', '127.0.0.1'),
        containsPair('server.port', backend.port),
        containsPair('url.path', '/api/pay'),
        containsPair('url.scheme', 'http'),
        containsPair('http.response.status_code', 200),
        containsPair('session.id', Ouo.sessionId),
      ),
    );
    expect(seen[0].value('traceparent'), '00-${api['traceId']}-${api['spanId']}-01');
    expect(seen[0].value('baggage'), 'session.id=${Ouo.sessionId}');
    expect(seen[1].value('traceparent'), isNull);
    final steps = rig.collector.named('http.request');
    expect(steps.map((s) => s['body']), ['POST $url/api/pay?card=REDACTED', 'GET $url/other']);
    expect(steps[1]['spanId'], other['spanId']);
  });

  test('propagateTo: the origin as a whole', () {
    bool to(String url, Pattern p) => propagatesTo(Uri.parse(url), [p]);
    for (final p in ['https://api.shop', 'https://api.shop/', 'https://API.shop:443']) {
      expect(to('https://api.shop/a?b', p), isTrue, reason: p);
      for (final other in ['https://api.shop.evil.example/', 'https://api.shop:x@evil.example/', 'https://api.shop:8443/', 'http://api.shop/']) {
        expect(to(other, p), isFalse, reason: '$other for $p');
      }
    }
    expect(to('https://api.shop/v2/x', 'https://api.shop/v2'), isTrue);
    expect(to('https://api.shop/v1/x', 'https://api.shop/v2'), isFalse);
    for (final p in ['', '/', 'api.shop', 'https://', '%%%']) {
      expect(to('https://api.shop/', p), isFalse, reason: p);
    }
    expect(to('https://api.shop/', RegExp('shop')), isTrue);
  });

  test('no trace headers before consent', () async {
    await rig.start(config(rig.collector.url, consentRequired: true, tracing: OuoTracing(propagateTo: [url], sessionBaggage: true)));
    await send(HttpClient(), 'GET', '/');
    expect(seen.single['traceparent'], isNull);
    expect(seen.single['baggage'], isNull);
    Ouo.setConsent(telemetry: true);
    await eventually(() async {
      await send(HttpClient(), 'GET', '/');
      return seen.last['traceparent'] != null;
    });
    expect(seen.last['traceparent'], isNotNull);
  });

  test("the app's own traceparent stays, also when it is set after the request was opened", () async {
    await rig.start(config(rig.collector.url, tracing: OuoTracing(propagateTo: [url])));
    const own = '00-11111111111111111111111111111111-2222222222222222-01';
    await send(HttpClient(), 'GET', '/', headers: {'traceparent': own});
    expect(seen.single['traceparent'], [own]);
  });

  test('5xx and no connection are failures, 4xx is not; the error is the original one', () async {
    await rig.start(config(rig.collector.url));
    final c = HttpClient();
    await send(c, 'GET', '/404');
    await send(c, 'GET', '/503');
    final dead = await ServerSocket.bind(InternetAddress.loopbackIPv4, 0);
    final port = dead.port;
    await dead.close();
    Object? error;
    try {
      await c.getUrl(Uri.parse('http://127.0.0.1:$port/x'));
    } catch (e) {
      error = e;
    }
    expect(error, isA<SocketException>());
    Ouo.recordException(error!);
    await Ouo.flush();
    final failed = rig.collector.named('http.request.failed');
    expect(failed.map((f) => (f['http.response.status_code'], f['error.type'])), [(503, null), (0, 'SocketException')]);
    expect(rig.collector.named('http.request').single['http.response.status_code'], 404);
    final last = rig.collector.spans.last;
    expect(((last['status']! as Map)['code'], attrs(last)['ouo.http.failed']), (2, true));
    expect(rig.collector.named('exception').single['traceId'], last['traceId']);
  });

  test('an aborted request is not a failure', () async {
    await rig.start(config(rig.collector.url));
    final r = await HttpClient().getUrl(Uri.parse('$url/slow'));
    final response = r.close();
    Timer(const Duration(milliseconds: 30), r.abort);
    await expectLater(response, throwsA(isA<HttpException>()));
    await Ouo.flush();
    expect(rig.collector.named('http.request.failed'), isEmpty);
    expect(attrs(rig.collector.spans.single)['error.type'], 'AbortError');
  });

  test('an answer nobody waits for fails where it failed before', () async {
    await rig.start(config(rig.collector.url));
    final errors = <Object>[];
    await runZonedGuarded(() async {
      final r = await HttpClient().getUrl(Uri.parse('$url/slow'));
      unawaited(r.close());
      r.abort();
      await eventually(() => errors.isNotEmpty);
    }, (e, _) => errors.add(e));
    expect(errors, hasLength(1));
  });

  test('WebSocket, streams, and every client method', () async {
    await rig.start(config(rig.collector.url));
    // Without a client of its own it uses one static client, here made by the test runner long before.
    final ws = await WebSocket.connect('ws://127.0.0.1:${backend.port}/ws', customClient: HttpClient());
    ws.add('ping');
    expect(await ws.first, 'ping');
    final c = HttpClient()
      ..userAgent = 'mine'
      ..connectionTimeout = const Duration(seconds: 3)
      ..autoUncompress = false;
    expect((c.userAgent, c.connectionTimeout, c.autoUncompress), ('mine', const Duration(seconds: 3), false));
    final r = await c.open('PUT', '127.0.0.1', backend.port, '/up?x=1');
    await r.addStream(Stream.fromIterable([utf8.encode('a'), utf8.encode('b')]));
    await r.flush();
    final response = await r.close();
    expect(await utf8.decodeStream(response), 'echo:ab');
    for (final open in [c.get, c.post, c.put, c.delete, c.patch]) {
      await (await (await open('127.0.0.1', backend.port, '/m')).close()).drain<void>();
    }
    c.close();
    await Ouo.flush();
    expect(rig.collector.spans.map((s) => s['name']), ['HTTP GET', 'HTTP PUT', 'HTTP GET', 'HTTP POST', 'HTTP PUT', 'HTTP DELETE', 'HTTP PATCH']);
    expect(attrs(rig.collector.spans.first)['http.response.status_code'], 101);
  });

  test("the app's HttpOverrides keep making the clients, and come back", () async {
    final mine = _Overrides();
    HttpOverrides.global = mine;
    await rig.start(config(rig.collector.url));
    expect(await send(HttpClient(), 'GET', '/'), 'echo:');
    expect(mine.made, greaterThan(0));
    await Ouo.flush();
    expect(rig.collector.spans, hasLength(1), reason: 'the uploads of the SDK are not traced');
    await rig.stop();
    expect(HttpOverrides.current, same(mine));
  });

  test('a client made before shutdown goes on working', () async {
    await rig.start(config(rig.collector.url));
    final c = HttpClient();
    await rig.stop();
    expect(await send(c, 'GET', '/'), 'echo:');
  });

  test('ignored URLs, tracing off, and clients the SDK does not see', () async {
    await rig.start(
      config(
        rig.collector.url,
        tracing: OuoTracing(ignoreUrls: [RegExp('/health')], propagateTo: ['https://api.shop']),
      ),
    );
    await send(HttpClient(), 'GET', '/health');
    final r = Ouo.startRequest('get', Uri.parse('https://api.shop/x?a=1'));
    expect(r.headers['traceparent'], startsWith('00-'));
    r
      ..finished(500)
      ..finished(200)
      ..failed('x');
    Ouo.startRequest('GET', Uri.parse('https://api.shop/y')).failed(TimeoutException('t'));
    await Ouo.flush();
    expect(rig.collector.spans, hasLength(2));
    expect(rig.collector.named('http.request.failed').map((f) => f['error.type']), [null, 'TimeoutException']);
    await rig.stop();
    await rig.start(config(rig.collector.url, tracing: const OuoTracing(enabled: false)));
    expect(HttpOverrides.current, isNull);
  });
}

class _Overrides extends HttpOverrides {
  int made = 0;
  @override
  HttpClient createHttpClient(SecurityContext? context) {
    made++;
    return super.createHttpClient(context);
  }
}
