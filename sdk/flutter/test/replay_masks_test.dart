// ignore_for_file: deprecated_member_use
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter/cupertino.dart' show CupertinoPicker;
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:ouo11y_flutter/ouo11y_flutter.dart';
import 'package:ouo11y_flutter/src/replay/capture.dart';
import 'package:ouo11y_flutter/src/replay/masks.dart';
import 'package:ouo11y_flutter/src/replay/probe.dart';

/// The colour of everything secret in these tests. No pixel of a masked picture may lean to it.
const secret = Color(0xffff0000);
const red = TextStyle(color: secret, fontSize: 24);

/// A picture as replay takes it, and how many of its pixels are reddish before and after masking.
class Shot {
  Shot(this.before, this.after, this.black, this.total);
  final int before, after, black, total;
}

int _reddish(ByteData d) {
  var n = 0;
  for (var i = 0; i < d.lengthInBytes; i += 4) {
    final r = d.getUint8(i), g = d.getUint8(i + 1), b = d.getUint8(i + 2);
    if (r > g + 24 && r > b + 24) n++;
  }
  return n;
}

Future<Shot> shoot(WidgetTester tester, {OuoReplayOptions options = const OuoReplayOptions(), double scale = 0.7}) async {
  final root = tester.renderObject<RenderRepaintBoundary>(find.descendant(of: find.byType(OuoRoot), matching: find.byType(RepaintBoundary)).first);
  final element = tester.element(find.descendant(of: find.byType(OuoRoot), matching: find.byType(RepaintBoundary)).first);
  final masks = MaskFinder(options).find(element, root);
  return (await tester.runAsync(() async {
    final image = await root.toImage(pixelRatio: scale);
    final data = (await image.toByteData())!;
    final before = _reddish(data);
    paintMasks(data.buffer.asUint8List(), image.width, image.height, masks.rects, scale);
    var black = 0;
    for (var i = 0; i < data.lengthInBytes; i += 4) {
      if (data.getUint32(i) == 0x000000ff) black++;
    }
    final out = Shot(before, _reddish(data), black, image.width * image.height);
    image.dispose();
    return out;
  }))!;
}

class _Half extends CustomClipper<Rect> {
  @override
  Rect getClip(Size size) => Offset.zero & Size(size.width, size.height / 2);
  @override
  bool shouldReclip(_) => false;
}

class _Corner extends CustomClipper<Path> {
  @override
  Path getClip(Size size) => Path()
    ..lineTo(size.width, size.height)
    ..lineTo(0, size.height)
    ..close();
  @override
  bool shouldReclip(_) => false;
}

Widget app(Widget body) => OuoRoot(
  child: MaterialApp(
    debugShowCheckedModeBanner: false,
    theme: ThemeData(platform: TargetPlatform.iOS, colorScheme: const ColorScheme.light(), splashFactory: NoSplash.splashFactory),
    home: Scaffold(body: body),
  ),
);

