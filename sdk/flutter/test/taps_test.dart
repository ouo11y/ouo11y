// ignore_for_file: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:ouo11y_flutter/ouo11y_flutter.dart';
import 'package:ouo11y_flutter/src/core/taps.dart';

void main() {
  test('gestures', () {
    expect(gestureOf(100, const Offset(2, 2)), OuoGesture.tap);
    expect(gestureOf(600, Offset.zero), OuoGesture.longPress);
    expect(gestureOf(900, const Offset(0, 30)), OuoGesture.swipe);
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
    expect(t, (label: 'pay', path: 'pay > checkout', viewType: 'button'));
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
    expect(none, (label: null, path: null, viewType: 'View'));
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

  testWidgets('a touch with no target', (tester) async {
    await tester.pumpWidget(const OuoRoot(child: SizedBox()));
    expect(touchedWidget(tester.element(find.byType(OuoRoot)), const Offset(-50, -50), tester.view.viewId).viewType, 'View');
    expect(const PointerDownEvent().down, isTrue);
  });
}
