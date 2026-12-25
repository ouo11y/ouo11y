import 'dart:async';
import 'dart:io';

// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:ouo11y_flutter/ouo11y_flutter.dart';

import 'support.dart';

/// Something on the page moves all the time: each frame could be a picture.
class _Page extends StatefulWidget {
  const _Page(this.color);
  final Color color;
  @override
  State<_Page> createState() => _PageState();
}

class _PageState extends State<_Page> with SingleTickerProviderStateMixin {
  late final _moving = AnimationController(vsync: this, duration: const Duration(seconds: 1))..repeat();

  @override
  void dispose() {
    _moving.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => ColoredBox(
    color: widget.color,
    child: Center(
      child: RotationTransition(
        turns: _moving,
        child: const SizedBox(width: 40, height: 20, child: ColoredBox(color: Colors.black)),
      ),
    ),
  );
}

const _pay = _Page(Color(0xffff0000));
const _free = _Page(Color(0xff0000ff));

/// Pictures of [_free] and pictures with a part of [_pay].
({int free, int pay}) _pictures(Rig rig) {
  var free = 0, pay = 0;
  for (final c in rig.native.of('replayFrame')) {
    final p = (c.arguments as Map)['pixels'] as List<int>;
    var red = false, blue = false;
    for (var i = 0; i < p.length; i += 4) {
      red = red || (p[i] > p[i + 1] + 60 && p[i] > 60);
      blue = blue || (p[i + 2] > 200 && p[i] < 40);
    }
    if (red) pay++;
    if (blue) free++;
  }
  return (free: free, pay: pay);
}

/// The time of the test follows the clock, as on a device.
Future<void> _live(WidgetTester t, int ms) async {
  final w = Stopwatch()..start();
  var last = 0;
  while (w.elapsedMilliseconds < ms) {
    await t.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 8)));
    final now = w.elapsedMilliseconds;
    await t.pump(Duration(milliseconds: now - last));
    last = now;
  }
}

typedef _Nav = GlobalKey<NavigatorState>;

Widget _app(_Nav key, Map<String, Widget> pages, {String first = '/', TargetPlatform platform = TargetPlatform.iOS}) => OuoRoot(
  child: MaterialApp(
    debugShowCheckedModeBanner: false,
    navigatorKey: key,
    theme: ThemeData(platform: platform),
    navigatorObservers: [OuoNavigatorObserver()],
    onGenerateInitialRoutes: (_) => [
      MaterialPageRoute<void>(
        settings: RouteSettings(name: first),
        builder: (_) => pages[first]!,
      ),
    ],
    onGenerateRoute: (s) => MaterialPageRoute<void>(settings: s, builder: (_) => pages[s.name]!),
  ),
);

Widget _inner(_Nav key, {String first = '/home'}) => Navigator(
  key: key,
  observers: [OuoNavigatorObserver()],
  onGenerateInitialRoutes: (_, _) => [
    MaterialPageRoute<void>(
      settings: RouteSettings(name: first),
      builder: (_) => first == '/pay' ? _pay : _free,
    ),
  ],
  onGenerateRoute: (s) => MaterialPageRoute<void>(settings: s, builder: (_) => s.name == '/pay' ? _pay : _free),
);

