// ignore_for_file: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:ouo11y_flutter/ouo11y_flutter.dart';

// Run it: `flutter create --platforms ios,android .` in this folder, then `flutter run`
// with your Collector: --dart-define=ENDPOINT=... --dart-define=PROJECT=... --dart-define=TOKEN=...
void main() {
  Ouo.init(
    const OuoConfig(
      endpoint: String.fromEnvironment('ENDPOINT'),
      projectId: String.fromEnvironment('PROJECT'),
      projectToken: String.fromEnvironment('TOKEN'),
      service: OuoService(name: 'example', version: '1.0.0+1', environment: 'dev'),
      replay: OuoReplayOptions(enabled: true),
    ),
  );
  runApp(
    OuoRoot(
      child: MaterialApp(
        navigatorObservers: [OuoNavigatorObserver()],
        routes: {'/': (_) => const Shop(), '/cart': (_) => const Cart()},
      ),
    ),
  );
}

class Shop extends StatelessWidget {
  const Shop({super.key});
  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const OuoUnmask(child: Text('Shop'))),
    body: Center(
      child: OuoTag(
        'open-cart',
        child: FilledButton(onPressed: () => Navigator.pushNamed(context, '/cart'), child: const Text('Cart')),
      ),
    ),
  );
}

class Cart extends StatelessWidget {
  const Cart({super.key});
  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Cart')),
    body: Column(
      children: [
        const TextField(decoration: InputDecoration(labelText: 'Card number (black in the replay)')),
        TextButton(
          onPressed: () => Ouo.withSpan('checkout', (_) async => Ouo.recordEvent('checkout', attributes: {'total': 12.5})),
          child: const Text('Pay'),
        ),
        TextButton(onPressed: () => throw StateError('A button that fails'), child: const Text('Fail')),
        TextButton(onPressed: () => Ouo.feedback('The list is slow', screenshot: true), child: const Text('Feedback')),
      ],
    ),
  );
}
