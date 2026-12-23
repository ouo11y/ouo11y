import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:ouo11y_flutter/ouo11y_flutter.dart';
import 'package:ouo11y_flutter/src/core/guard.dart';
import 'package:ouo11y_flutter/src/core/session.dart';
import 'package:ouo11y_flutter/src/core/store.dart';

import 'support.dart';

void main() {
  late Directory dir;
  late FakeClock clock;
  late List<(String, Map<String, Object>, int)> events;
  setUp(() {
    dir = Directory.systemTemp.createTempSync('ouo');
    clock = FakeClock();
    events = [];
  });
  tearDown(() => dir.deleteSync(recursive: true));

  Store store() => Store(Future.value(dir), const DebugLog(false), persist: true);
  SessionManager make({double rate = 1, OuoUser? user, Store? s}) => SessionManager(
    store: s ?? store(),
    clock: clock,
    guard: Guard(),
    options: const OuoSessionOptions(),
    sampleRate: rate,
    serviceVersion: '1',
    user: user,
    onEvent: (n, a, at) => events.add((n, a, at)),
    onRotate: (_) {},
  );
  Future<SessionManager> started({bool cold = true, CrashMarker? crash, OuoUser? user}) async {
    final m = make(user: user);
    await m.start(now: clock.ms, coldStart: cold, crash: crash);
    return m;
  }

  /// The writes that were queued have landed.
  Future<void> settle() => Future<void>.delayed(const Duration(milliseconds: 50));
  Map<String, Object> end() => events.lastWhere((e) => e.$1 == 'session.end').$2;

  test('a start, then ends at the earliest deadline, dated to it', () async {
    final m = await started();
    final t0 = clock.ms;
    final first = m.current!.id;
    expect(events.single.$1, 'session.start');
    clock.advance(const Duration(minutes: 29));
    m.touch();
    clock.advance(const Duration(minutes: 29));
    expect(m.active()!.id, first);
    clock.advance(const Duration(minutes: 5));
    expect(m.active(), isNull, reason: 'telemetry does not start a session');
    expect(end()['ouo.session.end_reason'], 'inactivity');
    expect(end()['ouo.session.ended_at'], t0 + const Duration(minutes: 59).inMilliseconds);
    m.touch();
    expect(m.current!.id, isNot(first));
    expect(events.last.$2['session.previous_id'], first);
  });

  test('maximum duration: the next session starts at once, the user is there', () async {
    final m = await started();
    final first = m.current!.id;
    for (var i = 0; i < 25; i++) {
      clock.advance(const Duration(minutes: 10));
      m.touch();
    }
    expect(m.current!.id, isNot(first));
    expect(end()['ouo.session.end_reason'], 'max_duration');
    expect(end()['ouo.session.duration_ms'], const Duration(hours: 4).inMilliseconds);
  });

  test('background: under 15 minutes goes on, over it ends where the 15 minutes ended', () async {
    final m = await started();
    final first = m.current!.id;
    m.background();
    clock.advance(const Duration(minutes: 14));
    m.foreground();
    expect(m.current!.id, first);
    final left = clock.ms;
    m.background();
    clock.advance(const Duration(minutes: 20));
    m.foreground();
    expect(end()['ouo.session.end_reason'], 'background');
    expect(end()['ouo.session.ended_at'], left + const Duration(minutes: 15).inMilliseconds);
    expect(m.current!.previousId, first);
  });

  group('the next launch', () {
    test('closes what was left open as terminated, at its last activity', () async {
      final a = await started();
      final id = a.current!.id;
      clock.advance(const Duration(seconds: 30));
      a.touch();
      final last = clock.ms;
      a.stopTimer();
      await settle();
      clock.advance(const Duration(minutes: 1));
      final b = await started();
      expect(end()['ouo.session.end_reason'], 'terminated');
      expect(end()['session.id'], id);
      expect(end()['ouo.session.ended_at'], last);
      expect(b.current!.previousId, id);
    });
    test('names a crash at its time', () async {
      final a = await started();
      final id = a.current!.id;
      a.stopTimer();
      await settle();
      final at = clock.ms + 3000;
      clock.advance(const Duration(minutes: 1));
      await started(crash: (sessionId: id, at: at, startedAt: null));
      expect(end()['ouo.session.end_reason'], 'crash');
      expect(end()['ouo.session.ended_at'], at);
    });
    test('knows a session only from its crash report', () async {
      await started(crash: (sessionId: 'lost', at: clock.ms - 100, startedAt: clock.ms - 300));
      expect(end()['session.id'], 'lost');
      expect(end()['ouo.session.duration_ms'], 200);
    });
    test('does not end twice what had ended', () async {
      final a = await started();
      a.shutdown();
      await settle();
      events.clear();
      final b = await started();
      expect(events.map((e) => e.$1), ['session.start']);
      expect(b.current!.previousId, isNotNull);
    });
    test('goes on after a hot restart', () async {
      final a = await started();
      final id = a.current!.id;
      a.stopTimer();
      await settle();
      events.clear();
      final b = await started(cold: false);
      expect(b.current!.id, id);
      expect(events, isEmpty);
    });
  });

  test('a clock set back or forward never gives a negative or future end', () async {
    final a = await started();
    a.stopTimer();
    await settle();
    clock.ms -= const Duration(days: 2).inMilliseconds;
    await started();
    expect(end()['ouo.session.duration_ms'], greaterThanOrEqualTo(0));
    expect(end()['ouo.session.ended_at'], lessThanOrEqualTo(clock.ms));
  });

  test('the user: from the config, kept for the next launch, cleared', () async {
    final a = await started(user: const OuoUser('u1', attributes: {'plan': 'pro'}));
    expect(a.userId, 'u1');
    a.stopTimer();
    await settle();
    final b = await started();
    expect((b.userId, b.userAttrs['plan']), ('u1', 'pro'));
    b.clearUser();
    b.stopTimer();
    await settle();
    expect((await started()).userId, '');
  });

  test('unreadable files are no session', () async {
    for (final bad in ['', '{', '[]', '{"id":1}', 'null', '\u0000\u0001']) {
      File('${dir.path}/session.json').writeAsStringSync(bad);
      File('${dir.path}/user.json').writeAsStringSync(bad);
      events.clear();
      final m = await started();
      expect(events.map((e) => e.$1), ['session.start'], reason: jsonEncode(bad));
      m.stopTimer();
      await settle();
    }
  });

  test('storage that cannot be written costs nothing but the memory of it', () async {
    final m = make(s: Store(Future.value(Directory('/dev/null/no')), const DebugLog(false), persist: true));
    await m.start(now: clock.ms, coldStart: true);
    expect(m.current, isNotNull);
  });

  test('consent: held in memory, written on a yes, deleted on a no', () async {
    final s = Store(Future.value(dir), const DebugLog(false), persist: false);
    await s.write('session', 'x');
    await settle();
    expect(dir.listSync(), isEmpty);
    expect(await s.read('session'), 'x');
    await s.allow();
    expect(File('${dir.path}/session.json').readAsStringSync(), 'x');
    await s.withdraw(['session']);
    await s.write('session', 'y');
    await settle();
    expect(dir.listSync(), isEmpty);
  });
}
