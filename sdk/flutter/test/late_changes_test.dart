// ignore_for_file: deprecated_member_use
import 'dart:ui' as ui;

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/scheduler.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:ouo11y_flutter/ouo11y_flutter.dart';
import 'package:ouo11y_flutter/src/core/guard.dart';
import 'package:ouo11y_flutter/src/core/util.dart';
import 'package:ouo11y_flutter/src/replay/capture.dart';

/// App code that runs after the paint and before the picture, in the same frame: a `dispose`, or a
/// frame callback older than the SDK's. The picture shows what was painted; so must the masks.
const _red = TextStyle(color: Color(0xffff0000), fontSize: 24);

/// Every look at it is 10 s later: a picture is due in every frame.
class _Fast extends Clock {
  int _us = 0;
  @override
  int elapsedUs() => _us += 10000000;
}

class _Late {
  final scroll = ScrollController();
  final fade = AnimationController(vsync: const TestVSync(), value: 1, duration: const Duration(seconds: 1));
  final outside = GlobalKey();
  final inner = GlobalKey<_SwitchState>(), outer = GlobalKey<_SwitchState>();
}

class _Switch extends StatefulWidget {
  const _Switch(this.before, this.after, {super.key});
  final Widget before, after;
  @override
  State<_Switch> createState() => _SwitchState();
}

class _SwitchState extends State<_Switch> {
  bool _on = false;
  void flip() => setState(() => _on = true);
  @override
  Widget build(BuildContext context) => _on ? widget.after : widget.before;
}

class _OnDispose extends StatefulWidget {
  const _OnDispose(this.run);
  final VoidCallback run;
  @override
  State<_OnDispose> createState() => _OnDisposeState();
}

class _OnDisposeState extends State<_OnDispose> {
  @override
  void dispose() {
    widget.run();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => const SizedBox(width: 10, height: 10);
}

class _Painter extends CustomPainter {
  const _Painter(this.run);
  final VoidCallback run;
  @override
  void paint(Canvas canvas, Size size) {
    run();
    canvas.drawRect(Offset.zero & size, Paint());
  }

