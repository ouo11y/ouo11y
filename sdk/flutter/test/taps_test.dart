// ignore_for_file: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:ouo11y_flutter/ouo11y_flutter.dart';
import 'package:ouo11y_flutter/src/core/taps.dart';
import 'package:ouo11y_flutter/src/engine.dart';
import 'package:ouo11y_flutter/src/widgets/widgets.dart';

import 'support.dart';

class _Pointers implements OuoEngine {
  _Pointers(this.seen);
  final List<Element?> seen;
  @override
  void pointer(PointerEvent event, Element? root) => seen.add(root);
  @override
  dynamic noSuchMethod(Invocation invocation) => null;
}

void main() {
  test('gestures', () {
    expect(gestureOf(100, const Offset(2, 2)), OuoGesture.tap);
    expect(gestureOf(600, Offset.zero), OuoGesture.longPress);
    expect(gestureOf(900, const Offset(0, 30)), OuoGesture.swipe);
  });

  test('frustration: four taps in a second on one control, or an error within two', () {
    final clock = FakeClock();
    final got = <(Object?, Object?, Object?)>[];
    final f = Frustration(clock, (a, at) => got.add((a['ouo.user_action.frustration.type'], a['ouo.user_action.frustration.click_count'], a['ouo.ui.target'])));
    final a = Object(), b = Object();
    void taps(Object on, int n, int everyMs) {
      for (var i = 0; i < n; i++) {
        f.tap(on, {'ouo.ui.target': identical(on, a) ? 'a' : 'b'}, clock.now());
        clock.advance(Duration(milliseconds: everyMs));
      }
    }

    taps(a, 3, 100);
    taps(b, 3, 100);
    taps(a, 6, 400);
    clock.advance(const Duration(seconds: 2));
    expect(got, isEmpty);
    taps(a, 5, 150);
    clock.advance(const Duration(seconds: 2));
    expect(got, [('rage', 5, 'a')]);
    got.clear();
    taps(a, 4, 50);
    taps(b, 1, 50);
    f
      ..error()
      ..error();
    expect(got, [('rage', 4, 'a'), ('error', null, 'b')]);
    clock.advance(const Duration(seconds: 3));
    f.error();
    taps(a, 4, 10);
    f.stop();
    clock.advance(const Duration(seconds: 3));
    f.error();
    expect(got, hasLength(2));
  });

  Future<Touched> touch(WidgetTester tester, Widget child, Finder at) async {
    await tester.pumpWidget(
      OuoRoot(
        child: MaterialApp(home: Scaffold(body: child)),
      ),
    );
    return touchedWidget(tester.element(find.byType(OuoRoot)), tester.getCenter(at), tester.view.viewId);
  }

  testWidgets('labels: tag, key, semantics; never the text shown', (tester) async {
    final t = await touch(
      tester,
      OuoTag(
        'checkout',
        child: ElevatedButton(key: const ValueKey('pay'), onPressed: () {}, child: const Text('Pay 4111')),
      ),
      find.text('Pay 4111'),
    );
    expect((t.label, t.path, t.viewType), ('pay', 'pay > checkout', 'button'));
    final s = await touch(
      tester,
      Semantics(
        label: 'Close',
        button: true,
        child: const SizedBox(width: 50, height: 50, child: ColoredBox(color: Colors.red)),
      ),
      find.byType(ColoredBox).last,
    );
    expect((s.label, s.viewType), ('Close', 'button'));
    final none = await touch(tester, const Center(child: Text('Mona Hassan')), find.text('Mona Hassan'));
    expect((none.label, none.path, none.viewType), (null, null, 'View'));
  });

  testWidgets('kinds of control', (tester) async {
    final kinds = <String, Widget>{
      'button': IconButton(onPressed: () {}, icon: const Icon(Icons.add)),
      'switch': Switch(value: true, onChanged: (_) {}),
      'checkbox': Checkbox(value: true, onChanged: (_) {}),
      'textfield': const TextField(),
    };
    for (final e in kinds.entries) {
      final t = await touch(tester, Center(child: e.value), find.byWidget(e.value));
      expect(t.viewType, e.key);
    }
  });

  testWidgets('through transforms, scrolling lists and overlay portals', (tester) async {
    final portal = OverlayPortalController();
    await tester.pumpWidget(
      OuoRoot(
        child: MaterialApp(
          home: Material(
            child: Column(
              children: [
                Transform.translate(
                  offset: const Offset(40, 10),
                  child: const SizedBox(
                    key: ValueKey('moved'),
                    width: 60,
                    height: 60,
                    child: ColoredBox(color: Colors.blue),
                  ),
                ),
                Expanded(
                  child: ListView.builder(
                    itemBuilder: (_, i) => ListTile(key: ValueKey('row$i'), title: const Text('x'), onTap: () {}),
                  ),
                ),
                OuoTag(
                  'menu',
                  child: OverlayPortal(
                    controller: portal,
                    overlayChildBuilder: (_) => const Positioned(
                      left: 300,
                      top: 300,
                      child: SizedBox(
                        width: 90,
                        height: 90,
                        child: ColoredBox(key: ValueKey('item'), color: Colors.green),
                      ),
                    ),
                    child: const SizedBox(),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
    portal.show();
    await tester.pump();
    final root = tester.element(find.byType(OuoRoot));
    Touched at(Finder f) => touchedWidget(root, tester.getCenter(f), tester.view.viewId);
    expect(at(find.byKey(const ValueKey('moved'))).label, 'moved');
    expect(at(find.byKey(const ValueKey('row2'))).label, 'row2');
    expect(at(find.byKey(const ValueKey('item'))).path, 'item > menu');
  });

  testWidgets('inside OuoMask nothing tells which control it was', (tester) async {
    final pad = OuoTag(
      'pin-pad',
      child: OuoMask(
        child: Column(
          children: [TextButton(key: const ValueKey('pin-4'), onPressed: () {}, child: const Text('4'))],
        ),
      ),
    );
    final t = await touch(tester, pad, find.byKey(const ValueKey('pin-4')));
    expect((t.label, t.path, t.viewType, t.target), ('pin-pad', null, 'button', null));
  });

  testWidgets('OuoRoot replaced while a finger is down, and two roots', (tester) async {
    final seen = <Element?>[];
    Ouo.engine = _Pointers(seen);
    addTearDown(() => Ouo.engine = null);
    await tester.pumpWidget(OuoRoot(key: UniqueKey(), child: const SizedBox.expand()));
    final g = await tester.startGesture(const Offset(10, 10));
    await tester.pumpWidget(OuoRoot(key: UniqueKey(), child: const SizedBox.expand()));
    await g.up();
    expect(tester.takeException(), isNull);
    expect((seen.first == null, seen.last == null), (false, true));
    Widget two(bool both) => Directionality(
      textDirection: TextDirection.ltr,
      child: Column(
        children: [
          const OuoRoot(key: Key('a'), child: SizedBox()),
          if (both) const OuoRoot(key: Key('b'), child: SizedBox()),
        ],
      ),
    );
    await tester.pumpWidget(two(true));
    await tester.pumpWidget(two(false));
    expect(OuoRootState.current, same(tester.state(find.byKey(const Key('a')))));
  });

  testWidgets('a touch with no target', (tester) async {
    await tester.pumpWidget(const OuoRoot(child: SizedBox()));
    expect(touchedWidget(tester.element(find.byType(OuoRoot)), const Offset(-50, -50), tester.view.viewId).viewType, 'View');
    expect(const PointerDownEvent().down, isTrue);
  });
}