void main() {
  /// Runs [body] with `/pay*` excluded, where no picture may show it and others must be taken, and
  /// once without, to see that the scene would show it.
  void scene(String name, Future<void> Function(WidgetTester t, Rig rig) body) {
    for (final excluded in [true, false]) {
      testWidgets('$name${excluded ? '' : ' (not excluded: recorded)'}', (t) async {
        late Rig rig;
        await t.runAsync(() async {
          rig = await Rig.create();
          await rig.start(
            config(
              rig.collector.url,
              replay: OuoReplayOptions(enabled: true, excludeScreens: [if (excluded) '/pay*'], frameInterval: const Duration(milliseconds: 100)),
            ),
          );
        });
        await body(t, rig);
        final seen = _pictures(rig);
        await t.pumpWidget(const SizedBox());
        await t.runAsync(rig.stop);
        expect(seen.free, greaterThan(0));
        expect(seen.pay, excluded ? 0 : greaterThan(0));
      });
    }
  }

  for (final platform in [TargetPlatform.iOS, TargetPlatform.android]) {
    scene('leaving it, ${platform.name}', (t, rig) async {
      final nav = _Nav();
      await t.pumpWidget(_app(nav, {'/pay': _pay, '/help': _free}, first: '/pay', platform: platform));
      await _live(t, 300);
      unawaited(nav.currentState!.pushNamed('/help'));
      await _live(t, 2500);
    });
  }

  for (final (name, busy, transition) in [('a busy main thread', 700, 500), ('a slow transition', 0, 2000)]) {
    scene('leaving it, $name', (t, rig) async {
      final nav = _Nav();
      await t.pumpWidget(_app(nav, {'/pay': _pay}, first: '/pay'));
      await _live(t, 300);
      unawaited(
        nav.currentState!.push(
          PageRouteBuilder<void>(
            settings: const RouteSettings(name: '/help'),
            transitionDuration: Duration(milliseconds: transition),
            pageBuilder: (_, _, _) => _free,
            transitionsBuilder: (_, a, _, c) => SlideTransition(
              position: Tween(begin: const Offset(1, 0), end: Offset.zero).animate(a),
              child: c,
            ),
          ),
        ),
      );
      sleep(Duration(milliseconds: busy));
      await _live(t, 3500);
    });
  }

  scene('swiping back to it', (t, rig) async {
    final nav = _Nav();
    await t.pumpWidget(_app(nav, {'/pay': _pay, '/help': _free}, first: '/pay'));
    unawaited(nav.currentState!.pushNamed('/help'));
    await _live(t, 2500);
    final g = await t.startGesture(const Offset(5, 300));
    for (var i = 0; i < 8; i++) {
      await g.moveBy(const Offset(20, 0));
      await _live(t, 60);
    }
    await g.up();
    await _live(t, 500);
  });

  scene('swiping back to a page with it inside', (t, rig) async {
    final nav = _Nav();
    await t.pumpWidget(_app(nav, {'/': _inner(_Nav(), first: '/pay'), '/help': _free}));
    unawaited(nav.currentState!.pushNamed('/help'));
    await _live(t, 2500);
    final g = await t.startGesture(const Offset(5, 300));
    for (var i = 0; i < 8; i++) {
      await g.moveBy(const Offset(20, 0));
      await _live(t, 60);
    }
    await g.up();
    await _live(t, 500);
  });

  scene('below a see-through page', (t, rig) async {
    final nav = _Nav();
    await t.pumpWidget(_app(nav, {'/': _free, '/pay': _pay}));
    await _live(t, 600);
    unawaited(nav.currentState!.pushNamed('/pay'));
    await _live(t, 800);
    unawaited(
      nav.currentState!.push(
        PageRouteBuilder<void>(
          settings: const RouteSettings(name: '/note'),
          opaque: false,
          pageBuilder: (_, _, _) => const Align(
            alignment: Alignment.topCenter,
            child: SizedBox(height: 100, child: _free),
          ),
        ),
      ),
    );
    await _live(t, 2000);
  });

  scene('back on a page with it inside', (t, rig) async {
    final nav = _Nav(), inner = _Nav();
    await t.pumpWidget(_app(nav, {'/': _inner(inner), '/help': _free}));
    await _live(t, 500);
    unawaited(inner.currentState!.pushNamed('/pay'));
    await _live(t, 800);
    unawaited(nav.currentState!.pushNamed('/help'));
    await _live(t, 2000);
    nav.currentState!.pop();
    await _live(t, 2500);
  });

  testWidgets('back on a page with a navigator inside: the screen is the one inside, of the tab to see', (t) async {
    late Rig rig;
    await t.runAsync(() async {
      rig = await Rig.create();
      await rig.start(config(rig.collector.url));
    });
    final nav = _Nav(), first = _Nav(), second = _Nav();
    await t.pumpWidget(
      _app(nav, {
        '/': IndexedStack(
          index: 1,
          children: [
            _inner(first),
            _inner(second, first: '/orders'),
          ],
        ),
        '/help': _free,
      }),
    );
    unawaited(second.currentState!.pushNamed('/order'));
    await t.pump(const Duration(seconds: 1));
    unawaited(first.currentState!.pushNamed('/hidden'));
    await t.pump(const Duration(seconds: 1));
    unawaited(nav.currentState!.pushNamed('/help'));
    await t.pump(const Duration(seconds: 1));
    nav.currentState!.pop();
    await t.pump(const Duration(seconds: 1));
    await t.runAsync(Ouo.flush);
    final screens = rig.collector.named('navigation').map((l) => l['url.path']).toList();
    await t.pumpWidget(const SizedBox());
    await t.runAsync(rig.stop);
    expect(screens.skip(screens.length - 2), ['/help', '/order']);
  });
}
