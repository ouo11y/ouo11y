// ignore_for_file: deprecated_member_use
import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:ui';

import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_crashlytics/firebase_crashlytics.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:ouo11y_flutter/ouo11y_flutter.dart';
import 'package:sentry_flutter/sentry_flutter.dart';

/// ouo, Sentry and Crashlytics in one app (../coexist.mjs), started in the order it is told.
const _dir = '/sdcard/Android/data/dev.coexist.coexist/files';
final _seen = <String, int>{};

/// Counts what reaches each SDK's Dart handler: Crashlytics has no server to ask here.
void _count(String who) {
  _seen[who] = (_seen[who] ?? 0) + 1;
  File('$_dir/seen.json').writeAsStringSync(jsonEncode(_seen), flush: true);
}

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final launch = jsonDecode(File('$_dir/launch.json').readAsStringSync()) as Map<String, Object?>;
  FlutterError.onError = (_) => _count('host');
  void ouo() => Ouo.init(
    OuoConfig(
      endpoint: launch['ouo']! as String,
      projectId: 'demo',
      projectToken: 'x',
      service: const OuoService(name: 'coexist', version: '1.0.0+1', environment: 'test'),
      replay: const OuoReplayOptions(enabled: true),
    ),
  );
  Future<void> sentry() => SentryFlutter.init((o) {
    o
      ..dsn = launch['sentry']! as String
      ..replay.sessionSampleRate = 1
      ..tracesSampleRate = 1
      ..beforeSend = (e, _) {
        _count('sentry');
        return e;
      };
  });
  Future<void> crashlytics() async {
    await Firebase.initializeApp(options: const FirebaseOptions(apiKey: 'AIzaSyA0000000000000000000000000000000', appId: '1:1:android:1', messagingSenderId: '1', projectId: 'none'));
    final before = FlutterError.onError;
    FlutterError.onError = (d) {
      _count('crashlytics');
      FirebaseCrashlytics.instance.recordFlutterFatalError(d);
      before?.call(d);
    };
    final platform = PlatformDispatcher.instance.onError;
    PlatformDispatcher.instance.onError = (e, s) {
      _count('crashlytics');
      FirebaseCrashlytics.instance.recordError(e, s, fatal: true);
      return platform?.call(e, s) ?? true;
    };
  }

  if (launch['order'] == 'ouo-first') ouo();
  await crashlytics();
  await sentry();
  if (launch['order'] != 'ouo-first') ouo();
  runApp(OuoRoot(child: SentryWidget(child: const MaterialApp(home: Scaffold(body: Center(child: Text('Coexist')))))));
  if (launch['play'] != true) return;
  await Future<void>.delayed(const Duration(seconds: 3));
  FlutterError.reportError(FlutterErrorDetails(exception: StateError('coexist framework')));
  unawaited(Future<void>.error(StateError('coexist async'), StackTrace.current));
  await Future<void>.delayed(const Duration(seconds: 1));
  final r = await (await HttpClient().getUrl(Uri.parse('${launch['ouo']}/api/ping'))).close();
  _count('http-${r.statusCode}');
  await Ouo.flush();
  await Future<void>.delayed(const Duration(seconds: 2));
  unawaited(const MethodChannel('golden').invokeMethod<void>('crash', '$_dir/crash_at'));
}
