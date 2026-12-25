import 'dart:async';
import 'dart:convert';
import 'dart:ui' as ui;

// ignore: deprecated_member_use
import 'package:flutter/cupertino.dart' show CupertinoApp, CupertinoPageRoute;
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:ouo11y_flutter/ouo11y_flutter.dart';
import 'package:ouo11y_flutter/src/core/guard.dart';
import 'package:ouo11y_flutter/src/core/util.dart';
import 'package:ouo11y_flutter/src/replay/capture.dart';

import 'support.dart';

const _screen = OuoRoot(
  child: Directionality(
    textDirection: TextDirection.ltr,
    child: Column(
      children: [
        Text('SECRET', style: TextStyle(color: Color(0xffff0000), fontSize: 30)),
        OuoMask(child: SizedBox(key: Key('private'), width: 90, height: 90)),
        SizedBox(
          key: Key('free'),
          width: 90,
          height: 90,
          child: ColoredBox(color: Color(0xff00ff00)),
        ),
      ],
    ),
  ),
);

void main() {
  /// Real time for what the engine and the disk do.
  Future<void> real(WidgetTester t, [int ms = 60]) async {
    // Twice: what the first round finished may start more in the time of the test.
    for (var i = 0; i < 2; i++) {
      await t.runAsync(() => Future<void>.delayed(Duration(milliseconds: ms ~/ 2)));
      await t.idle();
    }
  }

  /// Draws until [done], or gives up.
  Future<void> until(WidgetTester t, bool Function() done) async {
    for (var i = 0; i < 60 && !done(); i++) {
      await t.pump(const Duration(milliseconds: 100));
      await real(t, 20);
    }
  }

  Future<Rig> rig(
    WidgetTester t, {
    OuoReplayOptions replay = const OuoReplayOptions(enabled: true),
    bool consentRequired = false,
    double sessionRate = 1,
  }) async {
    late Rig r;
    await t.runAsync(() async {
      r = await Rig.create();
      await r.start(
        config(
          r.collector.url,
          replay: replay,
          consentRequired: consentRequired,
          sampling: OuoSampling(sessionRate: sessionRate),
        ),
      );
    });
    return r;
  }

  /// `Rig` ends with real I/O, which a widget test runs outside of its fake time.
  Future<void> over(WidgetTester t, Rig r) => t.runAsync(r.stop);
  Map<Object?, Object?> args(MethodCall c) => c.arguments as Map<Object?, Object?>;

  testWidgets('starts a stream for the session; what crosses the channel is masked', (t) async {
    final r = await rig(t);
    await t.pumpWidget(_screen);
    await until(t, () => r.native.of('replayFrame').isNotEmpty);
    final start = args(r.native.of('replayStart').single);
    expect(start['sessionId'], Ouo.sessionId);
    expect(start['logsUrl'], '${r.collector.url}/v1/logs');
    expect((start['resource']! as Map)['service.name'], 'shop');
    final f = args(r.native.of('replayFrame').first);
    final pixels = f['pixels']! as Uint8List;
    expect(pixels.length, (f['width']! as int) * (f['height']! as int) * 4);
    var red = 0, green = 0;
    for (var i = 0; i < pixels.length; i += 4) {
      if (pixels[i] > pixels[i + 1] + 24) red++;
      if (pixels[i + 1] > pixels[i] + 24) green++;
    }
    expect(red, 0);
    expect(green, greaterThan(1000));
    expect(Ouo.replay.isRecording, isTrue);
    await over(t, r);
    expect(r.native.of('replayEnd'), hasLength(1));
  });

  testWidgets('touches: thinned, and none over a masked place', (t) async {
    final r = await rig(t);
    await t.pumpWidget(_screen);
    await until(t, () => r.native.of('replayFrame').isNotEmpty);
    await real(t);
    await t.tap(find.byKey(const Key('private')), warnIfMissed: false);
    expect(r.native.of('replayTouch'), isEmpty);
    final g = await t.startGesture(t.getCenter(find.byKey(const Key('free'))));
    for (var i = 0; i < 20; i++) {
      await g.moveBy(const Offset(1, 0));
    }
    await g.up();
    final phases = r.native.of('replayTouch').map((c) => args(c)['phase']).toList();
    expect((phases.first, phases.last), ('began', 'ended'));
    // Cancelled (a navigation does that): ends where it was, not at the corner.
    final from = t.getCenter(find.byKey(const Key('free')));
    final c = await t.startGesture(from);
    await c.cancel();
    final last = args(r.native.of('replayTouch').last);
    expect((last['phase'], last['x'], last['y']), ('ended', from.dx, from.dy));
    expect(phases.length, lessThan(6));
    await over(t, r);
  });

  testWidgets('hidden screens: nothing taken there, a gap, and a mark in the session', (t) async {
    final r = await rig(t, replay: const OuoReplayOptions(enabled: true, excludeScreens: ['Pay*']));
    await t.pumpWidget(_screen);
    await until(t, () => r.native.of('replayFrame').isNotEmpty);
    Ouo.trackNavigation('/Payment');
    expect(r.native.of('replayGap'), hasLength(1));
    final before = r.native.of('replayFrame').length;
    for (var i = 0; i < 5; i++) {
      await t.pump(const Duration(milliseconds: 300));
      await real(t);
    }
    // At most the one that was on its way when the screen changed was thrown away; none crosses.
    expect(r.native.of('replayFrame').length, before);
    Ouo.trackNavigation('/Home');
    await real(t, 700);
    await until(t, () => r.native.of('replayFrame').length > before);
    expect(r.native.of('replayFrame').length, greaterThan(before));
    await t.runAsync(Ouo.flush);
    expect(r.collector.named('ouo.replay.hidden'), hasLength(1));
    await over(t, r);
  });

  testWidgets('pause, resume, stop', (t) async {
    final r = await rig(t);
    await t.pumpWidget(_screen);
    await until(t, () => r.native.of('replayFrame').isNotEmpty);
    Ouo.replay.pause();
    expect(Ouo.replay.isRecording, isFalse);
    Ouo.replay.resume();
    expect(Ouo.replay.isRecording, isTrue);
    Ouo.replay.stop();
    expect(args(r.native.of('replayEnd').single)['reason'], 'stop');
    Ouo.replay.start();
    expect(r.native.of('replayStart'), hasLength(2));
    await over(t, r);
  });

  testWidgets('without consent no stream; withdrawn, what is stored is thrown away', (t) async {
    final r = await rig(t, consentRequired: true);
    await t.pumpWidget(_screen);
    await t.pump(const Duration(seconds: 1));
    await real(t);
    expect(r.native.of('replayStart'), isEmpty);
    Ouo.setConsent(telemetry: true, replay: true);
    await until(t, () => r.native.of('replayStart').isNotEmpty);
    expect(r.native.of('replayStart'), hasLength(1));
    Ouo.setConsent(telemetry: true, replay: false);
    await real(t);
    expect(r.native.of('replayDiscard'), hasLength(1));
    expect(r.native.of('replayEnd'), isEmpty);
    expect(Ouo.replay.isRecording, isFalse);
    await over(t, r);
  });

  testWidgets('buffered: kept back until an unhandled error', (t) async {
    final r = await rig(t, replay: const OuoReplayOptions(enabled: true, sampleRate: 0, onErrorSampleRate: 1));
    await real(t);
    expect(args(r.native.of('replayStart').single)['bufferSeconds'], isPositive);
    Ouo.recordException(StateError('handled'));
    await real(t);
    expect(r.native.of('replayCapture'), isEmpty);
    Ouo.engine!.unhandledError(StateError('x'), null);
    Ouo.engine!.unhandledError(StateError('y'), null);
    await real(t);
    expect(r.native.of('replayCapture'), hasLength(1));
    await over(t, r);
  });

  testWidgets('a session outside of the sample is not recorded', (t) async {
    final r = await rig(t, sessionRate: 0);
    await real(t);
    expect(r.native.of('replayStart'), isEmpty);
    await over(t, r);
  });

  testWidgets('background: no pictures; feedback names its picture', (t) async {
    final r = await rig(t);
    await t.pumpWidget(_screen);
    await until(t, () => r.native.of('replayFrame').isNotEmpty);
    Ouo.feedback('slow', screenshot: true);
    await until(t, () => r.native.of('replayFrame').any((c) => args(c)['reason'] == 'feedback'));
    expect(r.native.of('replayFrame').any((c) => args(c)['reason'] == 'feedback'), isTrue);
    for (final s in [AppLifecycleState.inactive, AppLifecycleState.hidden, AppLifecycleState.paused]) {
      t.binding.handleAppLifecycleStateChanged(s);
    }
    expect(Ouo.replay.isRecording, isFalse);
    for (final s in [AppLifecycleState.hidden, AppLifecycleState.inactive, AppLifecycleState.resumed]) {
      t.binding.handleAppLifecycleStateChanged(s);
    }
    expect(Ouo.replay.isRecording, isTrue);
    // Going to the background sent what there was, in the time of the test.
    await until(t, () => r.collector.named('feedback').isNotEmpty);
    expect(r.collector.named('feedback').single['ouo.feedback.screenshot'], isTrue);
    await over(t, r);
  });

  testWidgets('drops counted by the native side are reported once', (t) async {
    final r = await rig(t);
    r.native.counters = {'replay.evicted': 3};
    await t.runAsync(Ouo.flush);
    await t.runAsync(Ouo.flush);
    final d = r.collector.named('ouo.sdk.dropped').where((e) => e['ouo.sdk.drop.signal'] == 'replay').toList();
    expect(d.map((e) => (e['ouo.sdk.drop.reason'], e['ouo.sdk.drop.count'])), [('outbox_evicted', 3)]);
    expect(jsonEncode(d), isNotEmpty);
    await over(t, r);
  });

  testWidgets('a touch on a page that just opened: the mask counts before its first picture', (t) async {
    final r = await rig(t);
    await t.pumpWidget(_screen);
    await until(t, () => r.native.of('replayFrame').isNotEmpty);
    await t.pumpWidget(
      const OuoRoot(
        child: OuoMask(
          child: SizedBox.expand(child: ColoredBox(color: Color(0xff0000ff))),
        ),
      ),
    );
    await t.tapAt(const Offset(300, 300));
    await t.pump();
    expect(r.native.of('replayTouch'), isEmpty);
    await over(t, r);
  });

  testWidgets('a swipe back does not record the excluded page below', (t) async {
    final r = await rig(
      t,
      replay: const OuoReplayOptions(enabled: true, excludeScreens: ['/pay*'], frameInterval: Duration(milliseconds: 100)),
    );
    final nav = GlobalKey<NavigatorState>();
    await t.pumpWidget(
      OuoRoot(
        child: CupertinoApp(
          navigatorKey: nav,
          debugShowCheckedModeBanner: false,
          navigatorObservers: [OuoNavigatorObserver()],
          initialRoute: '/pay',
          onGenerateRoute: (s) => CupertinoPageRoute(
            settings: s,
            builder: (_) => ColoredBox(color: s.name == '/help' ? const Color(0xff00ff00) : const Color(0xffff0000)),
          ),
          onGenerateInitialRoutes: (_) => [
            CupertinoPageRoute(
              settings: const RouteSettings(name: '/pay'),
              builder: (_) => const ColoredBox(color: Color(0xffff0000)),
            ),
          ],
        ),
      ),
    );
    unawaited(nav.currentState!.pushNamed('/help'));
    await until(t, () => r.native.of('replayFrame').isNotEmpty);
    final g = await t.startGesture(const Offset(5, 300));
    for (var i = 0; i < 10; i++) {
      await g.moveBy(const Offset(20, 0));
      await t.pump(const Duration(milliseconds: 120));
      await real(t, 20);
    }
    await g.up();
    await until(t, () => false);
    for (final f in r.native.of('replayFrame')) {
      final p = args(f)['pixels']! as Uint8List;
      var red = 0;
      for (var i = 0; i < p.length; i += 4) {
        if (p[i] > 128 && p[i + 1] < 128) red++;
      }
      expect(red, 0);
    }
    await over(t, r);
  });

  testWidgets('intervals that make no sense fall back', (t) async {
    final r = await rig(t, replay: const OuoReplayOptions(enabled: true, frameInterval: Duration(seconds: -1)));
    for (var i = 0; i < 30; i++) {
      await t.pumpWidget(KeyedSubtree(key: ValueKey(i), child: _screen));
      await real(t, 10);
    }
    expect(r.native.of('replayFrame').length, lessThanOrEqualTo(3));
    await over(t, r);
  });

  group('capturer', () {
    late List<Picture> pictures;
    late List<String> dropped;
    Capturer make({bool android = false, Future<ByteData?> Function(ui.Image)? readBack, Future<void> Function()? slow}) {
      pictures = [];
      dropped = [];
      return Capturer(
        options: const OuoReplayOptions(enabled: true, frameInterval: Duration(milliseconds: 100)),
        clock: const Clock(),
        guard: Guard(),
        android: android,
        readBack: readBack ?? (i) => i.toByteData(),
        onDropped: dropped.add,
        onPicture: (p, _, _) async {
          pictures.add(p);
          await slow?.call();
        },
      );
    }

    testWidgets('a still screen costs one picture', (t) async {
      final c = make()..start();
      await t.pumpWidget(_screen);
      await until(t, () => pictures.isNotEmpty);
      await real(t, 400);
      expect(t.binding.hasScheduledFrame, isFalse);
      expect(pictures.length, lessThanOrEqualTo(2));
      c.stop();
    });
    testWidgets('one at a time, however slow the other side is', (t) async {
      var open = 0, most = 0;
      final c = make(
        slow: () async {
          most = ++open > most ? open : most;
          await Future<void>.delayed(const Duration(milliseconds: 80));
          open--;
        },
      )..start();
      for (var i = 0; i < 20; i++) {
        await t.pumpWidget(
          KeyedSubtree(key: ValueKey(i), child: _screen),
          duration: const Duration(milliseconds: 30),
        );
        await real(t, 30);
      }
      expect(most, 1);
      expect(pictures.length, greaterThan(1));
      c.stop();
      await real(t, 100);
      await t.pump(const Duration(milliseconds: 100));
    });
    testWidgets('stopped while a picture is read: thrown away', (t) async {
      final gate = Completer<void>();
      final c = make(
        readBack: (i) async {
          final copy = i.clone();
          await gate.future;
          final d = await copy.toByteData();
          copy.dispose();
          return d;
        },
      )..start();
      await t.pumpWidget(_screen);
      await real(t);
      c
        ..stop()
        ..start();
      gate.complete();
      await real(t);
      expect(pictures, isEmpty);
      c.stop();
    });
    testWidgets('Android: a texture that reads back differently is not used', (t) async {
      var n = 0;
      final c = make(
        android: true,
        readBack: (i) async {
          final d = (await i.toByteData())!;
          if (n++ < 2) d.setUint8(0, n);
          return d;
        },
      )..start();
      await t.pumpWidget(_screen);
      await until(t, () => dropped.isNotEmpty);
      expect(dropped, ['readback']);
      expect(pictures, isEmpty);
      c.stop();
      expect(Capturer.supported(android: true, version: '3.50.1'), isFalse);
      expect(Capturer.supported(android: true, version: '3.50.4'), isTrue);
      expect(Capturer.supported(android: false, version: '3.50.1'), isTrue);
    });
    testWidgets('fails 20 times: off for good, the app draws on', (t) async {
      final c = make(readBack: (_) async => null)..start();
      for (var i = 0; i < 60 && c.running; i++) {
        await t.pumpWidget(KeyedSubtree(key: ValueKey(i), child: _screen));
        await real(t, 110);
      }
      expect(c.running, isFalse);
      expect(dropped, hasLength(20));
      expect(t.takeException(), isNull);
    });
  });
}
