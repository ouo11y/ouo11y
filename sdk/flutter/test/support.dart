import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:ouo11y_flutter/ouo11y_flutter.dart';
import 'package:ouo11y_flutter/src/core/core.dart';
import 'package:ouo11y_flutter/src/core/native.dart';
import 'package:ouo11y_flutter/src/core/util.dart';

/// Time that moves when told, with its timers.
class FakeClock extends Clock {
  FakeClock([this.ms = 1700000000000]);
  int ms;
  final timers = <FakeTimer>[];

  @override
  int now() => ms;
  @override
  int elapsedUs() => ms * 1000;
  @override
  Timer timer(Duration delay, void Function() fn) {
    final t = FakeTimer(ms + delay.inMilliseconds, fn);
    timers.add(t);
    return t;
  }

  void advance(Duration d) {
    final end = ms + d.inMilliseconds;
    while (true) {
      timers.removeWhere((t) => !t.isActive);
      final due = timers.where((t) => t.at <= end).toList()..sort((a, b) => a.at - b.at);
      if (due.isEmpty) break;
      if (due.first.at > ms) ms = due.first.at;
      due.first.fire();
    }
    ms = end;
  }
}

class FakeTimer implements Timer {
  FakeTimer(this.at, this._fn);
  final int at;
  final void Function() _fn;
  @override
  bool isActive = true;
  @override
  int get tick => 0;
  @override
  void cancel() => isActive = false;
  void fire() {
    isActive = false;
    _fn();
  }
}

/// A Collector that keeps what it is sent.
class Collector {
  Collector._(this._server);
  final HttpServer _server;
  final requests = <({String path, Map<String, String> headers, Map<String, Object?> body})>[];

  /// Statuses to answer with, one per request; then 200.
  final answers = <int>[];
  final headers = <String, String>{};
  String body = '{}';

  static Future<Collector> start() async {
    final c = Collector._(await HttpServer.bind(InternetAddress.loopbackIPv4, 0));
    c._server.listen((r) async {
      final bytes = await r.fold<List<int>>([], (a, b) => a..addAll(b));
      final h = <String, String>{};
      r.headers.forEach((k, v) => h[k] = v.join(','));
      final plain = h['content-encoding'] == 'gzip' ? gzip.decode(bytes) : bytes;
      c.requests.add((path: r.uri.path, headers: h, body: jsonDecode(utf8.decode(plain)) as Map<String, Object?>));
      r.response.statusCode = c.answers.isEmpty ? 200 : c.answers.removeAt(0);
      c.headers.forEach(r.response.headers.set);
      r.response.write(c.body);
      await r.response.close();
    });
    return c;
  }

  String get url => 'http://127.0.0.1:${_server.port}';
  Future<void> close() => _server.close(force: true);

  static Map<String, Object?> _attrs(Object? list) => {
    for (final a in (list! as List).cast<Map<String, Object?>>()) a['key']! as String: (a['value']! as Map<String, Object?>).values.single,
  };

  Iterable<Map<String, Object?>> get _logs sync* {
    for (final r in requests.where((r) => r.path == '/v1/logs')) {
      for (final rl in (r.body['resourceLogs']! as List).cast<Map<String, Object?>>()) {
        for (final sl in (rl['scopeLogs']! as List).cast<Map<String, Object?>>()) {
          yield* (sl['logRecords']! as List).cast<Map<String, Object?>>();
        }
      }
    }
  }

  /// Every log record: its attributes, with `body`, `severityText`, `traceId`, `spanId`, `ms` added.
  List<Map<String, Object?>> get logs => [
    for (final l in _logs)
      {
        ..._attrs(l['attributes']),
        'body': (l['body']! as Map)['stringValue'],
        'severityText': l['severityText'],
        'traceId': l['traceId'],
        'spanId': l['spanId'],
        'ms': int.parse(l['timeUnixNano']! as String) ~/ 1000000,
      },
  ];
  List<Map<String, Object?>> named(String event) => logs.where((l) => l['event.name'] == event).toList();

  List<Map<String, Object?>> get spans => [
    for (final r in requests.where((r) => r.path == '/v1/traces'))
      for (final rs in (r.body['resourceSpans']! as List).cast<Map<String, Object?>>())
        for (final ss in (rs['scopeSpans']! as List).cast<Map<String, Object?>>())
          for (final s in (ss['spans']! as List).cast<Map<String, Object?>>()) {...s, 'attributes': _attrs(s['attributes'])},
  ];

  Map<String, Object?> get resource =>
      _attrs((((requests.first.body['resourceLogs'] ?? requests.first.body['resourceSpans'])! as List).first as Map)['resource']['attributes']);
}

