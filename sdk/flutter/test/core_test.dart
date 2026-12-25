// ignore_for_file: deprecated_member_use
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:ouo11y_flutter/ouo11y_flutter.dart';

import 'support.dart';

void main() {
  late Rig rig;
  setUp(() async => rig = await Rig.create());

  test('what every record carries', () async {
    await rig.start(
      config(
        rig.collector.url,
        bundle: const OuoBundle('patch-7', channel: 'beta'),
        resource: {'team': 'app', 'service.name': 'not this'},
      ),
    );
    Ouo.setUser('u1', attributes: {'plan': 'pro', 'tier': 1});
    Ouo.setAttributes({'tier': 2, 'store': 'cairo'});
    Ouo.setGlobalAttributes({'build.flavor': 'qa', 'session.id': 'mine'});
    Ouo.recordEvent('checkout', attributes: {'total': 9.5, 'n': 2.0, 'ok': true}, body: 'Checked out');
    await Ouo.flush();
    final r = rig.collector.requests.first;
    expect(r.headers['authorization'], 'Basic ${base64Encode(utf8.encode('p1:secret-token'))}');
    expect(r.headers['content-encoding'], 'gzip');
    expect(r.headers['content-type'], 'application/json');
    final e = rig.collector.named('checkout').single;
    expect(e['session.id'], Ouo.sessionId);
    expect(e, containsPair('user.id', 'u1'));
    expect(e, containsPair('ouo.attr.plan', 'pro'));
    expect(e, containsPair('ouo.attr.tier', 2));
    expect(e, containsPair('ouo.attr.store', 'cairo'));
    expect(e, containsPair('build.flavor', 'qa'));
    expect(e, containsPair('service.version', '1.2.3+4'));
    expect(e, containsPair('ouo.platform', 'mobile'));
    expect(e, containsPair('ouo.event.custom', true));
    expect((e['total'], e['n'], e['ok'], e['body'], e['severityText']), (9.5, 2, true, 'Checked out', 'INFO'));
    expect(
      rig.collector.resource,
      allOf(
        containsPair('service.name', 'shop'),
        containsPair('ouo.sdk.name', 'ouo11y_flutter'),
        containsPair('os.name', 'iOS'),
        containsPair('ouo.app.bundle.id', 'patch-7'),
        containsPair('team', 'app'),
        containsPair('deployment.environment.name', 'test'),
      ),
    );
    final drop = rig.collector.named('ouo.sdk.dropped').firstWhere((d) => d['ouo.sdk.drop.reason'] == 'reserved_name');
    expect(drop['ouo.sdk.drop.signal'], 'attribute');
  });

  test('what happens before the session exists is kept, with its time', () async {
    final core = await rig.start(config(rig.collector.url), wait: false);
    final before = DateTime.now().millisecondsSinceEpoch;
    Ouo.setUser('early');
    Ouo.recordEvent('first');
    final span = Ouo.startSpan('boot')..end();
    await Future<void>.delayed(const Duration(milliseconds: 300));
    await core.ready;
    await Ouo.flush();
    final e = rig.collector.named('first').single;
    expect(e['user.id'], 'early');
    expect(e['ms'], closeTo(before, 250));
    expect(rig.collector.named('session.start').single['ms'], lessThanOrEqualTo(e['ms']! as int));
    expect((rig.collector.spans.single['attributes']! as Map)['session.id'], Ouo.sessionId);
    expect(rig.collector.spans.single['traceId'], span.traceId);
  });

  group('errors', () {
    test('uncaught, once, with context; the handlers of the app run as before', () async {
      final flutter = <FlutterErrorDetails>[];
      final platform = <Object>[];
      final beforeF = FlutterError.onError;
      final beforeP = PlatformDispatcher.instance.onError;
      FlutterError.onError = flutter.add;
      PlatformDispatcher.instance.onError = (e, _) {
        platform.add(e);
        return true;
      };
      addTearDown(() {
        FlutterError.onError = beforeF;
        PlatformDispatcher.instance.onError = beforeP;
      });
      final appF = FlutterError.onError, appP = PlatformDispatcher.instance.onError;
      await rig.start(config(rig.collector.url));
      Ouo.trackNavigation('Cart');
      final error = StateError('broken');
      FlutterError.onError!(FlutterErrorDetails(exception: error, stack: StackTrace.current, library: 'widgets', context: ErrorDescription('building X')));
      expect(PlatformDispatcher.instance.onError!(error, StackTrace.current), isTrue);
      FlutterError.onError!(FlutterErrorDetails(exception: StateError('quiet'), silent: true));
      expect(flutter, hasLength(2));
      expect(platform, [error]);
      await Ouo.flush();
      final e = rig.collector.named('exception').single;
      expect(
        (e['exception.type'], e['exception.message'], e['ouo.exception.handled'], e['ouo.exception.fatal'], e['ouo.exception.kind'], e['severityText']),
        ('StateError', 'Bad state: broken', false, false, 'uncaught', 'ERROR'),
      );
      expect(e['app.screen.name'], 'Cart');
      expect(jsonDecode(e['ouo.last_events']! as String), contains(containsPair('body', '/Cart')));
      expect((e['ouo.memory.app_bytes'], e['network.connection.type'], e['ouo.device.locale']), (1000, 'wifi', 'en-US'));
      await rig.stop();
      expect(FlutterError.onError, same(appF));
      expect(PlatformDispatcher.instance.onError, same(appP));
    });

    test('a const exception is a new error each time', () async {
      final clock = FakeClock();
      await rig.start(config(rig.collector.url), clock: clock);
      for (var i = 0; i < 3; i++) {
        Ouo.engine!.unhandledError(const _NoNet(), StackTrace.empty);
        Ouo.engine!.unhandledError(const _NoNet(), StackTrace.empty); // a second hook
        clock.advance(const Duration(minutes: 5));
      }
      await Ouo.flush();
      expect(rig.collector.named('exception'), hasLength(3));
    });

    test('a handler set after ours stays, and ours only passes on once it is off', () async {
      final before = FlutterError.onError;
      addTearDown(() => FlutterError.onError = before);
      var calls = 0;
      FlutterError.onError = (_) => calls++;
      await rig.start(config(rig.collector.url));
      final ours = FlutterError.onError!;
      void later(FlutterErrorDetails d) => ours(d);
      FlutterError.onError = later;
      await rig.stop();
      expect(FlutterError.onError, same(later));
      later(FlutterErrorDetails(exception: 'x'));
      expect(calls, 1);
    });

    test('an error on every frame is a few records', () async {
      await rig.start(config(rig.collector.url));
      final stack = StackTrace.current;
      for (var i = 0; i < 200; i++) {
        Ouo.engine!.unhandledError(StateError('again'), stack);
      }
      await Ouo.flush();
      expect(rig.collector.named('exception'), hasLength(5));
      expect(rig.collector.named('ouo.sdk.dropped').where((d) => d['ouo.sdk.drop.reason'] == 'repeated').single['ouo.sdk.drop.count'], 195);
    });

    test('zones and isolates', () async {
      await rig.start(config(rig.collector.url));
      final seen = <Object>[];
      Ouo.runZonedGuarded(() => Timer.run(() => throw StateError('zone')), (e, _) => seen.add(e));
      Ouo.isolateErrorPort!.send(['isolate broke', '#0 x']);
      await eventually(() async {
        await Ouo.flush();
        return seen.isNotEmpty && rig.collector.named('exception').length >= 2;
      });
      expect(seen, hasLength(1));
      expect(rig.collector.named('exception').map((e) => e['exception.message']), containsAll(['Bad state: zone', 'isolate broke']));
    });

    test('handled, with attributes and a fingerprint', () async {
      await rig.start(config(rig.collector.url));
      Ouo.recordException(const FormatException('bad'), attributes: {'step': 'pay', 'ouo.exception.fingerprint': 'f1', 'ouo.exception.handled': false});
      await Ouo.flush();
      final e = rig.collector.named('exception').single;
      expect(
        (e['ouo.exception.handled'], e['step'], e['ouo.exception.fingerprint'], e['ouo.exception.kind'], e['ouo.exception.source']),
        (true, 'pay', 'f1', 'captured', 'manual'),
      );
    });
  });

  group('the previous run', () {
    String report(String mechanism, String id, int at) => jsonEncode({
      'version': 1,
      'mechanism': mechanism,
      'timestamp_ms': at,
      'session_id': id,
      'frames': <Object>[],
      'images': <Object>[],
      'exception': {'name': 'NSRangeException', 'reason': 'boom'},
    });
    test('what it left after a withdrawn consent is dropped', () async {
      rig.native.pendingReport = report('nsexception', 'consent-withdrawn', DateTime.now().millisecondsSinceEpoch);
      await rig.start(config(rig.collector.url));
      await Ouo.flush();
      expect(rig.collector.named('session.start'), hasLength(1));
      expect(rig.collector.named('exception'), isEmpty);
    });
    test('its crash comes with its session, screen, steps and user', () async {
      await rig.start(config(rig.collector.url));
      Ouo.setUser('u1', attributes: {'plan': 'pro'});
      Ouo.trackNavigation('Home');
      final id = Ouo.sessionId!;
      await Ouo.flush();
      await Future<void>.delayed(const Duration(milliseconds: 100));
      rig.kill();
      final at = DateTime.now().millisecondsSinceEpoch;
      rig.native.pendingReport = report('nsexception', id, at);
      rig.collector.requests.clear();
      await rig.start(config(rig.collector.url, user: const OuoUser('u2')));
      await Ouo.flush();
      final e = rig.collector.named('exception').single;
      expect(
        (e['session.id'], e['ouo.exception.fatal'], e['ouo.exception.kind'], e['app.screen.name'], e['user.id'], e['ouo.attr.plan'], e['ms']),
        (id, true, 'native', 'Home', 'u1', 'pro', at),
      );
      expect(e['ouo.last_events'], contains('/Home'));
      final end = rig.collector.named('session.end').single;
      expect((end['session.id'], end['ouo.session.end_reason'], end['user.id'], end['ms']), (id, 'crash', 'u1', at));
      expect(rig.collector.named('session.start').single['session.previous_id'], id);
    });
    test('offline steps are delivered at the next launch', () async {
      rig.collector.answers.addAll([503, 503, 503, 503]);
      await rig.start(config(rig.collector.url));
      Ouo.recordEvent('offline');
      await Ouo.flush();
      expect(rig.collector.answers, hasLength(lessThan(4)));
      rig.kill();
      rig.collector.answers.clear();
      rig.collector.requests.clear();
      await rig.start(config(rig.collector.url));
      await Ouo.flush();
      expect(rig.collector.named('offline'), hasLength(1));
    });
  });

  test('a hang is reported on the running session, not fatal', () async {
    await rig.start(config(rig.collector.url));
    await rig.native.send('onHang', {
      'report': jsonEncode({
        'version': 1,
        'mechanism': 'hang',
        'timestamp_ms': DateTime.now().millisecondsSinceEpoch,
        'session_id': 'old',
        'hang': {'duration_ms': 3000, 'fully_blocking': true},
      }),
    });
    await rig.native.send('onHang', {'report': 'garbage'});
    await rig.native.send('onHang', 7);
    await Ouo.flush();
    final e = rig.collector.named('exception').single;
    expect((e['ouo.exception.kind'], e['ouo.exception.fatal'], e['ouo.hang.duration_ms'], e['session.id']), ('hang', false, 3000, Ouo.sessionId));
  });

  group('spans', () {
    test('withSpan gives back a future of the kind the app made', () async {
      await rig.start(config(rig.collector.url));
      final Future<int> plain = Ouo.withSpan('plain', (_) async => 1);
      expect(await plain, 1);
      final own = Ouo.withSpan<_Call<int>>('grpc', (_) => _Call(Future.value(2)));
      expect(await own, 2);
      await Ouo.flush();
      expect(rig.collector.spans.map((s) => s['name']), ['plain', 'grpc']);
    });
    test('withSpan: children, logs, errors, sync and async', () async {
      await rig.start(config(rig.collector.url));
      expect(Ouo.withSpan('sync', (_) => 7), 7);
      final Future<String> out = Ouo.withSpan('checkout', (span) async {
        await Future<void>.delayed(const Duration(milliseconds: 5));
        Ouo.log(OuoLogLevel.warn, 'inside', attributes: {'n': 1});
        Ouo.startSpan('child').end();
        return 'done';
      }, attributes: {'cart': 3});
      expect(await out, 'done');
      final error = StateError('pay');
      expect(() => Ouo.withSpan<void>('bad', (_) => throw error), throwsA(same(error)));
      await expectLater(Ouo.withSpan('worse', (_) async => throw error), throwsA(same(error)));
      await Ouo.flush();
      final spans = {for (final s in rig.collector.spans) s['name']: s};
      expect(spans['child']!['parentSpanId'], spans['checkout']!['spanId']);
      expect(spans['child']!['traceId'], spans['checkout']!['traceId']);
      expect((spans['checkout']!['attributes']! as Map)['cart'], 3);
      expect((spans['bad']!['status']! as Map)['code'], 2);
      final log = rig.collector.named('log').single;
      expect((log['spanId'], log['severityText'], log['message'], log['n']), (spans['checkout']!['spanId'], 'WARN', 'inside', 1));
      final e = rig.collector.named('exception').single;
      expect((e['spanId'], e['ouo.exception.trace_link'], e['ouo.exception.handled']), (spans['bad']!['spanId'], 'span', true));
      final us = int.parse(spans['checkout']!['endTimeUnixNano']! as String) - int.parse(spans['checkout']!['startTimeUnixNano']! as String);
      expect(us ~/ 1000, greaterThanOrEqualTo(5000));
    });
    test('an ended span does not change', () async {
      await rig.start(config(rig.collector.url));
      final s = Ouo.startSpan('s')
        ..setAttribute('a', 1)
        ..setAttribute('session.id', 'mine')
        ..end();
      s
        ..setAttribute('b', 1)
        ..setError('no')
        ..end();
      await Ouo.flush();
      expect(rig.collector.spans, hasLength(1));
      final a = rig.collector.spans.single['attributes']! as Map;
      expect((a['a'], a.containsKey('b'), a['session.id']), (1, false, Ouo.sessionId));
    });
  });

  group('sampling', () {
    test('outside the sample only unhandled errors go, marked and capped', () async {
      await rig.start(config(rig.collector.url, sampling: const OuoSampling(sessionRate: 0, bypassPerSessionCap: 2)));
      Ouo.recordEvent('no');
      final span = Ouo.startSpan('no')..end();
      Ouo.recordException(StateError('handled'));
      for (var i = 0; i < 4; i++) {
        Ouo.engine!.unhandledError(StateError('$i'), null);
      }
      await Ouo.flush();
      expect(span.traceparent, endsWith('-00'));
      expect(rig.collector.spans, isEmpty);
      expect(rig.collector.logs, hasLength(2));
      expect(rig.collector.logs.every((l) => l['ouo.sampling.bypass'] == true && l['event.name'] == 'exception'), isTrue);
    });
  });

  group('beforeSend', () {
    test('changes, drops, throws, and cannot re-enter', () async {
      await rig.start(
        config(
          rig.collector.url,
          beforeSend: (r) {
            if (r.name == 'drop') return null;
            if (r.name == 'throw') throw StateError('hook');
            if (r.name == 'loop') Ouo.recordEvent('loop');
            if (r.name == 'secret') {
              r.attributes['card'] = 'xxxx';
              r.attributes.remove('email');
              r.body = 'clean';
            }
            if (r.type == OuoRecordType.span) r.name = 'renamed';
            return r;
          },
        ),
      );
      Ouo.recordEvent('drop');
      Ouo.recordEvent('throw');
      Ouo.recordEvent('loop');
      Ouo.recordEvent('secret', attributes: {'card': '4111', 'email': 'a@b.c'}, body: 'a@b.c');
      Ouo.startSpan('s').end();
      await Ouo.flush();
      expect(rig.collector.named('drop'), isEmpty);
      expect(rig.collector.named('throw'), hasLength(1));
      expect(rig.collector.named('loop'), hasLength(2));
      final s = rig.collector.named('secret').single;
      expect((s['card'], s.containsKey('email'), s['body']), ('xxxx', false, 'clean'));
      expect(rig.collector.spans.single['name'], 'renamed');
      expect(rig.collector.named('ouo.sdk.dropped').single['ouo.sdk.drop.reason'], 'before_send');
      final raw = jsonEncode([for (final r in rig.collector.requests) r.body]);
      expect(raw, isNot(contains('4111')));
      expect(raw, isNot(contains('secret-token')));
    });
    test('a hook that drops everything', () async {
      await rig.start(config(rig.collector.url, beforeSend: (_) => null));
      Ouo.recordEvent('a');
      await Ouo.flush();
      expect(rig.collector.logs.map((l) => l['event.name']).toSet(), {'ouo.sdk.dropped'});
    });
  });

  group('consent', () {
    Set<String> stored() => {for (final f in rig.native.directory.listSync(recursive: true).whereType<File>()) f.uri.pathSegments.last};
    test('a withdrawn yes stops the native crash capture, once', () async {
      await rig.start(config(rig.collector.url));
      Ouo.setConsent(telemetry: false);
      await eventually(() => rig.native.of('stopCrash').isNotEmpty);
      expect(rig.native.of('stopCrash'), hasLength(1));
      Ouo.setConsent(telemetry: true);
      await eventually(() => rig.native.calls.last.method == 'installCrash');
      expect(rig.native.calls.lastWhere((c) => c.method.endsWith('Crash')).method, 'installCrash');
    });
    test('pending: nothing stored, sent or installed; a yes sends all of it', () async {
      await rig.start(config(rig.collector.url, consentRequired: true));
      Ouo.recordEvent('early');
      await Ouo.flush();
      expect(rig.collector.requests, isEmpty);
      expect(stored(), isEmpty);
      expect(rig.native.of('installCrash'), isEmpty);
      Ouo.setConsent(telemetry: true);
      await eventually(() => rig.native.of('installCrash').isNotEmpty);
      await Ouo.flush();
      expect(rig.collector.named('early'), hasLength(1));
      expect(rig.collector.named('session.start'), hasLength(1));
      expect(rig.native.of('installCrash'), hasLength(1));
    });
    test('a no first: what an earlier run recorded goes too, with replay off as well', () async {
      await rig.start(config(rig.collector.url, consentRequired: true));
      Ouo.setConsent(telemetry: true, replay: false);
      await eventually(() => rig.native.of('replayDiscard').isNotEmpty);
      expect(rig.native.of('replayDiscard'), hasLength(1));
      Ouo.setConsent(telemetry: false);
      await eventually(() => rig.native.of('replayDiscard').length > 1);
      expect(rig.native.of('replayDiscard'), hasLength(2));
    });
    test('withdrawn: deleted, silent, and a new session after a new yes', () async {
      await rig.start(config(rig.collector.url));
      Ouo.setUser('u1');
      final id = Ouo.sessionId;
      await Ouo.flush();
      rig.collector.requests.clear();
      Ouo.recordEvent('queued');
      Ouo.setConsent(telemetry: false);
      Ouo.recordEvent('after');
      Ouo.engine!.unhandledError(StateError('x'), null);
      await eventually(() => stored().isEmpty);
      await Ouo.flush();
      expect(rig.collector.requests, isEmpty);
      expect(stored(), isEmpty);
      expect(Ouo.sessionId, isNull);
      Ouo.setConsent(telemetry: true);
      await eventually(() async {
        await Ouo.flush();
        return rig.collector.named('session.start').isNotEmpty;
      });
      final start = rig.collector.named('session.start').single;
      expect(start['session.id'], isNot(id));
      expect(start.containsKey('session.previous_id'), isFalse);
      expect(rig.collector.named('queued'), isEmpty);
    });
    test('no right after yes wins', () async {
      await rig.start(config(rig.collector.url, consentRequired: true));
      Ouo.recordEvent('x');
      Ouo.setConsent(telemetry: true);
      Ouo.setConsent(telemetry: false);
      await Future<void>.delayed(const Duration(milliseconds: 150));
      await Ouo.flush();
      expect(rig.collector.requests, isEmpty);
      expect(stored(), isEmpty);
    });
  });

  group('lifecycle', () {
    test('background sends; the timeline shows it; the session goes on', () async {
      await rig.start(config(rig.collector.url));
      final id = Ouo.sessionId;
      final b = WidgetsBinding.instance;
      for (final s in [AppLifecycleState.resumed, AppLifecycleState.inactive, AppLifecycleState.hidden, AppLifecycleState.paused]) {
        b.handleAppLifecycleStateChanged(s);
      }
      await eventually(() => rig.collector.named('app.lifecycle').length > 1);
      expect(rig.collector.named('app.lifecycle').map((l) => l['ouo.app.state']), ['inactive', 'background']);
      for (final s in [AppLifecycleState.hidden, AppLifecycleState.inactive, AppLifecycleState.resumed]) {
        b.handleAppLifecycleStateChanged(s);
      }
      expect(Ouo.sessionId, id);
    });
    test('shutdown: says goodbye once, then everything is a no-op, and init works again', () async {
      await rig.start(config(rig.collector.url));
      await Ouo.shutdown();
      Ouo.recordEvent('late');
      await Ouo.flush();
      expect(Ouo.sessionId, isNull);
      expect(Ouo.withSpan('x', (s) => s.traceId), '');
      expect(rig.collector.named('session.end').single['ouo.session.end_reason'], 'shutdown');
      expect(rig.collector.named('late'), isEmpty);
      rig.native.firstAttach = false;
      await rig.start(config(rig.collector.url));
      Ouo.recordEvent('again');
      await Ouo.flush();
      expect(rig.collector.named('again'), hasLength(1));
      expect(rig.collector.named('session.start').last['session.previous_id'], isNotNull);
    });
    test('init right after shutdown: each record once, each session ended once', () async {
      await rig.start(config(rig.collector.url));
      for (var i = 0; i < 20; i++) {
        Ouo.recordEvent('e$i');
      }
      final closing = Ouo.shutdown();
      await rig.start(config(rig.collector.url));
      await closing;
      Ouo.recordEvent('next');
      await Ouo.flush();
      expect([for (var i = 0; i < 20; i++) rig.collector.named('e$i').length], everyElement(1));
      expect(rig.collector.named('session.end'), hasLength(1));
      expect(rig.collector.named('session.start'), hasLength(2));
      expect(rig.collector.named('next'), hasLength(1));
      final order = [for (final c in rig.native.calls) c.method];
      expect(order.indexOf('detach'), lessThan(order.lastIndexOf('attach')));
    });
    test('shutdown does not wait for a Collector that does not answer', () async {
      final hole = await ServerSocket.bind(InternetAddress.loopbackIPv4, 0);
      addTearDown(hole.close);
      await rig.start(config('http://127.0.0.1:${hole.port}'));
      Ouo.recordEvent('x');
      final t = Stopwatch()..start();
      await Ouo.shutdown();
      expect(t.elapsedMilliseconds, inInclusiveRange(1500, 3500));
    });
  });

  group('another engine owns the SDK', () {
    test('inert until it is free, then with the user that was set meanwhile', () async {
      rig.native.granted = false;
      await rig.start(config(rig.collector.url));
      Ouo.recordEvent('lost');
      Ouo.setUser('u9');
      await Ouo.flush();
      expect(rig.collector.requests, isEmpty);
      rig.native.granted = true;
      await rig.native.send('onOwnershipAvailable');
      await eventually(() => Ouo.sessionId != null);
      Ouo.recordEvent('mine');
      await Ouo.flush();
      expect(rig.collector.named('lost'), isEmpty);
      expect(rig.collector.named('mine').single['user.id'], 'u9');
    });
  });

  group('faults', () {
    test('no plugin at all: nothing works, nothing breaks', () async {
      rig.native.remove();
      await rig.start(config(rig.collector.url));
      Ouo.recordEvent('x');
      Ouo.recordException('x');
      await Ouo.flush();
      expect(Ouo.sessionId, isNull);
    });
    test('every native call but attach fails', () async {
      rig.native.fail.addAll(['installCrash', 'setSession', 'errorContext', 'replayStart', 'replayFrame', 'replayDiagnostics', 'replayFlush', 'detach']);
      await rig.start(config(rig.collector.url, replay: const OuoReplayOptions(enabled: true)));
      Ouo.recordException(StateError('x'));
      await Ouo.flush();
      expect(rig.collector.named('exception'), hasLength(1));
    });
    test('internal errors turn it off; the app goes on; init works again', () async {
      final core = await rig.start(config(rig.collector.url, selfDisableThreshold: 3));
      final overrides = HttpOverrides.current;
      expect(overrides, isNotNull);
      for (var i = 0; i < 3; i++) {
        core.debugFault();
      }
      expect(core.closed, isTrue);
      expect(HttpOverrides.current, isNull);
      Ouo.recordEvent('x');
      expect(Ouo.withSpan('x', (_) => 5), 5);
      await Ouo.flush();
      expect(rig.collector.named('x'), isEmpty);
    });
    test("the app's own objects throw", () async {
      await rig.start(config(rig.collector.url));
      Ouo.recordException(_Bad());
      Ouo.recordEvent('e', attributes: {'x': _Bad()});
      Ouo.setUser('');
      Ouo.recordEvent('');
      Ouo.trackNavigation('');
      Ouo.trackNavigation('%E0%A4%A?token=1');
      Ouo.feedback('  ');
      await Ouo.flush();
      expect(rig.collector.named('exception'), hasLength(1));
      expect(rig.collector.named('navigation').single['url.path'], '/%E0%A4%A?token=REDACTED');
    });
  });

  test('feedback carries the message, the contact and the last steps', () async {
    await rig.start(config(rig.collector.url));
    Ouo.trackTap('buy');
    final id = Ouo.feedback(' It is slow ', contact: 'me@x.y', screenshot: true);
    await Ouo.flush();
    final f = rig.collector.named('feedback').single;
    expect(
      (f['ouo.feedback.id'], f['ouo.feedback.message'], f['ouo.feedback.contact'], f.containsKey('ouo.feedback.screenshot')),
      (id, 'It is slow', 'me@x.y', false),
    );
    expect(f['ouo.last_events'], contains('Tap buy'));
  });

  test("URLs in the app's own spans, events and error texts are cleaned", () async {
    await rig.start(config(rig.collector.url));
    const url = 'https://shop.test/pay?card=4111';
    Ouo.startSpan('x', attributes: {'url.full': url})
      ..setError('GET $url failed')
      ..end();
    Ouo.recordEvent('e', attributes: {'url.full': url});
    await Ouo.flush();
    expect(jsonEncode([rig.collector.spans, rig.collector.logs]), allOf(contains('card=REDACTED'), isNot(contains('4111'))));
  });

  test('feedback right after an error knows that error', () async {
    await rig.start(config(rig.collector.url));
    Ouo.recordException(StateError('no cart'));
    Ouo.log(OuoLogLevel.info, 'line');
    Ouo.feedback('It broke');
    await Ouo.flush();
    final f = rig.collector.named('feedback').single;
    expect(f['ouo.last_events'], matches('no cart.*line'));
  });

  test('native code knows the session of a crash before it starts', () async {
    await rig.start(config(rig.collector.url));
    final id = Ouo.sessionId;
    expect((rig.native.of('attach').single.arguments as Map)['sessionId'], id);
    expect((rig.native.early.single.arguments as Map)['sessionId'], id);
    await rig.stop();
    await rig.start(config(rig.collector.url, consentRequired: true));
    expect(rig.native.of('attach').last.arguments, isEmpty);
    expect(rig.native.early, hasLength(1));
  });

  testWidgets('a control tapped again and again, then an error', (tester) async {
    await tester.runAsync(() => rig.start(config(rig.collector.url)));
    var taps = 0;
    await tester.pumpWidget(
      OuoRoot(
        child: MaterialApp(
          home: StatefulBuilder(
            builder: (_, set) => ElevatedButton(key: const ValueKey('pay'), onPressed: () => set(() => taps++), child: Text('$taps')),
          ),
        ),
      ),
    );
    final button = tester.getRect(find.byType(ElevatedButton));
    // On the label, on the padding: one control.
    for (final p in [button.center, button.topLeft + const Offset(20, 10), button.center, button.center]) {
      await tester.tapAt(p);
      await tester.pump();
    }
    expect(taps, 4);
    Ouo.engine!.unhandledError(StateError('x'), null);
    await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 1200)));
    await tester.runAsync(
      () => eventually(() async {
        await Ouo.flush();
        return rig.collector.named('ouo.user_action.frustration').length > 1;
      }),
    );
    final [error, rage] = rig.collector.named('ouo.user_action.frustration');
    expect((error['ouo.user_action.frustration.type'], error['ouo.ui.target']), ('error', 'pay'));
    expect((rage['ouo.user_action.frustration.type'], rage['ouo.user_action.frustration.click_count'], rage['ouo.ui.view_type']), ('rage', 4, 'button'));
  });

  // A navigation cancels the touch that caused it, and that event has no position.
  testWidgets('a long press that navigates is a long press', (tester) async {
    await tester.runAsync(() => rig.start(config(rig.collector.url)));
    final navigator = GlobalKey<NavigatorState>();
    await tester.pumpWidget(
      OuoRoot(
        child: MaterialApp(
          navigatorKey: navigator,
          home: GestureDetector(
            key: const ValueKey('row'),
            onLongPress: () => navigator.currentState!.push(MaterialPageRoute<void>(builder: (_) => const SizedBox())),
            child: const ColoredBox(color: Color(0xFF00FF00)),
          ),
        ),
      ),
    );
    final touch = await tester.startGesture(const Offset(300, 300));
    await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 520)));
    await tester.pump(const Duration(milliseconds: 520));
    await tester.pumpAndSettle();
    await touch.cancel();
    await tester.runAsync(Ouo.flush);
    final tap = rig.collector.named('ui.tap').single;
    expect((tap['ouo.ui.target'], tap['ouo.ui.gesture']), ('row', 'long_press'));
  });
}

class _Bad {
  @override
  String toString() => throw StateError('toString');
}

class _NoNet implements Exception {
  const _NoNet();
}

/// A client's own future, as gRPC's `ResponseFuture`.
class _Call<T> implements Future<T> {
  _Call(this._f);
  final Future<T> _f;
  @override
  Stream<T> asStream() => _f.asStream();
  @override
  Future<T> catchError(Function onError, {bool Function(Object error)? test}) => _f.catchError(onError, test: test);
  @override
  Future<R> then<R>(FutureOr<R> Function(T value) onValue, {Function? onError}) => _f.then(onValue, onError: onError);
  @override
  Future<T> timeout(Duration timeLimit, {FutureOr<T> Function()? onTimeout}) => _f.timeout(timeLimit, onTimeout: onTimeout);
  @override
  Future<T> whenComplete(FutureOr<void> Function() action) => _f.whenComplete(action);
}
