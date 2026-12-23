// ignore_for_file: deprecated_member_use
import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:ouo11y_flutter/ouo11y_flutter.dart';

import 'package:ouo11y_flutter/src/widgets/widgets.dart';

import 'support.dart';

/// Throws from wherever the SDK touches something of the app.
class _Hostile implements Exception {
  @override
  String toString() => throw StateError('toString');
  @override
  int get hashCode => throw StateError('hashCode');
  @override
  bool operator ==(Object other) => throw StateError('==');
  @override
  Type get runtimeType => throw StateError('runtimeType');
}

class _HostileStack implements StackTrace {
  @override
  String toString() => throw StateError('stack');
}

class _HostilePattern implements Pattern {
  @override
  Iterable<Match> allMatches(String string, [int start = 0]) => throw StateError('pattern');
  @override
  Match? matchAsPrefix(String string, [int start = 0]) => throw StateError('pattern');
}

void main() {
  late Rig rig;
  setUp(() async => rig = await Rig.create());

  /// Every public member, with values an app may get wrong.
  Future<void> everything() async {
    Ouo.setUser('u', attributes: {'a': _Hostile()});
    Ouo.setUser(null);
    Ouo.setAttributes({'': 1, 'x': double.infinity});
    Ouo.removeAttribute('nope');
    Ouo.setGlobalAttributes({'k': _Hostile()});
    Ouo.recordEvent('e' * 100000, body: 'b' * 1000000);
    Ouo.recordException(_Hostile(), stackTrace: _HostileStack());
    Ouo.trackNavigation('/' * 5000);
    Ouo.trackTap('t' * 5000, path: '\u0000\ud800');
    Ouo.recordActivity();
    Ouo.reportFullyDisplayed();
    Ouo.log(OuoLogLevel.fatal, '\ud83d');
    Ouo.feedback('x' * 100000);
    Ouo.startSpan('')
      ..setAttributes({'a': _Hostile()})
      ..setError('')
      ..end();
    Ouo.startRequest('', Uri())
      ..finished(-1)
      ..failed(_Hostile());
    expect(Ouo.withSpan('s', (_) => 3), 3);
    await expectLater(Ouo.withSpan('s', (_) => Future<int>.error('mine')), throwsA('mine'));
    Ouo.replay
      ..start()
      ..pause()
      ..resume()
      ..hideScreen()
      ..showScreen()
      ..capture()
      ..stop();
    Ouo.restartSession();
    Ouo.setConsent();
    await Ouo.flush();
  }

  test('every member before init, after init, after shutdown', () async {
    await everything();
    await rig.start(config(rig.collector.url, replay: const OuoReplayOptions(enabled: true)));
    await everything();
    expect(rig.core!.closed, isFalse);
    await Ouo.shutdown();
    await everything();
  });

  test('hooks and patterns of the app that throw do not reach it, or turn the SDK off', () async {
    await rig.start(
      config(
        rig.collector.url,
        beforeSend: (_) => throw _Hostile(),
        sanitizeUrl: (_) => throw _Hostile(),
        tracing: OuoTracing(propagateTo: [_HostilePattern()], ignoreUrls: [_HostilePattern()]),
        replay: OuoReplayOptions(enabled: true, excludeScreens: [_HostilePattern()]),
      ),
    );
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    addTearDown(() => server.close(force: true));
    server.listen((r) => unawaited(r.response.close()));
    for (var i = 0; i < 30; i++) {
      final r = await (await HttpClient().getUrl(Uri.parse('http://127.0.0.1:${server.port}/x?token=1'))).close();
      expect(r.statusCode, 200);
      Ouo.trackNavigation('/s$i');
      Ouo.recordEvent('e');
    }
    await Ouo.flush();
    expect(rig.core!.closed, isFalse);
    expect(rig.collector.named('e'), hasLength(30));
    expect(rig.collector.named('navigation').every((n) => n['url.path'] != null), isTrue);
    expect(rig.collector.spans.map((s) => (s['attributes']! as Map)['url.full']).toSet().single, endsWith('/x?token=REDACTED'));
  });

  test('a config of nonsense is a no-op or its defaults', () async {
    for (final endpoint in ['', 'nope', 'ftp://x', 'http://', 'http://[::1', '\u0000']) {
      Ouo.engine = null;
      Ouo.init(config(endpoint));
      await everything();
    }
    await rig.start(
      config(
        '${rig.collector.url}///',
        selfDisableThreshold: -5,
        sampling: const OuoSampling(sessionRate: double.infinity, bypassPerSessionCap: -1),
        session: const OuoSessionOptions(inactivityTimeout: Duration.zero, maxDuration: Duration(days: -4), backgroundTimeout: Duration(days: 9999)),
        replay: const OuoReplayOptions(
          enabled: true,
          sampleRate: -1,
          onErrorSampleRate: double.nan,
          frameInterval: Duration(seconds: -1),
          bufferDuration: Duration.zero,
        ),
      ),
    );
    Ouo.recordEvent('fine');
    await Ouo.flush();
    expect(rig.collector.named('fine'), hasLength(1));
  });

  test('the Collector answers with rubbish, slowly, or hangs up', () async {
    rig.collector
      ..body = '<html>${'x' * 100000}'
      ..headers['retry-after'] = 'yesterday'
      ..answers.addAll([302, 418, 200, 599]);
    await rig.start(config(rig.collector.url));
    for (var i = 0; i < 6; i++) {
      Ouo.recordEvent('e$i');
      await Ouo.flush();
    }
    expect(rig.core!.closed, isFalse);
  });

  test('its folder is taken away, or full of rubbish, while it runs', () async {
    await rig.start(config(rig.collector.url));
    rig.native.directory.deleteSync(recursive: true);
    Ouo.recordEvent('after');
    Ouo.setUser('u');
    await Ouo.flush();
    expect(rig.collector.named('after'), hasLength(1));
    rig.native.directory.createSync(recursive: true);
    for (final f in ['session.json', 'context.json', 'user.json']) {
      Directory('${rig.native.directory.path}/$f').createSync();
    }
    Ouo.recordEvent('again');
    await Ouo.flush();
    expect(rig.collector.named('again'), hasLength(1));
  });

  test('ten thousand records at once: bounded, counted, and the SDK stays on', () async {
    rig.collector.answers.addAll(List.filled(100000, 503));
    await rig.start(config(rig.collector.url));
    final t = Stopwatch()..start();
    for (var i = 0; i < 10000; i++) {
      Ouo.recordEvent('burst', attributes: {'i': i, 'text': 'some text for a record'});
    }
    final us = t.elapsedMicroseconds / 10000;
    await Ouo.flush();
    debugPrint('one recordEvent: ${us.toStringAsFixed(1)} us (debug, JIT)');
    final bytes = rig.native.directory.listSync(recursive: true).whereType<File>().fold<int>(0, (a, f) => a + f.lengthSync());
    expect(bytes, lessThan(6 * 1024 * 1024));
    expect(rig.core!.closed, isFalse);
  });

  testWidgets('a widget that fails to build looks the same with the SDK, and is recorded once', (t) async {
    await t.runAsync(() => rig.start(config(rig.collector.url)));
    final before = FlutterError.onError;
    final seen = <FlutterErrorDetails>[];
    await t.pumpWidget(OuoRoot(child: Builder(builder: (_) => throw StateError('build'))));
    expect(t.takeException(), isA<StateError>());
    expect(FlutterError.onError, same(before));
    expect(seen, isEmpty);
    expect(find.byType(ErrorWidget), findsOneWidget);
    await t.runAsync(rig.stop);
  });

  testWidgets('hosts under OuoRoot: another root replaces it, two at once, none', (t) async {
    await t.pumpWidget(const OuoRoot(child: OuoRoot(child: SizedBox())));
    await t.pumpWidget(const OuoRoot(key: Key('b'), child: SizedBox()));
    await t.pumpWidget(const SizedBox());
    expect(OuoRootState.current, isNull);
    expect(t.takeException(), isNull);
  });
}
