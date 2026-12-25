// ignore_for_file: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:ouo11y_flutter/ouo11y_flutter.dart';
import 'package:ouo11y_flutter/src/engine.dart';

/// Keeps what the widgets report.
class _Engine implements OuoEngine {
  final screens = <String>[];
  @override
  void trackNavigation(String path, Attributes? attributes) => screens.add(path);
  @override
  dynamic noSuchMethod(Invocation invocation) => null;
}

void main() {
  late _Engine engine;
  setUp(() => Ouo.engine = engine = _Engine());
  tearDown(() => Ouo.engine = null);

  testWidgets('screens: push, pop, replace, dialogs, names', (tester) async {
    final key = GlobalKey<NavigatorState>();
    PageRoute<void> page(String? name) => MaterialPageRoute(
      settings: RouteSettings(name: name),
      builder: (_) => const SizedBox(),
    );
    await tester.pumpWidget(MaterialApp(navigatorKey: key, navigatorObservers: [OuoNavigatorObserver()], home: const SizedBox()));
    key.currentState!.push(page('/cart'));
    await tester.pumpAndSettle();
    showDialog<void>(
      context: key.currentContext!,
      routeSettings: const RouteSettings(name: 'dialog'),
      builder: (_) => const SizedBox(),
    );
    await tester.pumpAndSettle();
    key.currentState!.pop();
    await tester.pumpAndSettle();
    key.currentState!.pushReplacement(page('/pay'));
    await tester.pumpAndSettle();
    key.currentState!.push(page(null));
    await tester.pumpAndSettle();
    key.currentState!.popUntil((r) => r.isFirst);
    await tester.pumpAndSettle();
    expect(engine.screens, ['/', '/cart', '/cart', '/pay', '/pay', '/']);
  });

  testWidgets('Navigator 2 pages, and a name callback that throws', (tester) async {
    Widget app(List<String> pages, String? Function(Route<dynamic>)? nameOf) => Directionality(
      textDirection: TextDirection.ltr,
      child: Navigator(
        observers: [OuoNavigatorObserver(nameOf: nameOf)],
        pages: [for (final p in pages) MaterialPage(key: ValueKey(p), name: p, child: const SizedBox())],
        onDidRemovePage: (_) {},
      ),
    );
    await tester.pumpWidget(MediaQuery(data: const MediaQueryData(), child: app(['/a'], null)));
    await tester.pumpWidget(MediaQuery(data: const MediaQueryData(), child: app(['/a', '/a/:id'], null)));
    await tester.pumpAndSettle();
    await tester.pumpWidget(MediaQuery(data: const MediaQueryData(), child: app(['/b'], null)));
    await tester.pumpAndSettle();
    expect(engine.screens, ['/a', '/a/:id', '/b']);
    await tester.pumpWidget(const SizedBox());
    await tester.pumpWidget(MediaQuery(data: const MediaQueryData(), child: app(['/c'], (_) => throw StateError('app'))));
    expect(tester.takeException(), isNull);
  });

  testWidgets('OuoRoot changes nothing in the size or the look of the app', (tester) async {
    await tester.pumpWidget(
      const OuoRoot(
        child: Center(child: SizedBox(key: Key('x'), width: 10, height: 20)),
      ),
    );
    expect(tester.getSize(find.byKey(const Key('x'))), const Size(10, 20));
    expect(tester.getCenter(find.byKey(const Key('x'))), const Offset(400, 300));
  });
}
