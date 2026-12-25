// ignore_for_file: deprecated_member_use
import 'dart:async';
import 'dart:convert';
import 'dart:ffi';
import 'dart:io';
import 'dart:math' show Random;
import 'dart:ui' as ui;

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:ouo11y_flutter/ouo11y_flutter.dart';
import 'package:webview_flutter/webview_flutter.dart';

/// The golden app of ../README.md: Home, Products, Cart, and one scenario per launch. What to do
/// comes from ../run.mjs: an environment variable on iOS, a file on Android.
late final Map<String, Object?> launch;
const _androidFiles = '/sdcard/Android/data/dev.ouo.golden/files';

String get _out => Platform.isAndroid ? _androidFiles : launch['out']! as String;
String get _proxy => launch['proxy']! as String;
String get _scenario => launch['scenario']! as String;
bool get _relaunch => launch['relaunch'] == true;

/// `Platform.environment` is empty on iOS.
String? _environment(String name) {
  final all = DynamicLibrary.process()
      .lookupFunction<Pointer<Pointer<Pointer<Uint8>>> Function(), Pointer<Pointer<Pointer<Uint8>>> Function()>('_NSGetEnviron')()
      .value;
  for (var i = 0; all[i] != nullptr; i++) {
    final bytes = <int>[];
    for (var j = 0; all[i][j] != 0; j++) {
      bytes.add(all[i][j]);
    }
    final entry = utf8.decode(bytes);
    if (entry.startsWith('$name=')) return entry.substring(name.length + 1);
  }
  return null;
}

void main() {
  final sinceInit = Stopwatch()..start();
  final raw = Platform.isAndroid ? File('$_androidFiles/launch.json').readAsStringSync() : _environment('GOLDEN') ?? '{}';
  launch = jsonDecode(raw) as Map<String, Object?>;
  Ouo.init(
    OuoConfig(
      endpoint: _proxy,
      projectId: 'demo',
      projectToken: launch['token']! as String,
      service: OuoService(name: 'conformance-flutter-${launch['run']}', version: _scenario, environment: 'conformance'),
      user: const OuoUser('golden-user'),
      // Below the smallest value there is: must be clamped to 60 s.
      session: const OuoSessionOptions(backgroundTimeout: Duration(seconds: 1)),
      tracing: OuoTracing(propagateTo: ['$_proxy/api'], sessionBaggage: true),
      replay: const OuoReplayOptions(enabled: true),
      debug: true,
    ),
  );
  runApp(const OuoRoot(child: Golden()));
  if (!_relaunch) unawaited(_play(sinceInit));
}

Future<void> _play(Stopwatch sinceInit) async {
  Future<void> at(int ms) => Future<void>.delayed(Duration(milliseconds: ms - sinceInit.elapsedMilliseconds));
  switch (_scenario) {
    case 'crash':
      await at(3000);
      _crash();
    case 'early-crash':
      await at(200);
      _crash();
    case 'hang':
      await at(1000);
      _open('/Cart');
      await at(3000);
      final block = Stopwatch()..start();
      while (block.elapsedMilliseconds < 3000) {}
    case 'kill':
      await at(500);
      _open('/Cart');
    case 'offline':
      await at(3000);
      Ouo.recordEvent('offline-step');
    case 'masking':
      // Everything moves all the time: scrolls, page transitions, both together, a dialog.
      await at(5000);
      final random = Random(1);
      while (sinceInit.elapsed < const Duration(seconds: 49)) {
        _open('/List');
        for (var i = 0; i < 4; i++) {
          await Future<void>.delayed(Duration(milliseconds: 100 + random.nextInt(500)));
          unawaited(
            _scroll.positions.last.animateTo(
              random.nextDouble() * 4000,
              duration: Duration(milliseconds: 100 + random.nextInt(900)),
              curve: Curves.easeInOut,
            ),
          );
        }
        await Future<void>.delayed(Duration(milliseconds: random.nextInt(700)));
        unawaited(
          showDialog<void>(
            context: _navigator.currentContext!,
            builder: (_) => const Dialog(child: _Kinds()),
          ),
        );
        await Future<void>.delayed(Duration(milliseconds: 100 + random.nextInt(500)));
        _navigator.currentState!
          ..pop()
          ..pop();
        await Future<void>.delayed(Duration(milliseconds: random.nextInt(500)));
      }
    case 'reject':
      await at(3000);
      Ouo.recordEvent('reject-warmup');
      await at(8000);
      Ouo.recordEvent('reject-step');
  }
}