  @override
  bool shouldRepaint(_) => false;
}

int _reddish(Uint8List d) {
  var n = 0;
  for (var i = 0; i < d.length; i += 4) {
    if (d[i] > d[i + 1] + 24 && d[i] > d[i + 2] + 24) n++;
  }
  return n;
}

typedef _Run = ({List<int> red, List<String> dropped, List<Uint8List> screens, List<String> errors});

void main() {
  void Function()? callback;
  // Before the first `Capturer` registers its own.
  setUpAll(
    () => SchedulerBinding.instance.addPersistentFrameCallback((_) {
      final run = callback;
      callback = null;
      run?.call();
    }),
  );

  Future<_Run> play(WidgetTester t, void Function(_Late) change, {required bool inDispose, bool record = true, bool mask = true}) async {
    final l = _Late();
    final red = <int>[], dropped = <String>[], screens = <Uint8List>[], errors = <String>[];
    final gone = GlobalKey<_SwitchState>();
    final kept = GlobalKey();
    final secret = Text('KEPT', key: kept, style: _red);
    final onError = FlutterError.onError;
    FlutterError.onError = (d) => errors.add('${d.exception}');
    await t.pumpWidget(
      RepaintBoundary(
        key: l.outside,
        child: Padding(
          // The root need not be at the corner of the screen.
          padding: const EdgeInsets.all(7),
          child: OuoRoot(
            child: MaterialApp(
              debugShowCheckedModeBanner: false,
              home: Scaffold(
                backgroundColor: Colors.white,
                body: Column(
                  children: [
                    _Switch(_OnDispose(() => inDispose ? change(l) : null), const SizedBox(width: 10, height: 10), key: gone),
                    FadeTransition(
                      opacity: l.fade,
                      child: const Text('FADES', style: _red),
                    ),
                    SizedBox(
                      height: 60,
                      child: LayoutBuilder(builder: (_, _) => _Switch(secret, const SizedBox(), key: l.inner)),
                    ),
                    _Switch(const SizedBox(), secret, key: l.outer),
                    Expanded(
                      child: SingleChildScrollView(
                        controller: l.scroll,
                        child: const SizedBox(
                          height: 5000,
                          child: Align(
                            alignment: Alignment(0, -.95),
                            child: Text('SCROLLS', style: _red),
                          ),
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
    final capturer = Capturer(
      options: OuoReplayOptions(enabled: true, maskText: mask),
      clock: _Fast(),
      guard: Guard(),
      android: false,
      onDropped: dropped.add,
      onPicture: (p, _, _) async => red.add(_reddish(p.pixels)),
    );
    if (record) capturer.start();
    for (var i = 0; i < 6; i++) {
      if (i == 2) {
        gone.currentState!.flip();
        if (!inDispose) callback = () => change(l);
      }
      t.binding.scheduleFrame();
      await t.pump(const Duration(milliseconds: 16));
      await t.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 15)));
      screens.add(
        (await t.runAsync(() async {
          final image = await (t.binding.renderViews.first.debugLayer! as OffsetLayer).toImage(const Offset(0, 0) & t.view.physicalSize);
          return (await image.toByteData())!.buffer.asUint8List();
        }))!,
      );
    }
    capturer.stop();
    FlutterError.onError = onError;
    await t.pumpWidget(const SizedBox());
    l.fade.dispose();
    return (red: red, dropped: dropped, screens: screens, errors: errors);
  }

  void jumpAndShoot(_Late l) {
    l.scroll.jumpTo(100);
    // Another SDK, or the app, takes its own picture of a layer above: the frame goes through again.
    (l.outside.currentContext!.findRenderObject()! as RenderRepaintBoundary).toImage().then((ui.Image i) => i.dispose());
  }

  for (final (name, change, dispose) in <(String, void Function(_Late), bool?)>[
    ('a fade to nothing', (l) => l.fade.value = 0, null),
    ('a jump of a scroll view', (l) => l.scroll.jumpTo(100), null),
    ('a jump, and a screenshot of the whole app', jumpAndShoot, false),
    (
      'a widget with a key leaves a LayoutBuilder',
      (l) {
        l.inner.currentState!.flip();
        l.outer.currentState!.flip();
      },
      false,
    ),
  ])
    for (final inDispose in dispose == null ? [true, false] : [dispose])
      testWidgets('after the paint, in ${inDispose ? 'a dispose' : 'a frame callback'}: $name', (t) async {
        final r = await play(t, change, inDispose: inDispose);
        expect(r.red, hasLength(6));
        expect(r.red, everyElement(0));
        expect(r.dropped, isEmpty);
        final shown = await play(t, change, inDispose: inDispose, mask: false);
        expect(shown.red, everyElement(greaterThan(0)), reason: 'the test must show the secret');
        // The app draws and throws the same without the SDK.
        final without = await play(t, change, inDispose: inDispose, record: false);
        expect(r.errors, without.errors);
        for (var i = 0; i < 6; i++) {
          expect(listEquals(r.screens[i], without.screens[i]), isTrue, reason: 'the screen of the app, frame $i');
        }
      });

  testWidgets('a painter that takes a screenshot of the app: the masks are looked for once', (t) async {
    final outside = GlobalKey();
    final pictures = <int>[];
    var asked = 0;
    await t.pumpWidget(
      RepaintBoundary(
        key: outside,
        child: OuoRoot(
          child: Directionality(
            textDirection: TextDirection.ltr,
            child: Column(
              children: [
                const Text('SECRET', style: _red),
                CustomPaint(
                  size: const Size(50, 50),
                  painter: _Painter(() {
                    // Stops by itself, so that a fault here fails the test and not the process.
                    if (++asked > 50) return;
                    final layer = outside.currentContext!.findRenderObject()!.debugLayer as OffsetLayer?;
                    layer?.toImage(const Rect.fromLTWH(0, 0, 50, 50)).then((i) => i.dispose());
                  }),
                ),
              ],
            ),
          ),
        ),
      ),
    );
    final c = Capturer(
      options: const OuoReplayOptions(enabled: true),
      clock: _Fast(),
      guard: Guard(),
      android: false,
      onDropped: (_) {},
      onPicture: (p, _, _) async => pictures.add(_reddish(p.pixels)),
    )..start();
    asked = 0;
    t.binding.scheduleFrame();
    await t.pump(const Duration(milliseconds: 16));
    await t.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 30)));
    expect(pictures, [0]);
    expect(asked, 1);
    c.stop();
  });

  testWidgets('a root that is not in the frame: no picture, and no frames asked for', (t) async {
    final pictures = <int>[];
    Widget screen(double opacity) => Opacity(
      opacity: opacity,
      child: const OuoRoot(child: SizedBox.expand()),
    );
    await t.pumpWidget(screen(0));
    final c = Capturer(
      options: const OuoReplayOptions(enabled: true),
      clock: _Fast(),
      guard: Guard(),
      android: false,
      onDropped: (_) {},
      onPicture: (p, _, _) async => pictures.add(p.width),
    )..start();
    await t.pump(const Duration(milliseconds: 10));
    await t.pump(const Duration(milliseconds: 10));
    expect((pictures.length, t.binding.hasScheduledFrame), (0, false));
    await t.pumpWidget(screen(1));
    await t.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 30)));
    expect(pictures, hasLength(1));
    c.stop();
  });
}