void main() {
  late ui.Image image;
  setUpAll(() async {
    final r = ui.PictureRecorder();
    Canvas(r).drawPaint(Paint()..color = secret);
    image = await r.endRecording().toImage(20, 20);
  });

  /// [body] shows something red; masked, nothing of it is left.
  void masked(String name, Widget Function() body, {Future<void> Function(WidgetTester)? act}) => testWidgets('masked: $name', (tester) async {
    await tester.pumpWidget(app(body()));
    await tester.pump();
    await act?.call(tester);
    final s = await shoot(tester);
    expect(s.before, greaterThan(0), reason: 'the test must show the secret');
    expect(s.after, 0);
    expect(s.black, lessThan(s.total), reason: 'not the whole screen');
  });

  // A page with the secret, and one over it that hides only a part of it.
  for (final (name, over) in <(String, Widget Function(Widget))>[
    ('ClipPath', (c) => ClipPath(clipper: _Corner(), child: c)),
    ('ClipOval', (c) => ClipOval(child: c)),
    ('ClipRRect', (c) => ClipRRect(borderRadius: BorderRadius.circular(280), child: c)),
    ('ClipRSuperellipse', (c) => ClipRSuperellipse(borderRadius: BorderRadius.circular(280), child: c)),
    ('ClipRect with a clipper', (c) => ClipRect(clipper: _Half(), child: c)),
    ('rounded Material', (c) => Material(clipBehavior: Clip.antiAlias, borderRadius: BorderRadius.circular(280), type: MaterialType.transparency, child: c)),
    ('ColorFiltered', (c) => ColorFiltered(colorFilter: const ColorFilter.mode(Color(0x80ffffff), BlendMode.modulate), child: c)),
  ])
    masked(
      'below a page inside $name',
      () => const Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text('SECRET SECRET SECRET SECRET', style: red),
          Spacer(),
          Text('SECRET', style: red),
        ],
      ),
      act: (tester) async {
        Navigator.of(tester.element(find.byType(Column))).push(
          PageRouteBuilder<void>(
            opaque: false,
            transitionDuration: Duration.zero,
            pageBuilder: (_, _, _) => over(const Material(color: Colors.white, child: SizedBox.expand())),
          ),
        );
        await tester.pump();
        await tester.pump();
      },
    );
  masked(
    'OuoMask in a picker inside OuoUnmask',
    () => OuoUnmask(
      child: SizedBox(
        height: 200,
        child: ListWheelScrollView(
          itemExtent: 60,
          children: const [
            OuoMask(child: Text('SECRET', style: red)),
            Text('b'),
          ],
        ),
      ),
    ),
  );
  masked('text', () => const Text('SECRET', style: red));
  masked('one letter, and an icon stays', () => const Text('S', style: red));
  masked(
    'text in italics with a shadow',
    () => const Center(
      child: Text(
        'fjQ',
        style: TextStyle(
          color: secret,
          fontSize: 60,
          fontStyle: FontStyle.italic,
          shadows: [Shadow(color: secret, offset: Offset(12, 12), blurRadius: 6)],
        ),
      ),
    ),
  );
  masked(
    'spans and widgets inside text',
    () => const Text.rich(
      TextSpan(
        text: 'a ',
        style: red,
        children: [
          TextSpan(text: 'BIG', style: TextStyle(fontSize: 70)),
          WidgetSpan(child: Text('w', style: red)),
        ],
      ),
    ),
  );
  masked(
    'text that runs over its box',
    () => const SizedBox(
      width: 60,
      height: 10,
      child: Text('OVERFLOWING TEXT', softWrap: false, overflow: TextOverflow.visible, style: red),
    ),
  );
  masked('selectable text', () => const SelectableText('SECRET', style: red));
  masked(
    'an input',
    () => TextField(
      controller: TextEditingController(text: 'SECRET'),
      style: red,
    ),
  );
  masked('an image', () => RawImage(image: image, width: 80, height: 80));
  masked(
    'a decoration image',
    () => Container(
      width: 90,
      height: 90,
      decoration: BoxDecoration(
        image: DecorationImage(image: _Provider(image), fit: BoxFit.fill),
      ),
    ),
    act: (t) => t.pump(),
  );
  masked(
    'an Ink image',
    () => Ink(
      width: 90,
      height: 90,
      decoration: BoxDecoration(
        image: DecorationImage(image: _Provider(image), fit: BoxFit.fill),
      ),
    ),
    act: (t) => t.pump(),
  );
  masked('a painter that draws text', () => const CustomPaint(size: Size(200, 60), painter: _TextPainter()));
  masked('a painter that draws an image', () => CustomPaint(size: const Size(60, 60), painter: _ImagePainter(image)));
  masked('a painter with an image shader', () => CustomPaint(size: const Size(60, 60), painter: _ShaderPainter(image)));
  masked('a render object of its own', () => const _OwnLeaf());
  masked(
    'OuoMask over plain colour',
    () => const OuoMask(
      child: SizedBox(width: 80, height: 80, child: ColoredBox(color: secret)),
    ),
  );
  masked(
    'OuoMask with a child outside its box',
    () => const OuoMask(
      child: SizedBox(
        width: 40,
        height: 40,
        child: OverflowBox(
          maxWidth: 200,
          maxHeight: 200,
          child: SizedBox(width: 200, height: 200, child: ColoredBox(color: secret)),
        ),
      ),
    ),
  );
  masked(
    'OuoMask and a password inside OuoUnmask',
    () => OuoUnmask(
      child: Column(
        children: [
          const OuoMask(child: Text('SECRET', style: red)),
          TextField(
            obscureText: true,
            controller: TextEditingController(text: 'SECRET'),
            style: red,
          ),
        ],
      ),
    ),
  );
  masked(
    'turned, scaled, fitted',
    () => Column(
      children: [
        Transform.rotate(angle: 0.7, child: const Text('TURNED', style: red)),
        Transform.scale(scale: 2.2, child: const Text('LARGE', style: red)),
        const SizedBox(
          width: 300,
          height: 90,
          child: FittedBox(child: Text('FIT', style: red)),
        ),
        RotatedBox(quarterTurns: 1, child: const Text('SIDE', style: red)),
      ],
    ),
  );
  masked(
    'perspective',
    () => Center(
      child: Transform(
        transform: Matrix4.identity()
          ..setEntry(3, 2, 0.002)
          ..rotateY(0.6),
        alignment: Alignment.center,
        child: const Text('TILTED', style: red),
      ),
    ),
  );
  masked(
    'half transparent',
    () => const Opacity(
      opacity: 0.4,
      child: Text('FAINT', style: TextStyle(color: secret, fontSize: 60)),
    ),
  );
  masked(
    'blurred',
    () => ImageFiltered(
      imageFilter: ui.ImageFilter.blur(sigmaX: 3, sigmaY: 3),
      child: const Text(
        'BLURRED',
        style: TextStyle(color: secret, fontSize: 60, fontWeight: FontWeight.w900),
      ),
    ),
  );
  masked(
    'a wheel',
    () => SizedBox(
      height: 200,
      child: CupertinoPicker(
        itemExtent: 40,
        onSelectedItemChanged: (_) {},
        children: [for (var i = 0; i < 9; i++) Text('ITEM $i', style: red)],
      ),
    ),
  );
  masked(
    'a table, a wrap, slivers',
    () => CustomScrollView(
      slivers: [
        const SliverAppBar(pinned: true, title: Text('TITLE', style: red)),
        SliverToBoxAdapter(
          child: Table(
            children: const [
              TableRow(
                children: [
                  Text('CELL', style: red),
                  Text('CELL', style: red),
                ],
              ),
            ],
          ),
        ),
        SliverList.builder(itemCount: 50, itemBuilder: (_, i) => Text('ROW $i', style: red)),
      ],
    ),
  );
  masked(
    'a tooltip',
    () => Center(
      child: Tooltip(
        message: 'SECRET',
        textStyle: red,
        triggerMode: TooltipTriggerMode.tap,
        child: const ColoredBox(color: Colors.blue, child: SizedBox(width: 90, height: 90)),
      ),
    ),
    act: (t) async {
      await t.tap(find.byType(Tooltip));
      await t.pump();
      await t.pump(const Duration(milliseconds: 300));
    },
  );

  testWidgets('masked: every frame of a fling and of the pull past its end', (tester) async {
    await tester.pumpWidget(app(ListView.builder(itemCount: 60, itemBuilder: (_, i) => Text('ROW $i', style: red))));
    for (final by in const [Offset(0, -400), Offset(0, 700)]) {
      await tester.fling(find.byType(ListView), by, 2500);
      for (var i = 0; i < 12; i++) {
        await tester.pump(const Duration(milliseconds: 37));
        final s = await shoot(tester, scale: 0.5);
        expect(s.after, 0, reason: 'frame $i');
      }
    }
  });

  for (final platform in TargetPlatform.values.take(3)) {
    testWidgets('masked: every frame of a page transition (${platform.name})', (tester) async {
      final nav = GlobalKey<NavigatorState>();
      await tester.pumpWidget(
        OuoRoot(
          child: MaterialApp(
            debugShowCheckedModeBanner: false,
            navigatorKey: nav,
            theme: ThemeData(platform: platform),
            home: const Scaffold(
              body: Center(child: Text('FIRST', style: red)),
            ),
          ),
        ),
      );
      Future<int> run(String way) async {
        var dropped = 0;
        for (var i = 0; i < 14; i++) {
          try {
            final s = await shoot(tester, scale: 0.5);
            expect(s.after, 0, reason: '$way, frame $i');
          } on Unmaskable {
            dropped++;
          }
          await tester.pump(const Duration(milliseconds: 41));
        }
        await tester.pumpAndSettle();
        return dropped;
      }

      nav.currentState!.push(
        MaterialPageRoute<void>(
          builder: (_) => const Scaffold(body: Text('SECOND', style: red)),
        ),
      );
      await tester.pump();
      final there = await run('push');
      nav.currentState!.pop();
      await tester.pump();
      final back = await run('pop');
      debugPrint('${platform.name}: $there + $back of 28 frames dropped');
      expect((await shoot(tester)).after, 0, reason: 'usable again once it is over');
    });
  }

  testWidgets('masked: a dialog over a page, and the page does not black out the dialog', (tester) async {
    final nav = GlobalKey<NavigatorState>();
    await tester.pumpWidget(
      OuoRoot(
        child: MaterialApp(
          debugShowCheckedModeBanner: false,
          navigatorKey: nav,
          home: Scaffold(
            body: Column(children: [for (var i = 0; i < 14; i++) const Text('SECRET SECRET SECRET SECRET', style: red)]),
          ),
        ),
      ),
    );
    showDialog<void>(
      context: nav.currentContext!,
      builder: (_) => const AlertDialog(
        content: SizedBox(
          width: 200,
          height: 200,
          child: Align(
            alignment: Alignment.topLeft,
            child: Text('D', style: red),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    final s = await shoot(tester, scale: 1);
    expect(s.after, 0);
    final root = tester.renderObject<RenderRepaintBoundary>(find.descendant(of: find.byType(OuoRoot), matching: find.byType(RepaintBoundary)).first);
    final masks = MaskFinder(
      const OuoReplayOptions(),
    ).find(tester.element(find.descendant(of: find.byType(OuoRoot), matching: find.byType(RepaintBoundary)).first), root);
    final centre = tester.getCenter(find.byType(SizedBox).last);
    expect(masks.rects.any((r) => r.contains(centre + const Offset(60, 60))), isFalse, reason: 'the text below the dialog leaves no box on it');
  });

  testWidgets('shown: icons, plain painters, buttons, and what is unmasked', (tester) async {
    Future<Shot> of(Widget w, {OuoReplayOptions options = const OuoReplayOptions()}) async {
      await tester.pumpWidget(app(w));
      await tester.pump();
      return shoot(tester, options: options);
    }

    expect((await of(const Icon(Icons.home, color: secret, size: 80))).after, greaterThan(0));
    expect((await of(const CustomPaint(size: Size(80, 80), painter: _LinePainter()))).after, greaterThan(0));
    expect((await of(const Card(color: secret, child: SizedBox(width: 90, height: 90)))).after, greaterThan(0));
    expect((await of(const OuoUnmask(child: Text('PUBLIC', style: red)))).after, greaterThan(0));
    expect((await of(const Text('PUBLIC', style: red), options: const OuoReplayOptions(maskText: false))).after, greaterThan(0));
    expect((await of(RawImage(image: image, width: 80, height: 80), options: const OuoReplayOptions(maskImages: false))).after, greaterThan(0));
    expect(
      (await of(
        TextField(
          obscureText: true,
          controller: TextEditingController(text: 'SECRET'),
          style: red,
        ),
        options: const OuoReplayOptions(maskText: false, maskInputs: false),
      )).after,
      0,
      reason: 'a password is masked whatever the options say',
    );
    expect((await of(const Offstage(child: Text('HIDDEN', style: red)))).black, 0);
  });

  testWidgets('no picture while the pixels are not where the tree says', (tester) async {
    final snap = SnapshotController(allowSnapshotting: true);
    await tester.pumpWidget(
      app(
        SnapshotWidget(
          controller: snap,
          child: const Text('SECRET', style: red),
        ),
      ),
    );
    expect(() => shoot(tester), throwsA(isA<Unmaskable>()));
    await tester.pumpWidget(app(SnapshotWidget(controller: snap, child: const SizedBox(width: 9, height: 9))));
    await shoot(tester);
    await tester.pumpWidget(
      app(
        ImageFiltered(
          imageFilter: ui.ImageFilter.matrix(Matrix4.translationValues(90, 90, 0).storage),
          child: const Text('SECRET', style: red),
        ),
      ),
    );
    expect(() => shoot(tester), throwsA(isA<Unmaskable>()));
    await tester.pumpWidget(
      app(
        Transform(
          transform: Matrix4.identity()..setEntry(3, 1, 0.5),
          child: const SizedBox(height: 300, child: Text('SECRET', style: red)),
        ),
      ),
    );
    await shoot(tester).then((s) => expect(s.after, 0), onError: (Object e) => expect(e, isA<Unmaskable>()));
  });

  testWidgets('a magnifier is masked whole', (tester) async {
    await tester.pumpWidget(
      app(
        Stack(
          children: [
            const Text('SECRET', style: red),
            const Positioned(
              left: 0,
              top: 60,
              child: RawMagnifier(size: Size(120, 60), focalPointOffset: Offset(0, -80), magnificationScale: 1.5),
            ),
          ],
        ),
      ),
    );
    final s = await shoot(tester);
    expect(s.after, 0);
  });

  testWidgets('a painter that fills its clip bounds ends', (tester) async {
    final p = _Grid();
    expect(PaintProbe().painter(p, const Size(200, 200)), isFalse);
    expect(p.steps, lessThan(200));
  });

  testWidgets('sensitive places: inputs and OuoMask, not text', (tester) async {
    await tester.pumpWidget(
      app(
        const Column(
          children: [
            Text('a', style: red),
            TextField(),
            OuoMask(
              child: SizedBox(width: 50, height: 50, child: ColoredBox(color: secret)),
            ),
          ],
        ),
      ),
    );
    final boundary = find.descendant(of: find.byType(OuoRoot), matching: find.byType(RepaintBoundary)).first;
    final m = MaskFinder(const OuoReplayOptions()).find(tester.element(boundary), tester.renderObject(boundary));
    bool at(Finder f) => m.sensitive.any((r) => r.contains(tester.getCenter(f)));
    expect((at(find.byType(EditableText)), at(find.byType(OuoMask)), at(find.text('a'))), (true, true, false));
  });

  testWidgets('the DEBUG banner of an app under development does not black it out', (tester) async {
    await tester.pumpWidget(
      const OuoRoot(
        child: MaterialApp(
          home: Scaffold(body: Text('SECRET', style: red)),
        ),
      ),
    );
    final s = await shoot(tester);
    expect(s.black, inExclusiveRange(0, s.total ~/ 4));
  });

  testWidgets('cost of a walk', (tester) async {
    await tester.pumpWidget(
      app(
        SingleChildScrollView(
          child: Column(
            children: [for (var i = 0; i < 400; i++) ListTile(leading: const Icon(Icons.home), title: Text('ROW $i'), subtitle: const Text('more'))],
          ),
        ),
      ),
    );
    final boundary = find.descendant(of: find.byType(OuoRoot), matching: find.byType(RepaintBoundary)).first;
    final finder = MaskFinder(const OuoReplayOptions());
    final element = tester.element(boundary);
    final ro = tester.renderObject<RenderRepaintBoundary>(boundary);
    finder.find(element, ro);
    final t = Stopwatch()..start();
    for (var i = 0; i < 20; i++) {
      finder.find(element, ro);
    }
    debugPrint('walk: ${t.elapsedMicroseconds / 20} us for ${tester.allElements.length} elements (debug, JIT)');
  });
}

class _Provider extends ImageProvider<_Provider> {
  const _Provider(this.image);
  final ui.Image image;
  @override
  Future<_Provider> obtainKey(ImageConfiguration configuration) => Future.value(this);
  @override
  ImageStreamCompleter loadImage(_Provider key, ImageDecoderCallback decode) => OneFrameImageStreamCompleter(Future.value(ImageInfo(image: image.clone())));
}

class _TextPainter extends CustomPainter {
  const _TextPainter();
  @override
  void paint(Canvas canvas, Size size) => (TextPainter(
    text: const TextSpan(text: 'SECRET', style: red),
    textDirection: TextDirection.ltr,
  )..layout()).paint(canvas, Offset.zero);
  @override
  bool shouldRepaint(_) => false;
}

class _ImagePainter extends CustomPainter {
  const _ImagePainter(this.image);
  final ui.Image image;
  @override
  void paint(Canvas canvas, Size size) => canvas.drawImage(image, Offset.zero, Paint());
  @override
  bool shouldRepaint(_) => false;
}

class _ShaderPainter extends CustomPainter {
  const _ShaderPainter(this.image);
  final ui.Image image;
  @override
  void paint(Canvas canvas, Size size) =>
      canvas.drawRect(Offset.zero & size, Paint()..shader = ImageShader(image, TileMode.repeated, TileMode.repeated, Matrix4.identity().storage));
  @override
  bool shouldRepaint(_) => false;
}

class _LinePainter extends CustomPainter {
  const _LinePainter();
  @override
  void paint(Canvas canvas, Size size) => canvas.drawLine(
    Offset.zero,
    size.bottomRight(Offset.zero),
    Paint()
      ..color = secret
      ..strokeWidth = 9,
  );
  @override
  bool shouldRepaint(_) => false;
}

class _OwnLeaf extends LeafRenderObjectWidget {
  const _OwnLeaf();
  @override
  RenderObject createRenderObject(BuildContext context) => _RenderOwn();
}

class _RenderOwn extends RenderBox {
  @override
  void performLayout() => size = constraints.constrain(const Size(70, 70));
  @override
  void paint(PaintingContext context, Offset offset) => context.canvas.drawRect(offset & size, Paint()..color = secret);
}

class _Grid extends CustomPainter {
  int steps = 0;
  @override
  void paint(Canvas canvas, Size size) {
    final b = canvas.getLocalClipBounds();
    for (var x = b.left; x < b.right && steps < 100000; x += 20, steps++) {
      canvas.drawLine(Offset(x, b.top), Offset(x, b.bottom), Paint());
    }
  }

  @override
  bool shouldRepaint(_) => false;
}