/// A signal on iOS, an uncaught Java exception on Android (../template/MainActivity.kt).
void _crash() {
  final now = DateTime.now().millisecondsSinceEpoch;
  final noted = File('$_out/crash_at_$_scenario');
  if (Platform.isAndroid) {
    // The main thread may be busy with the first frame for a while: it notes the time itself.
    debugPrint('golden: $_scenario asked at $now');
    unawaited(const MethodChannel('golden').invokeMethod<void>('crash', noted.path));
  } else {
    noted.writeAsStringSync('$now', flush: true);
    DynamicLibrary.process().lookupFunction<Int32 Function(Int32), int Function(int)>('raise')(11);
  }
}

final _navigator = GlobalKey<NavigatorState>();
final _scroll = ScrollController();
void _open(String screen) => _navigator.currentState!.pushNamed(screen);

/// What the user asked for at the end of the journey, one after the other.
Future<void> _finish() async {
  Ouo.recordException(Exception('golden handled error'), stackTrace: StackTrace.current);
  final client = HttpClient();
  Future<void> get(String path) async => (await (await client.getUrl(Uri.parse('$_proxy$path'))).close()).drain<void>();
  await Ouo.withSpan('golden.checkout', (_) async {
    Ouo.log(OuoLogLevel.info, 'golden log line');
    await get('/api/cart');
  });
  await get('/api/status/500?golden=secret');
  Ouo.feedback('golden feedback', contact: 'qa@example.invalid', screenshot: true);
}

class Golden extends StatelessWidget {
  const Golden({super.key});
  @override
  Widget build(BuildContext context) => MaterialApp(
    debugShowCheckedModeBanner: false,
    navigatorKey: _navigator,
    navigatorObservers: [OuoNavigatorObserver()],
    initialRoute: '/Home',
    // Without this a first route of `/Home` is `/` and `/Home`, one on the other.
    onGenerateInitialRoutes: (name) => [_route(RouteSettings(name: name))],
    onGenerateRoute: _route,
  );

  static Route<void> _route(RouteSettings settings) => MaterialPageRoute(
    settings: settings,
    builder: (_) => Scaffold(
      body: SafeArea(
        child: settings.name == '/List'
            ? ListView.builder(controller: _scroll, itemBuilder: (_, _) => const _Kinds())
            : Column(
                children: [
                  const Pulse(),
                  ...switch (settings.name) {
                    '/Products' => [Box('product-1', onLongPress: () => _open('/Cart'))],
                    '/Cart' => [const Box('cart-items', height: 300), Box('finish', onTap: () => unawaited(_finish()))],
                    _ => const [Home()],
                  },
                ],
              ),
      ),
    ),
  );
}

/// A plain coloured box with a name and no text.
class Box extends StatelessWidget {
  const Box(this.name, {this.height = 80, this.onTap, this.onLongPress, super.key});
  final String name;
  final double height;
  final VoidCallback? onTap, onLongPress;
  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.all(12),
    child: Located(
      name,
      child: Semantics(
        identifier: name,
        button: true,
        child: GestureDetector(
          onTap: onTap ?? () {},
          onLongPress: onLongPress,
          child: Container(height: height, color: Colors.blueGrey),
        ),
      ),
    ),
  );
}

/// Writes where its child is on the screen, in physical pixels, for the driver of Android.
class Located extends StatefulWidget {
  const Located(this.name, {required this.child, super.key});
  final String name;
  final Widget child;
  @override
  State<Located> createState() => _LocatedState();
}