/// Stands in for the plugin.
class FakeNative {
  FakeNative(this.directory) {
    NativeBridge.sendEarly = (_, message) => early.add(const StandardMethodCodec().decodeMethodCall(message));
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(channel, (call) async {
      calls.add(call);
      if (fail.contains(call.method) || fail.contains('*')) throw PlatformException(code: 'boom');
      return switch (call.method) {
        'attach' => attach(),
        'errorContext' => {'memoryFootprintBytes': 1000, 'memoryAvailableBytes': 2000, 'networkType': 'wifi'},
        'installCrash' || 'replayStart' || 'replayFrame' => true,
        'replayDiagnostics' => counters,
        _ => null,
      };
    });
  }
  static const channel = MethodChannel('dev.ouo/flutter');
  final Directory directory;
  final calls = <MethodCall>[];

  /// Sent before any binding, on the channel of its own.
  final early = <MethodCall>[];
  final fail = <String>{};
  Map<String, int> counters = {};
  bool granted = true;
  bool firstAttach = true;
  String? pendingReport;
  int? processStartMs;

  Map<String, Object?> attach() => granted
      ? {
          'granted': true,
          'directory': directory.path,
          'firstAttach': firstAttach,
          'pendingReport': ?pendingReport,
          'locale': 'en-US',
          'simulator': true,
          'resource': {'os.name': 'iOS', 'os.version': '27.0', 'device.model.identifier': 'iPhone17,1', 'device.manufacturer': 'Apple'},
          if (processStartMs != null) 'appStart': {'processStartMs': processStartMs, 'type': 'cold', 'prewarmed': false},
        }
      : {'granted': false, 'reason': 'other_engine'};

  List<MethodCall> of(String method) => calls.where((c) => c.method == method).toList();

  Future<void> send(String method, [Object? arguments]) => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.handlePlatformMessage(
    channel.name,
    const StandardMethodCodec().encodeMethodCall(MethodCall(method, arguments)),
    (_) {},
  );

  void remove() => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(channel, null);
}

const service = OuoService(name: 'shop', version: '1.2.3+4', environment: 'test');

OuoConfig config(
  String endpoint, {
  OuoSampling sampling = const OuoSampling(),
  OuoReplayOptions replay = const OuoReplayOptions(),
  OuoTracing tracing = const OuoTracing(),
  OuoTimeline timeline = const OuoTimeline(),
  OuoPrivacy privacy = const OuoPrivacy(),
  bool consentRequired = false,
  OuoRecord? Function(OuoRecord)? beforeSend,
  String Function(String)? sanitizeUrl,
  OuoUser? user,
  int selfDisableThreshold = 20,
  OuoBundle? bundle,
  Attributes resource = const {},
  OuoSessionOptions session = const OuoSessionOptions(),
}) => OuoConfig(
  endpoint: endpoint,
  projectId: 'p1',
  projectToken: 'secret-token',
  service: service,
  sampling: sampling,
  replay: replay,
  tracing: tracing,
  timeline: timeline,
  privacy: privacy,
  consentRequired: consentRequired,
  beforeSend: beforeSend,
  sanitizeUrl: sanitizeUrl,
  user: user,
  selfDisableThreshold: selfDisableThreshold,
  bundle: bundle,
  resource: resource,
  session: session,
);

/// Everything one test needs, cleaned up after it. Real files, real HTTP, a fake plugin.
class Rig {
  Rig._(this.collector, this.native);
  final Collector collector;
  final FakeNative native;
  OuoCore? core;

  static Future<Rig> create() async {
    TestWidgetsFlutterBinding.ensureInitialized();
    HttpOverrides.global = null;
    final dir = Directory.systemTemp.createTempSync('ouo');
    final rig = Rig._(await Collector.start(), FakeNative(dir));
    addTearDown(() async {
      await rig.stop();
      rig.native.remove();
      await rig.collector.close();
      // A run that was killed may still have had a write on its way.
      for (var i = 0; dir.existsSync() && i < 20; i++) {
        try {
          dir.deleteSync(recursive: true);
        } on FileSystemException {
          await Future<void>.delayed(const Duration(milliseconds: 20));
        }
      }
    });
    return rig;
  }

  Future<OuoCore> start(OuoConfig c, {Clock clock = const Clock(), bool wait = true}) async {
    final core = this.core = OuoCore(c, clock: clock, replaySupported: true)..start();
    Ouo.engine = core;
    if (wait) await core.ready;
    return core;
  }

  Future<void> stop() async {
    Ouo.engine = null;
    await core?.shutdown();
    core = null;
  }

  /// The process dies: nothing is said, what is on disk stays.
  void kill() {
    Ouo.engine = null;
    core!.abandon();
    core = null;
  }
}

/// Until [done], for at most ten seconds: how long something takes depends on the machine.
Future<void> eventually(FutureOr<bool> Function() done) async {
  final watch = Stopwatch()..start();
  while (!await done() && watch.elapsed < const Duration(seconds: 10)) {
    await Future<void>.delayed(const Duration(milliseconds: 10));
  }
}
