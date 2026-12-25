// ignore_for_file: deprecated_member_use
import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:ui';

import 'package:flutter/material.dart';

import 'sdk.dart';

/// The app of ../bench.mjs. It is built twice, with sdk_on.dart and with sdk_off.dart as sdk.dart.
const _seconds = 8;
late final Map<String, Object?> launch;

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  final files = File('/proc/self/cmdline').readAsStringSync().split('\u0000').first;
  final dir = '/sdcard/Android/data/$files/files';
  launch = jsonDecode(File('$dir/launch.json').readAsStringSync()) as Map<String, Object?>;
  final init = Stopwatch()..start();
  startSdk(launch);
  init.stop();
  runApp(wrap(const Bench()));
  if (launch['soak'] == true) unawaited(_soak());
  if (launch['scroll'] == true) unawaited(_measure(dir, init.elapsedMicroseconds));
}

final _scroll = ScrollController();
final _navigator = GlobalKey<NavigatorState>();

/// Scrolls until it is killed, with a request, an error and a screen change in every round.
Future<void> _soak() async {
  await Future<void>.delayed(const Duration(seconds: 3));
  for (var i = 0; ; i++) {
    await _scroll.animateTo(i.isEven ? 3000 : 0, duration: const Duration(seconds: 1), curve: Curves.easeInOut);
    try {
      await (await (await HttpClient().getUrl(Uri.parse('${launch['endpoint']}/api/$i'))).close()).drain<void>();
    } on Object catch (_) {}
    unawaited(Future<void>.error(StateError('soak ${i % 50}')));
    unawaited(_navigator.currentState!.push(MaterialPageRoute<void>(settings: const RouteSettings(name: '/detail'), builder: (_) => const Scaffold(body: Text('Detail')))));
    await Future<void>.delayed(const Duration(seconds: 1));
    _navigator.currentState!.pop();
    await Future<void>.delayed(const Duration(milliseconds: 500));
  }
}

Future<void> _measure(String dir, int initMicros) async {
  await Future<void>.delayed(const Duration(seconds: 3));
  final frames = <FrameTiming>[];
  void collect(List<FrameTiming> t) => frames.addAll(t);
  WidgetsBinding.instance.addTimingsCallback(collect);
  final rss = <int>[];
  for (var i = 0; i < _seconds; i++) {
    final down = i.isEven;
    await _scroll.animateTo(down ? 3000 : 0, duration: const Duration(seconds: 1), curve: Curves.easeInOut);
    rss.add(ProcessInfo.currentRss);
  }
  await Future<void>.delayed(const Duration(milliseconds: 1500));
  WidgetsBinding.instance.removeTimingsCallback(collect);
  List<int> sorted(Duration Function(FrameTiming) of) => [for (final f in frames) of(f).inMicroseconds]..sort();
  File('$dir/result.json').writeAsStringSync(
    jsonEncode({
      'init_us': initMicros,
      'build_us': sorted((f) => f.buildDuration),
      'raster_us': sorted((f) => f.rasterDuration),
      'rss': rss.last,
    }),
  );
}

class Bench extends StatelessWidget {
  const Bench({super.key});
  @override
  Widget build(BuildContext context) => MaterialApp(
    navigatorKey: _navigator,
    navigatorObservers: observers(),
    home: Scaffold(
      appBar: AppBar(title: const Text('Bench')),
      body: ListView.builder(
        controller: _scroll,
        itemCount: 400,
        itemBuilder: (_, i) => Card(
          key: ValueKey('card-$i'),
          child: ListTile(
            leading: CircleAvatar(child: Text('$i')),
            title: Text('Product number $i with a longer name'),
            subtitle: Text('Some words about product $i, enough of them to need a second line on a phone.'),
            trailing: Column(mainAxisSize: MainAxisSize.min, children: [const Icon(Icons.shopping_cart), Text('${i * 3}.50')]),
          ),
        ),
      ),
    ),
  );
}