class _LocatedState extends State<Located> {
  static final _places = <String, List<int>>{};
  Timer? _timer;
  @override
  void initState() {
    super.initState();
    if (Platform.isAndroid) _timer = Timer.periodic(const Duration(milliseconds: 500), (_) => _write());
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  void _write() {
    final box = mounted ? context.findRenderObject() : null;
    if (box is! RenderBox || !box.hasSize || ModalRoute.of(context)?.isCurrent != true) return;
    final c = box.localToGlobal(box.size.center(Offset.zero)) * MediaQuery.devicePixelRatioOf(context);
    final place = [c.dx.round(), c.dy.round()];
    if (listEquals(_places[widget.name], place)) return;
    _places[widget.name] = place;
    File('$_out/places.json').writeAsStringSync(jsonEncode(_places));
  }

  @override
  Widget build(BuildContext context) => widget.child;
}

/// A row with a text, an input and an image in the colours the driver looks for.
class _Kinds extends StatelessWidget {
  const _Kinds();
  static final _image = _solid();
  static Future<Uint8List> _solid() async {
    final r = ui.PictureRecorder();
    Canvas(r).drawPaint(Paint()..color = const Color(0xff00ff00));
    return (await (await r.endRecording().toImage(64, 64)).toByteData(format: ui.ImageByteFormat.png))!.buffer.asUint8List();
  }

  @override
  Widget build(BuildContext context) => Column(
    mainAxisSize: MainAxisSize.min,
    children: [
      const Text(
        'TEXT TEXT',
        style: TextStyle(color: Color(0xffff00ff), fontSize: 40, fontWeight: FontWeight.w900),
      ),
      Row(
        children: [
          FutureBuilder(future: _image, builder: (_, s) => s.hasData ? Image.memory(s.data!, width: 64, height: 64) : const SizedBox(width: 64, height: 64)),
          Expanded(
            child: TextFormField(
              initialValue: 'INPUT',
              style: const TextStyle(color: Color(0xffff0000), fontSize: 40, fontWeight: FontWeight.w900),
            ),
          ),
        ],
      ),
    ],
  );
}

/// Changes in one step twice a second: something for replay to see.
class Pulse extends StatefulWidget {
  const Pulse({super.key});
  @override
  State<Pulse> createState() => _PulseState();
}

class _PulseState extends State<Pulse> {
  // Two colours in turn would look the same in two pictures a second apart, and the SDK keeps no
  // picture of a screen that did not change: a replay would end before the last one.
  static final _greys = [for (var v = 0x40; v < 0xd0; v += 0x18) Color.fromARGB(255, v, v, v)];
  int _count = 0;
  late final Timer _timer = Timer.periodic(const Duration(milliseconds: 500), (_) => setState(() => _count++));
  @override
  void initState() {
    super.initState();
    _timer;
  }

  @override
  void dispose() {
    _timer.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Container(width: 48, height: 48, color: _greys[_count % _greys.length]);
}

/// One of each kind that must be masked (C8.2), each in a colour nothing else has.
class Home extends StatefulWidget {
  const Home({super.key});
  @override
  State<Home> createState() => _HomeState();
}

class _HomeState extends State<Home> {
  final _input = TextEditingController(text: 'INPUT INPUT');
  late final _web = WebViewController()..loadHtmlString('<body style="background:#00f"></body>');
  Uint8List? _image;

  @override
  void initState() {
    super.initState();
    unawaited(_draw());
    Timer(const Duration(milliseconds: 300), Ouo.reportFullyDisplayed);
  }

  Future<void> _draw() async {
    final r = ui.PictureRecorder();
    Canvas(r).drawPaint(Paint()..color = const Color(0xff00ff00));
    final png = await (await r.endRecording().toImage(64, 64)).toByteData(format: ui.ImageByteFormat.png);
    if (mounted) setState(() => _image = png!.buffer.asUint8List());
  }

  @override
  Widget build(BuildContext context) => Column(
    children: [
      Box('open-products', onTap: () => _open('/Products')),
      const Text(
        'TEXT TEXT',
        style: TextStyle(color: Color(0xffff00ff), fontSize: 40, fontWeight: FontWeight.w900),
      ),
      TextField(
        controller: _input,
        style: const TextStyle(color: Color(0xffff0000), fontSize: 40, fontWeight: FontWeight.w900),
      ),
      if (_image case final i?) Image.memory(i, width: 64, height: 64),
      SizedBox(width: 120, height: 80, child: WebViewWidget(controller: _web)),
    ],
  );
}
