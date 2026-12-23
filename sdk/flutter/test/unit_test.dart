import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:ouo11y_flutter/ouo11y_flutter.dart';
import 'package:ouo11y_flutter/src/core/attributes.dart';
import 'package:ouo11y_flutter/src/core/core.dart';
import 'package:ouo11y_flutter/src/core/crash.dart';
import 'package:ouo11y_flutter/src/core/errors.dart';
import 'package:ouo11y_flutter/src/core/guard.dart';
import 'package:ouo11y_flutter/src/core/privacy.dart';
import 'package:ouo11y_flutter/src/core/sampling.dart';
import 'package:ouo11y_flutter/src/core/transport.dart';
import 'package:ouo11y_flutter/src/core/util.dart';
import 'package:ouo11y_flutter/src/core/vitals.dart';
import 'package:ouo11y_flutter/src/replay/controller.dart';

import 'support.dart';

void main() {
  test('sampling hash is the one of the other SDKs', () {
    // The first four are shared by every SDK (sdk/react-native/test/sampling.test.ts).
    const vectors = {
      'replay:3c63803d-6d13-4d79-944a-72c1c26f23cb': 0x1a72a21c,
      'session:é😀x': 0x30555dd9,
      '': 2872998923,
      'a': 444641715,
      'session:0123456789abcdef0123456789abcdef': 1241200146,
      'replay:4bf92f3577b34da6a3ce929d0e0e4736': 2020645233,
      'é😀': 4159213040,
    };
    vectors.forEach((s, h) => expect(samplingHash(s), h, reason: s));
    var n = 0;
    for (var i = 0; i < 20000; i++) {
      if (sampled(newId(), 0.25, 'session')) n++;
    }
    expect(n / 20000, closeTo(0.25, 0.02));
    expect(sampled('x', 0, 'session'), isFalse);
    expect(sampled('x', 1, 'session'), isTrue);
    expect(clampRate(double.nan, 1), 1);
  });

  test('ids', () {
    expect(newId(), matches(RegExp(r'^[0-9a-f]{12}4[0-9a-f]{3}[89ab][0-9a-f]{15}$')));
    expect(randomHex(8), matches(RegExp(r'^[0-9a-f]{16}$')));
    expect({for (var i = 0; i < 1000; i++) newId()}, hasLength(1000));
  });

  test('cutUtf8 cuts whole characters', () {
    expect(cutUtf8('hello', 10), 'hello');
    expect(cutUtf8('hello', 3), 'hel…');
    expect(cutUtf8('éé', 3), 'é…');
    expect(cutUtf8('😀😀', 5), '😀…');
    for (final s in ['abc', 'é', '€', '😀', 'a😀é']) {
      expect(utf8Length(s), utf8.encode(s).length);
    }
  });

  group('URLs', () {
    UrlSanitizer s([OuoPrivacy p = const OuoPrivacy(), String Function(String)? hook]) => UrlSanitizer(p, hook, Guard());
    test('credentials, query values and fragments go', () {
      expect(s()('https://user:pw@h.com/a?q=secret&b=2#frag'), 'https://REDACTED:REDACTED@h.com/a?q=REDACTED&b=REDACTED');
      expect(s()('https://h.com/a?token'), 'https://h.com/a?REDACTED');
      expect(s()('/products/1?x=1'), '/products/1?x=REDACTED');
      expect(s()(''), '');
    });
    test('the table of the React Native SDK', () {
      const table = [
        ['https://token@api.test:8443/a', 'https://REDACTED:REDACTED@api.test:8443/a'],
        ['https://u:p@ss@api.test/a', 'https://REDACTED:REDACTED@api.test/a'],
        ['https://api.test/a?flag&empty=&k=v=w', 'https://api.test/a?REDACTED&empty=REDACTED&k=REDACTED'],
        ['https://api.test/a?page&x=1', 'https://api.test/a?page&x=REDACTED'],
        ['https://api.test/a?', 'https://api.test/a?'],
        ['//user:pw@host.test/p?k=v', '//REDACTED:REDACTED@host.test/p?k=REDACTED'],
        ['https://api.test/a@b/c', 'https://api.test/a@b/c'],
        ['https://api.test/a?bad=%E0%A4%A&%zz=1', 'https://api.test/a?bad=REDACTED&%zz=REDACTED'],
        ['not a url', 'not a url'],
        ['myapp://u:p@open/item?id=5', 'myapp://REDACTED:REDACTED@open/item?id=REDACTED'],
      ];
      for (final [url, expected] in table) {
        expect(s(const OuoPrivacy(urlQueryAllow: ['page']))(url), expected);
      }
    });
    test('allowed keys and fragments stay', () {
      final keep = s(const OuoPrivacy(urlQueryAllow: ['page', 'a b'], keepUrlFragment: true));
      expect(keep('https://h/?page=2&x=1&a%20b=3#top'), 'https://h/?page=2&x=REDACTED&a%20b=3#top');
      expect(keep('https://h/#/r?code=1'), 'https://h/#/r?code=REDACTED');
      expect(keep('https://h/#access_token=1'), 'https://h/#access_token=REDACTED');
    });
    test("the app's hook runs last, and may throw", () {
      expect(s(const OuoPrivacy(), (u) => u.replaceAll('h.com', 'x'))('https://h.com/?a=1'), 'https://x/?a=REDACTED');
      expect(s(const OuoPrivacy(), (u) => throw StateError('no'))('https://h.com/?a=1'), 'https://h.com/?a=REDACTED');
    });
    test('in text', () {
      expect(s().inText('failed: https://h.com/a?t=1 (package:app/main.dart:3:4)'), 'failed: https://h.com/a?t=REDACTED (package:app/main.dart:3:4)');
      expect(s().inText('at file:///a/b.dart?x=1:10:5'), 'at file:///a/b.dart?x=REDACTED:10:5');
    });
  });

  group('attributes', () {
    test('only primitives, no reserved names', () {
      expect(
        appAttributes({
          'a': 1,
          'b': 'x',
          'c': true,
          'd': 1.5,
          'e': null,
          'f': [1],
          'g': double.nan,
          'session.id': 'x',
          'ouo.x': 1,
        }, null),
        {'a': 1, 'b': 'x', 'c': true, 'd': 1.5},
      );
    });
    test('user attributes: key shape, length, count', () {
      final a = userAttributes({'plan': 'pro', '1bad': 1, 'bad-key': 1, 'long': 'x' * 200, for (var i = 0; i < 30; i++) 'k$i': i}, null);
      expect(a, hasLength(20));
      expect(a['plan'], 'pro');
      expect((a['long']! as String).length, 128);
      expect(a.keys, isNot(contains('1bad')));
    });
    test('a record stays under the limit; JSON is removed, never cut', () {
      final a = <String, Object>{'m': 'x' * 9000, 'exception.stacktrace': 's' * 40000, 'ouo.crash.images': 'i' * 50000, 'k': 1};
      truncateAttributes(a);
      expect(utf8Length(a['m']! as String), lessThanOrEqualTo(4096 + 3));
      expect(utf8Length(a['exception.stacktrace']! as String), lessThanOrEqualTo(25 * 1024 + 3));
      expect(a, isNot(contains('ouo.crash.images')));
      expect(a['k'], 1);
    });
  });

  test('answers of the Collector', () {
    final now = DateTime.utc(2026, 1, 1);
    expect(parseRetryAfter('5', now), 5000);
    expect(parseRetryAfter('-5', now), 0);
    expect(parseRetryAfter('Thu, 01 Jan 2026 00:00:10 GMT', now), 10000);
    expect(parseRetryAfter('soon', now), isNull);
    expect(parseRetryAfter(null, now), isNull);
    expect(partialRejected('{"partialSuccess":{"rejectedLogRecords":"3"}}'), 3);
    expect(partialRejected('{"partialSuccess":{}}'), 0);
    expect(partialRejected('partial <html>'), 0);
  });

  test('a config that cannot work is named, without its token', () {
    String? p({String endpoint = 'https://h', String id = 'p', String token = 'secret', String name = 's'}) => configProblem(
      OuoConfig(
        endpoint: endpoint,
        projectId: id,
        projectToken: token,
        service: OuoService(name: name, version: '1'),
      ),
    );
    expect(p(), isNull);
    for (final bad in ['', 'h.com', 'ftp://h', 'https://', '::']) {
      expect(p(endpoint: bad), contains('endpoint'), reason: bad);
    }
    expect(p(id: 'a:b'), contains('projectId'));
    expect(p(token: ''), contains('projectToken'));
    expect(p(name: ' '), contains('service.name'));
  });

  group('errors', () {
    test('types and messages', () {
      expect(errorType(StateError('x')), 'StateError');
      expect(errorType(Exception('x')), 'Exception');
      expect(errorMessage(Exception('x')), 'x');
      expect(errorType('text'), 'Error');
      expect(errorMessage(const FormatException('bad', 'my secret source', 3)), 'bad (at offset 3)');
      expect(errorMessage(_Throws()), '');
    });
    test('an obfuscated stack keeps what flutter symbolize needs', () {
      const stack = '''
*** *** *** *** *** *** *** *** *** *** *** *** *** *** *** ***
pid: 1, tid: 2, name io.flutter.ui
os: ios arch: arm64 comp: no sim: no
build_id: 'bce082d8733431b2b5a9b2ae7bd2a3b1'
isolate_dso_base: 10fa20000, vm_dso_base: 10fa20000
    #00 abs 000000010fc0c6d7 virt 00000000001ed6d7 _kDartIsolateSnapshotInstructions+0x1e26d7''';
      final a = exceptionAttributes(StateError('x'), StackTrace.fromString(stack), handled: false, kind: 'uncaught');
      expect(a['ouo.dart.build_id'], 'bce082d8733431b2b5a9b2ae7bd2a3b1');
      expect(a['ouo.dart.load_address'], '0x10fa20000');
      expect(a['ouo.dart.arch'], 'arm64');
      expect(a['exception.stacktrace'], stack);
      expect(dartStackAttributes('#0 main (package:a/a.dart:1:2)'), isEmpty);
    });
    test('screen names', () {
      expect(screenName('/Home'), 'Home');
      expect(screenName('/product/:id'), 'product/:id');
      expect(screenName('/'), '/');
      expect(screenName(''), '');
    });
  });

  test('guard: counts, turns off once, teardown may throw', () {
    var off = 0;
    final g = Guard(threshold: 3)
      ..onDisable = () {
        off++;
        throw StateError('teardown');
      };
    for (var i = 0; i < 5; i++) {
      expect(g.run('x', () => throw StateError('$i'), 7), 7);
    }
    expect(off, 1);
    expect(g.disabled, isTrue);
    expect(g.run('x', () => 1), isNull);
    expect(g.host('x', () => throw StateError('app'), 2), 2);
  });

  group('native reports', () {
    Map<String, Object?> report(String mechanism, [Map<String, Object?> more = const {}]) => {
      'version': 1,
      'mechanism': mechanism,
      'timestamp_ms': 1000,
      'session_id': 's',
      'frames': <Object>[],
      'images': <Object>[],
      ...more,
    };
    NativeReport? parse(Map<String, Object?> r) => NativeReport.parse(jsonEncode(r));

    test('a signal reads like an Apple crash report', () {
      final r = parse(
        report('signal', {
          'arch': 'arm64',
          'thread': {'main': true},
          'signal': {'number': 11, 'name': 'SIGSEGV', 'mach_exception': 'EXC_BAD_ACCESS', 'code_name': 'KERN_INVALID_ADDRESS', 'address': '0x0'},
          'frames': [
            {'instruction_addr': '0x104a1c2f0', 'image_addr': '0x104a00000'},
          ],
          'images': [
            {'code_file': '/a/Runner', 'debug_id': 'AB-CD', 'image_addr': '0x104a00000', 'image_size': 4096, 'image_vmaddr': '0x100000000'},
          ],
        }),
      )!;
      final a = r.attributes;
      expect(a['exception.message'], 'EXC_BAD_ACCESS (SIGSEGV) KERN_INVALID_ADDRESS at 0x0');
      expect(a['exception.stacktrace'], contains('0   Runner                          0x0000000104a1c2f0 0x104a00000 + 115440'));
      expect(a['exception.stacktrace'], contains('0x104a00000 - 0x104a00fff Runner arm64 <ab-cd> /a/Runner'));
      expect(a['ouo.exception.fatal'], isTrue);
      expect(a['ouo.exception.kind'], 'native');
      expect(jsonDecode(a['ouo.crash.frames']! as String), hasLength(1));
    });
    test('a JVM exception reads like a Java stack trace', () {
      final a = parse(
        report('jvm', {
          'exception': {'name': 'java.lang.IllegalStateException', 'reason': 'boom'},
          'frames': [
            {'module': 'com.a.B', 'function': 'c', 'filename': 'B.kt', 'lineno': 7},
            {'module': 'com.a.D', 'function': 'e'},
          ],
        }),
      )!.attributes;
      expect(a['exception.type'], 'java.lang.IllegalStateException');
      expect(a['exception.stacktrace'], endsWith('    at com.a.B.c(B.kt:7)\n    at com.a.D.e(Unknown Source)'));
    });
    test('hang and termination', () {
      final h = parse(
        report('hang', {
          'hang': {'duration_ms': 3100, 'fully_blocking': true},
        }),
      )!.attributes;
      expect((h['exception.message'], h['ouo.exception.fatal'], h['ouo.hang.duration_ms']), ('App hanging for 3.1 s', false, 3100));
      final t = parse(
        report('termination', {
          'termination': {'cause': 'memory'},
        }),
      )!.attributes;
      expect((t['ouo.termination.cause'], t['ouo.exception.fatal']), ('memory', true));
      expect(t, isNot(contains('exception.stacktrace')));
    });
    test('what is not a report is no report', () {
      for (final raw in [null, '', '{', '[]', '{"mechanism":"x"}', '{"mechanism":"hang","timestamp_ms":1}', '{"mechanism":"signal"}', 7]) {
        expect(NativeReport.parse(raw), isNull, reason: '$raw');
      }
    });
  });

  group('vitals', () {
    late FakeClock clock;
    late List<(String, Map<String, Object>)> out;
    late Vitals v;
    setUp(() {
      clock = FakeClock(1000);
      out = [];
      v = Vitals(clock: clock, guard: Guard(), emit: (n, a, _) => out.add((n, a)), requestFrame: () {}, refreshRate: () => 60);
    });
    FrameSample frame(double start, double end, [double work = 5]) => FrameSample(start: start, end: end, workMs: work);

    test('app start and the first screen count from the process start', () {
      v.navigated('Home');
      v.frames([frame(1010, 1100)]);
      expect(out, isEmpty);
      v.started((processStartMs: 400, type: 'cold'));
      expect(out.single.$1, 'ouo.app.start');
      expect(out.single.$2, {'ouo.app.start.type': 'cold', 'ouo.app.start.duration_ms': 700.0, 'app.screen.name': 'Home', 'ouo.vital.source': 'ouo'});
      v.fullyDisplayed();
      v.frames([frame(1200, 1300)]);
      expect(out.last.$2, {'app.screen.name': 'Home', 'ouo.screen.ttid_ms': 700.0, 'ouo.screen.ttfd_ms': 900.0, 'ouo.vital.source': 'ouo'});
    });
    test('no process start, no app start; the second screen is measured all the same', () {
      v.started(null);
      v.navigated('Home');
      v.frames([frame(1010, 1100)]);
      clock.ms = 2000;
      v.navigated('Cart');
      // Drawn from what was there before the navigation: not this screen yet.
      v.frames([frame(1990, 2010), frame(2016, 2040)]);
      clock.advance(const Duration(seconds: 31));
      expect(out.where((e) => e.$1 == 'ouo.app.start'), isEmpty);
      final d = out.where((e) => e.$1 == 'ouo.screen.display').single.$2;
      expect((d['app.screen.name'], d['ouo.screen.ttid_ms'], d.containsKey('ouo.screen.ttfd_ms')), ('Cart', 40.0, false));
      expect(v.fullyDisplayed(), isFalse);
    });
    test('slow and frozen frames per screen', () {
      v.started(null);
      v.navigated('Home');
      v.frames([frame(1010, 1020), frame(1030, 1060, 30), frame(1100, 1900, 800)]);
      clock.ms = 3000;
      v.navigated('Cart');
      final j = out.singleWhere((e) => e.$1 == 'app.jank').$2;
      expect(
        (j['app.screen.name'], j['ouo.frames.total'], j['ouo.frames.slow'], j['ouo.frames.frozen'], j['app.jank.frame_count'], j['app.jank.period']),
        ('Home', 3, 1, 1, 2, 2.0),
      );
      v.background();
      expect(out.where((e) => e.$1 == 'app.jank'), hasLength(1), reason: 'a window without frames says nothing');
    });
    test('a clock that jumped gives no value', () {
      v.started((processStartMs: 999999, type: 'cold'));
      v.frames([frame(1010, 1100)]);
      expect(out, isEmpty);
    });
  });

  test('never-record screens', () {
    expect(screenExcluded(['Pay*'], '/shop/Payment'), isTrue);
    expect(screenExcluded(['/shop*'], '/shop/Payment'), isTrue);
    expect(screenExcluded(['Pay'], '/shop/Payment'), isFalse);
    expect(screenExcluded([RegExp('^card', caseSensitive: false)], '/Card'), isTrue);
    expect(screenExcluded(['x'], ''), isFalse);
  });
}

class _Throws {
  @override
  String toString() => throw StateError('toString');
}
