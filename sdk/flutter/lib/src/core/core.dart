import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:flutter/scheduler.dart';
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';

import '../config.dart';
import '../engine.dart';
import '../replay/capture.dart';
import '../replay/controller.dart';
import '../version.dart';
import 'attributes.dart';
import 'crash.dart';
import 'drops.dart';
import 'errors.dart';
import 'guard.dart';
import 'native.dart';
import 'network.dart';
import 'network.dart' as network show traceparent;
import 'otlp.dart';
import 'outbox.dart';
import 'privacy.dart';
import 'sampling.dart';
import 'session.dart';
import 'store.dart';
import 'taps.dart';
import 'telemetry.dart';
import 'transport.dart';
import 'util.dart';
import 'vitals.dart';

const _contextKey = 'context';

/// Null where the SDK does not run: desktop, another isolate than the app's, a config without
/// what it needs.
OuoEngine? createEngine(OuoConfig config) {
  final log = DebugLog(config.debug);
  if (!(Platform.isIOS || Platform.isAndroid)) return _off(log, 'only iOS and Android are supported');
  if (RootIsolateToken.instance == null) return _off(log, 'not the root isolate');
  final problem = configProblem(config);
  if (problem != null) return _off(log, problem);
  return OuoCore(config)..start();
}

OuoEngine? _off(DebugLog log, String why) {
  log('not started: $why');
  return null;
}

/// Why the SDK cannot run with [c]. Never quotes a credential.
String? configProblem(OuoConfig c) {
  final uri = Uri.tryParse(c.endpoint.trim());
  if (uri == null || !(uri.isScheme('http') || uri.isScheme('https')) || uri.host.isEmpty) return 'endpoint must be an http(s) URL';
  if (c.projectId.isEmpty || c.projectId.contains(':')) return 'projectId is missing or has a ":"';
  if (c.projectToken.isEmpty) return 'projectToken is missing';
  if (c.service.name.trim().isEmpty) return 'service.name is missing';
  return null;
}

Duration _between(Duration v, Duration low, [Duration high = const Duration(days: 3650)]) => v < low
    ? low
    : v > high
    ? high
    : v;

/// While the pending calls run, "now" is when they were made.
class _ReplayClock extends Clock {
  _ReplayClock(this._inner);
  final Clock _inner;
  int? _at;
  @override
  int now() => _at ?? _inner.now();
  @override
  int elapsedUs() => _inner.elapsedUs();
  @override
  Timer timer(Duration delay, void Function() fn) => _inner.timer(delay, fn);

  void at(int time, void Function() fn) {
    _at = time;
    try {
      fn();
    } finally {
      _at = null;
    }
  }
}

class OuoCore with WidgetsBindingObserver implements OuoEngine {
  OuoCore(this.config, {Clock clock = const Clock(), NativeBridge? native, HttpSender? sender, @visibleForTesting this.replaySupported})
    : _clock = _ReplayClock(clock) {
    final log = DebugLog(config.debug);
    _guard = Guard(threshold: max(1, config.selfDisableThreshold), log: log);
    _native = native ?? NativeBridge(log);
    _endpoint = config.endpoint.trim().replaceFirst(RegExp(r'/+$'), '');
    _sender = sender ?? HttpSender(_endpoint, config.projectId, config.projectToken);
  }

  final OuoConfig config;
  final bool? replaySupported;
  final _ReplayClock _clock;
  late final Guard _guard;
  late final NativeBridge _native;
  late final String _endpoint;
  late final HttpSender _sender;

  DebugLog get _log => _guard.log;

  late final _drops = Drops(_clock, _guard);
  late final _sanitize = UrlSanitizer(config.privacy, config.sanitizeUrl, _guard);
  late final _linker = TraceLinker(_clock);
  late final _reported = ReportedErrors(_clock, _drops);
  late final ErrorHooks _errorHooks = ErrorHooks(_guard, _uncaught);

  late final _vitals = Vitals(
    clock: _clock,
    guard: _guard,
    emit: (name, a, at) => _emit(name, a, at: at, body: ''),
    requestFrame: () => SchedulerBinding.instance.scheduleFrame(),
    refreshRate: () => WidgetsBinding.instance.platformDispatcher.displays.firstOrNull?.refreshRate ?? 60,
  );

  // Known once native code answered.
  late final Store _store;
  late final Outbox _outbox;
  late final SessionManager _session;
  late final Telemetry _telemetry;
  late final Batcher<LogRecord> _logs;
  late final Batcher<SpanData> _spans;
  ReplayController? _replay;
  String? _locale;
  int _initAt = 0;

  /// What was called before the session exists, with its time. State calls (the user, consent)
  /// outlive a refusal, records do not.
  final _pending = <({int at, bool state, void Function() run})>[];
  bool _running = false;
  bool _closed = false;

  /// Another engine owns the SDK, or this one has no screen yet.
  bool _waiting = false;
  bool _launchedVisible = true;
  final _readyCompleter = Completer<void>();
  final _hooks = <void Function()>[];
  final _describing = <Future<void>>{};

  String _path = '';
  bool? _telemetryConsent;
  bool? _replayConsent;
  Future<void> _consentTail = Future.value();
  Future<void> _flushing = Future.value();
  Timer? _contextTimer, _dropsTimer;
  String _lastContext = '';

  bool get _off => _closed || _guard.disabled;

  @override
  bool get closed => _off;

  @override
  Future<void> get ready => _readyCompleter.future;

  // ---- start ----

  void start() {
    _guard.onDisable = _disable;
    _guard.run('start', () {
      _initAt = _clock.now();
      _telemetryConsent = config.consentRequired ? null : true;
      _replayConsent = config.consentRequired ? null : true;
      if (config.errors.flutter) {
        _errorHooks.install();
        _hooks.add(_errorHooks.uninstall);
      }
      _build();
      if (config.tracing.enabled) _hooks.add(OuoHttpOverrides.install(_tracer));
      // A crash before the session exists becomes the first session's (`SessionManager.start`).
      if (config.errors.native && _telemetryConsent == true)
        _guard.run('arm', () => _native.early('arm', {'sessionId': _session.firstId, 'startedAtMs': _initAt}));
      _whenBinding(0);
    });
  }

  late final _tracer = RequestTracer(
    config: config,
    telemetry: _telemetry,
    guard: _guard,
    linker: _linker,
    sanitizeUrl: _sanitize,
    sessionId: () => _running ? _session.active()?.id : null,
    mayPropagate: () => _telemetryConsent == true,
    ownUrls: [for (final s in Signal.values) '$_endpoint/v1/${s.path}'],
    endSpan: _endSpan,
    emit: (name, a, {body, severity = OuoLogLevel.info, span}) => _emit(name, a, body: body, severity: severity, span: span),
  );

  final _directory = Completer<Directory>();
  late OtlpEncoder _encoder;

  void _build() {
    final persist = _telemetryConsent == true;
    _store = Store(_directory.future.then((d) => Directory('${d.path}/state')), _log, persist: persist);
    _outbox = Outbox(
      directory: _directory.future.then((d) => Directory('${d.path}/outbox')),
      send: _sender.send,
      drops: _drops,
      guard: _guard,
      clock: _clock,
      held: !persist,
    );
    _session = SessionManager(
      store: _store,
      clock: _clock,
      guard: _guard,
      options: OuoSessionOptions(
        inactivityTimeout: _between(config.session.inactivityTimeout, const Duration(minutes: 1)),
        maxDuration: _between(config.session.maxDuration, const Duration(minutes: 1), const Duration(hours: 24)),
        backgroundTimeout: _between(config.session.backgroundTimeout, const Duration(minutes: 1)),
      ),
      sampleRate: clampRate(config.sampling.sessionRate, 1),
      serviceVersion: config.service.version,
      user: config.user,
      onEvent: (name, a, at) => _telemetry.emit(name, a, at: at, previousRun: _session.closingPrevious),
      onRotate: (s) {
        _unawaited(_native.call<Object>('setSession', {'sessionId': s.id, 'startedAtMs': s.startedAt}));
        _replay?.sessionStarted(s.id);
      },
    );
    final maxBytes = config.transport.maxRequestBytes.clamp(1024, 16 * 1024 * 1024);
    _logs = Batcher(
      signal: Signal.log,
      delay: const Duration(seconds: 1),
      maxQueue: 2048,
      maxRequestBytes: maxBytes,
      encode: (l) => _encoder.logs(l),
      outbox: _outbox,
      drops: _drops,
      guard: _guard,
      clock: _clock,
      counted: (r) => r.name != dropEvent,
      keep: (r) => isBypass(r.attributes),
    );
    _spans = Batcher(
      signal: Signal.span,
      delay: const Duration(seconds: 2),
      maxQueue: 1024,
      maxRequestBytes: maxBytes,
      encode: (l) => _encoder.spans(l),
      outbox: _outbox,
      drops: _drops,
      guard: _guard,
      clock: _clock,
      counted: (_) => true,
      keep: (_) => false,
    );
    _telemetry = Telemetry(
      config: config,
      clock: _clock,
      guard: _guard,
      drops: _drops,
      session: _session,
      sanitizeUrl: _sanitize,
      onRecord: _persistContext,
      exportLog: _logs.add,
      exportSpan: _spans.add,
    );
    if (config.replay.enabled) {
      if (replaySupported ?? Capturer.supported()) {
        _replay = ReplayController(
          config: config,
          native: _native,
          clock: _clock,
          guard: _guard,
          drops: _drops,
          sampledFor: _session.sampledFor,
          onHidden: (reason) => _emit('ouo.replay.hidden', {'ouo.replay.hidden_reason': reason}),
          allowed: _replayAllowed,
          logsUrl: '$_endpoint/v1/logs',
          scopeVersion: sdkVersion,
        );
      } else {
        _log('replay: off, this Flutter version can read back wrong pixels on Android; use 3.50.3 or later');
      }
    }
  }

  /// The app may make its own binding after `init`, so the SDK waits for one and never makes it.
  void _whenBinding(int attempt) {
    if (_closed) return;
    final WidgetsBinding binding;
    try {
      binding = WidgetsBinding.instance;
    } catch (_) {
      if (attempt > 2000) return _finishReady();
      _clock.timer(Duration(milliseconds: min(attempt * 5, 250)), () => _guard.run('timer.binding', () => _whenBinding(attempt + 1)));
      return;
    }
    // Late start: the first frame it would see is not the app's first.
    if (binding.firstFrameRasterized) _launchedVisible = false;
    if (config.vitals) {
      void timings(List<FrameTiming> list) => _guard.run('timings', () => _vitals.frames([for (final t in list) FrameSample.of(t)]));
      binding.addTimingsCallback(timings);
      _hooks.add(() => binding.removeTimingsCallback(timings));
    }
    binding.addObserver(this);
    _hooks.add(() => binding.removeObserver(this));
    _native.listen(_onNative);
    _hooks.add(() => _native.listen(null));
    _unawaited(_guard.runAsync('attach', _attach));
  }

  /// The queue on disk belongs to one core at a time: an `init` right after a `shutdown` waits for its end.
  static Future<void> _lastShutdown = Future.value();

  Future<void> _attach() async {
    await _lastShutdown;
    if (_off) return;
    final startsAt = _waiting ? _clock.now() : _initAt;
    final answer = await _native.call<Map<Object?, Object?>>('attach', {
      // For a crash before the session below exists: it becomes the first session's (`SessionManager.start`).
      if (config.errors.native && _telemetryConsent == true) ...{'sessionId': _session.firstId, 'startedAtMs': startsAt},
    });
    if (_off || _running) return;
    if (answer == null || answer['granted'] != true) {
      _log('waiting: ${answer == null ? 'the native plugin does not answer' : answer['reason']}');
      _waiting = true;
      _launchedVisible = false;
      _pending.removeWhere((p) => !p.state);
      _finishReady();
      return;
    }
    _waiting = false;
    final directory = answer['directory'];
    if (directory is! String) throw StateError('no directory');
    _directory.complete(Directory(directory));
    _locale = answer['locale'] is String ? answer['locale']! as String : Platform.localeName;
    final resource = _resource(answer);
    _encoder = OtlpEncoder(resource: resource, scope: sdkName, version: sdkVersion);
    final report = NativeReport.parse(answer['pendingReport']);
    _replay
      ?..resource = resource
      ..previousExit = report == null
          ? null
          : report.mechanism == 'termination'
          ? 'background_kill'
          : 'crash';

    // Read before this run writes its own.
    final previousContext = _store.read(_contextKey);
    await _session.start(now: startsAt, coldStart: answer['firstAttach'] != false, crash: report?.marker);
    if (_off) return;
    if (report != null) _reportPrevious(report, await previousContext);
    if (_off) return;
    _running = true;
    _drops.onReport = _reportDrops;
    if (config.errors.native && _telemetryConsent == true) _installCrash();
    for (final p in _pending) {
      _guard.run('pending', () => _clock.at(p.at, p.run));
    }
    _pending.clear();
    _vitals.started(_startInfo(answer['appStart']));
    if (WidgetsBinding.instance.lifecycleState == AppLifecycleState.paused) _session.background();
    if (_replay != null) _pollReplayDrops();
    _unawaited(_outbox.drain());
    _log('$sdkName $sdkVersion started, session ${_session.current?.id}');
    _finishReady();
  }

  void _finishReady() {
    if (!_readyCompleter.isCompleted) _readyCompleter.complete();
  }

  ({int processStartMs, String type})? _startInfo(Object? info) {
    if (!_launchedVisible || info is! Map) return null;
    final start = info['processStartMs'];
    return start is num ? (processStartMs: start.toInt(), type: info['type'] == 'warm' ? 'warm' : 'cold') : null;
  }

  Map<String, Object> _resource(Map<Object?, Object?> answer) {
    final device = answer['resource'];
    return {
      for (final e in config.resource.entries)
        if (primitive(e.value) case final v?) e.key: v,
      if (device is Map)
        for (final e in device.entries)
          if (e.value case final Object v when primitive(v) != null) '${e.key}': v,
      if (answer['simulator'] == true) 'ouo.device.simulator': true,
      if (config.bundle case final b? when b.id.isNotEmpty) ...{'ouo.app.bundle.id': b.id, 'ouo.app.bundle.channel': ?b.channel},
      'service.name': config.service.name,
      'service.version': config.service.version,
      'deployment.environment.name': config.service.environment,
      'telemetry.sdk.name': sdkName,
      'telemetry.sdk.language': 'dart',
      'telemetry.sdk.version': sdkVersion,
      'ouo.platform': platform,
      'ouo.sdk.name': sdkName,
      'ouo.sdk.version': sdkVersion,
    };
  }

  void _installCrash() {
    final s = _session.current ?? _session.lastEnded;
    _unawaited(_native.call<Object>('installCrash', {'sessionId': s?.id ?? '', 'startedAtMs': s?.startedAt ?? _clock.now()}));
  }

  /// The crash of the previous run, with the screen and the last events that run wrote down.
  void _reportPrevious(NativeReport report, String? context) {
    final a = report.attributes;
    final ended = _session.lastEnded;
    try {
      final c = jsonDecode(context ?? '{}') as Map<String, Object?>;
      if (c['sessionId'] == report.sessionId || (report.sessionId.isEmpty && c['sessionId'] == ended?.id)) {
        if (c['screen'] case final String s when s.isNotEmpty) a['app.screen.name'] = s;
        if (c['events'] case final List<Object?> l when l.isNotEmpty) a['ouo.last_events'] = jsonEncode(l);
      }
    } catch (_) {
      // Half of a file, or somebody else's: the report goes without.
    }
    if (_locale case final l?) a['ouo.device.locale'] = l;
    if (ended != null && (report.sessionId.isEmpty || ended.id == report.sessionId)) {
      a['session.id'] = ended.id;
      if (ended.serviceVersion case final v?) a['service.version'] = v;
      if (ended.userId.isNotEmpty) a['user.id'] = ended.userId;
      ended.userAttributes.forEach((k, v) => a['ouo.attr.$k'] = v);
    }
    _telemetry.emit('exception', a, severity: OuoLogLevel.error, at: report.timestampMs, previousRun: true);
  }

  Future<void> _onNative(MethodCall call) async => _guard.run('native.${call.method}', () {
    switch (call.method) {
      case 'onHang':
        final report = NativeReport.parse((call.arguments as Map?)?['report']);
        if (report == null || report.mechanism != 'hang') return;
        final a = report.attributes..remove('session.id');
        _exception(null, a, at: report.timestampMs);
      case 'onOwnershipAvailable':
        if (_waiting) _unawaited(_guard.runAsync('attach', _attach));
    }
  });

  // ---- recording ----

  /// Runs [fn] now, or once there is a session. [state]: also kept when another engine owns the SDK.
  void _when(void Function() fn, {bool state = false}) {
    if (_off) return;
    if (_running) return fn();
    if (_waiting && !state) return;
    if (_pending.length >= 500) return _drops.count('log', 'queue_full');
    _pending.add((at: _clock.now(), state: state, run: fn));
  }

  void _emit(String name, Map<String, Object> a, {String? body, OuoLogLevel severity = OuoLogLevel.info, int? at, SpanContext? span}) {
    final active = span ?? _telemetry.activeSpan;
    _when(() => _telemetry.emit(name, a, body: body, severity: severity, at: at, span: active));
  }

  void _endSpan(SpanData span) {
    final early = !_running;
    _when(() => _telemetry.endSpan(span, startedEarly: early));
  }

  bool _reportDrops(List<DropCount> list) {
    if (_session.active() == null) return false;
    for (final d in list) {
      _telemetry.emit(dropEvent, {'ouo.sdk.drop.reason': d.reason, 'ouo.sdk.drop.signal': d.signal, 'ouo.sdk.drop.count': d.count});
    }
    return true;
  }

  void _pollReplayDrops() => _dropsTimer = _clock.timer(
    const Duration(seconds: 30),
    () => _guard.run('timer.replay_drops', () {
      if (_off) return;
      if (_replay!.isRecording) _unawaited(_replay!.readDrops());
      _pollReplayDrops();
    }),
  );

  // ---- errors ----

  void _uncaught(Object error, StackTrace? stack, Map<String, Object> extra) {
    if (!_reported.add(error)) {
      // Recorded as handled when it left `withSpan`; now it is known that nobody caught it.
      _frustration.error();
      return _when(() => _replay?.trigger('error'));
    }
    final a = {...exceptionAttributes(error, stack, handled: false, kind: 'uncaught'), ...extra};
    if (_reported.allow(a)) _exception(error, a);
  }

  void _exception(Object? error, Map<String, Object> own, {int? at}) {
    final link = error == null ? null : _linker.find(error, _telemetry.activeSpan);
    final time = at ?? _clock.now();
    // [at]: a report from native code, also of the run before.
    if (own['ouo.exception.handled'] == false && at == null) _frustration.error();
    _when(() {
      if (own['ouo.exception.handled'] == false) _replay?.trigger(own['ouo.exception.kind'] == 'hang' ? 'hang' : 'error');
      final a = {..._screenContext(), if (_locale case final l?) 'ouo.device.locale': l, ...own, if (link != null) 'ouo.exception.trace_link': link.link};
      final id = _session.active()?.id;
      final order = _telemetry.recent.place();
      late final Future<void> done;
      done = _guard
          .runAsync('exception', () async {
            // Memory and network come from native code. A short wait: the record matters more.
            final c = await _native.call<Map<Object?, Object?>>('errorContext').timeout(const Duration(milliseconds: 250), onTimeout: () => null);
            if (c?['memoryFootprintBytes'] case final num v) a['ouo.memory.app_bytes'] = v.toInt();
            if (c?['memoryAvailableBytes'] case final num v) a['ouo.memory.available_bytes'] = v.toInt();
            if (c?['networkType'] case final String v when v.isNotEmpty) a['network.connection.type'] = v;
            // The session it happened in, should it have ended meanwhile.
            if (id != null && id != _session.current?.id) a['session.id'] = id;
            _telemetry.emit('exception', a, severity: OuoLogLevel.error, at: time, span: link?.span, order: order);
          })
          .whenComplete(() => _describing.remove(done));
      _describing.add(done);
    });
  }

  Map<String, Object> _screenContext() {
    final events = _telemetry.recent.read(_session.active()?.id ?? '');
    return {if (_path.isNotEmpty) 'app.screen.name': screenName(_path), if (events.isNotEmpty) 'ouo.last_events': RecentEvents.encode(events)};
  }

  /// The screen and the last events, for a crash the next launch reports: at once after a step a
  /// reader needs, else at most every 5 s.
  void _persistContext(LogRecord r) {
    if (const {'ui.tap', 'navigation', 'exception'}.contains(r.name)) return _writeContext();
    _contextTimer ??= _clock.timer(const Duration(seconds: 5), () => _guard.run('timer.context', _writeContext));
  }

  void _writeContext() {
    _contextTimer?.cancel();
    _contextTimer = null;
    final id = _session.current?.id;
    if (id == null) return;
    final raw = jsonEncode({
      'sessionId': id,
      'screen': screenName(_path),
      'events': [
        for (final e in _telemetry.recent.read(id)) {'ts': e.ts, 'name': e.name, 'body': e.body},
      ],
    });
    if (raw == _lastContext) return;
    _lastContext = raw;
    _unawaited(_store.write(_contextKey, raw));
  }

  // ---- app lifecycle ----

  AppLifecycleState? _lifecycle;

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) => _guard.run('lifecycle', () {
    final before = _lifecycle;
    final wire = switch (state) {
      AppLifecycleState.resumed => 'foreground',
      AppLifecycleState.inactive => 'inactive',
      AppLifecycleState.paused => 'background',
      _ => null,
    };
    if (wire == null || state == before) return;
    _lifecycle = state;
    if (_off) return;
    void event() {
      // The first `resumed` is the launch, not a change.
      if (config.timeline.appLifecycle && (before != null || wire != 'foreground')) _emit('app.lifecycle', {'ouo.app.state': wire}, body: 'app $wire');
    }

    _replay?.lifecycle(foreground: state == AppLifecycleState.resumed);
    if (state == AppLifecycleState.paused) {
      event();
      _vitals.background();
      _when(_session.background);
      _when(_writeContext);
      if (_running) _unawaited(flush());
    } else if (state == AppLifecycleState.resumed) {
      if (_waiting) _unawaited(_guard.runAsync('attach', _attach));
      _when(_session.foreground);
      _vitals.foreground();
      event();
      if (_running) _unawaited(_outbox.drain());
    } else {
      event();
    }
  });

  // ---- taps ----

  ({int pointer, Offset at, int time, Touched touched, String screen})? _touch;
  Offset _touchedLast = Offset.zero;
  final _down = <int>{};
  late final _frustration = Frustration(_clock, (a, at) => _guard.run('frustration', () => _emit('ouo.user_action.frustration', a, at: at)));

  @override
  void screenBelow(String? path) => _guard.run('screenBelow', () {
    if (!_off) _replay?.below(path == null ? null : _pathOf(path));
  });

  String _pathOf(String path) => _sanitize(path.startsWith('/') ? path : '/$path');

  @override
  void pointer(PointerEvent e, Element? root) {
    if (_off) return;
    _guard.run('pointer', () {
      _replay?.pointer(e);
      switch (e) {
        case PointerDownEvent():
          _down.add(e.pointer);
          _when(_session.touch);
          _touch = null;
          if (_down.length == 1 && config.timeline.taps && root != null) {
            _touchedLast = e.position;
            _touch = (pointer: e.pointer, at: e.position, time: _clock.now(), touched: touchedWidget(root, e.position, e.viewId), screen: screenName(_path));
          }
        case PointerMoveEvent():
          if (_touch case final t? when t.pointer == e.pointer) _touchedLast = e.position;
        case PointerUpEvent() || PointerCancelEvent():
          _down.remove(e.pointer);
          final t = _touch;
          if (t == null || t.pointer != e.pointer) return;
          _touch = null;
          // A cancel has no position: a navigation cancels the touch that caused it.
          final gesture = gestureOf(_clock.now() - t.time, (e is PointerUpEvent ? e.position : _touchedLast) - t.at);
          // Taken away before it became more than a touch: nobody tapped.
          if (e is PointerCancelEvent && gesture == OuoGesture.tap) return;
          final label = config.timeline.tapLabels ? t.touched.label : null;
          _tap(
            label ?? t.touched.viewType,
            config.timeline.tapLabels ? t.touched.path : null,
            gesture,
            t.touched.viewType,
            t.time,
            t.screen,
            control: t.touched.target,
          );
      }
    });
  }

  void _tap(String target, String? path, OuoGesture gesture, String? viewType, int at, String screen, {Object? control}) {
    if (!config.timeline.taps || target.isEmpty) return;
    final attributes = <String, Object>{
      'ouo.ui.target': target,
      'ouo.ui.gesture': gesture.wire,
      'ouo.ui.path': ?path,
      'ouo.ui.view_type': ?viewType,
      if (screen.isNotEmpty) 'app.screen.name': screen,
    };
    if (control != null && gesture == OuoGesture.tap) _frustration.tap(control, attributes, at);
    _emit(
      'ui.tap',
      attributes,
      at: at,
      body: '${gesture.words} $target${viewType != null && viewType != target ? ' ($viewType)' : ''}${screen.isEmpty ? '' : ' on $screen'}',
    );
  }

  // ---- public API ----

  @override
  String? get sessionId => _running && !_off ? _session.active()?.id : null;

  void _api(String name, void Function() fn, {bool state = false}) {
    if (!_off) _guard.run('api.$name', () => _when(fn, state: state));
  }

  @override
  void restartSession() => _api('restartSession', _session.restart);

  @override
  void setUser(OuoUser? user) =>
      _api('setUser', () => user == null ? _session.clearUser() : _session.setUser(user.id, userAttributes(user.attributes, _drops)), state: true);

  @override
  void setAttributes(Attributes attributes) => _api('setAttributes', () {
    for (final e in userAttributes(attributes, _drops).entries) {
      if (_telemetry.appAttrs.length < maxUserAttributes || _telemetry.appAttrs.containsKey(e.key)) {
        _telemetry.appAttrs[e.key] = e.value;
      } else {
        _drops.count('attribute', 'invalid');
      }
    }
  }, state: true);

  @override
  void removeAttribute(String key) => _api('removeAttribute', () => _telemetry.appAttrs.remove(key), state: true);

  /// Attributes from the app. A URL in the standard attribute is cleaned like the SDK's own.
  Map<String, Object> _given(Attributes? attributes, {Set<String> allow = const {}}) {
    final a = appAttributes(attributes, _drops, allow: allow);
    if (a['url.full'] case final String url) a['url.full'] = _sanitize(url);
    return a;
  }

  @override
  void setGlobalAttributes(Attributes attributes) => _api('setGlobalAttributes', () => _telemetry.globals = _given(attributes), state: true);

  @override
  void recordEvent(String name, Attributes? attributes, String? body) => _guard.run('api.recordEvent', () {
    if (name.isEmpty) return _drops.count('log', 'invalid');
    if (isReservedName(name)) return _drops.count('log', 'reserved_name');
    _emit(name, {..._given(attributes), 'ouo.event.custom': true}, body: body);
  });

  @override
  void recordException(Object error, StackTrace? stackTrace, Attributes? attributes) => _guard.run('api.recordException', () {
    _reported.add(error);
    _exception(error, {
      ...exceptionAttributes(error, stackTrace, handled: true, kind: 'captured'),
      'ouo.exception.source': 'manual',
      ..._given(attributes, allow: const {'ouo.exception.fingerprint'}),
    });
  });

  @override
  void unhandledError(Object error, StackTrace? stackTrace) => _guard.run('api.unhandledError', () => _uncaught(error, stackTrace, const {}));

  @override
  void trackNavigation(String path, Attributes? attributes) => _guard.run('api.trackNavigation', () {
    if (_off || path.isEmpty) return;
    final to = _pathOf(path);
    if (to == _path) return;
    final from = _path;
    _path = to;
    final own = _given(attributes);
    // First: a hidden screen stops the pictures before anything else runs for it.
    _replay?.setScreen(to);
    _emit('navigation', {'url.path': to, 'ouo.navigation.from': from, ...own, 'ouo.navigation.kind': 'screen'});
    _when(_session.touch);
    _replay?.screenChanged();
    if (config.vitals) _vitals.navigated(screenName(to));
  });

  @override
  void trackTap(String target, String? path, OuoGesture gesture) => _guard.run('api.trackTap', () {
    _when(_session.touch);
    _tap(target, path, gesture, null, _clock.now(), screenName(_path));
  });

  @override
  void recordActivity() => _api('recordActivity', _session.touch);

  @override
  void reportFullyDisplayed() => _guard.run('api.reportFullyDisplayed', () {
    if (!_vitals.fullyDisplayed()) _log('reportFullyDisplayed: too late, or called twice for this screen');
  });

  @override
  OuoSpan startSpan(String name, {Attributes? attributes, OuoSpan? parent, OuoSpanKind kind = OuoSpanKind.internal}) {
    if (_off) return const NoopSpan();
    return _guard.run<OuoSpan>(
          'api.startSpan',
          () => _Span(this, _telemetry.startSpan(name, kind: kind, parent: parent is _Span ? parent._data.context : null, attributes: _given(attributes))),
        ) ??
        const NoopSpan();
  }

  @override
  T withSpan<T>(String name, T Function(OuoSpan span) body, {Attributes? attributes, OuoSpan? parent, OuoSpanKind kind = OuoSpanKind.internal}) {
    final span = startSpan(name, attributes: attributes, parent: parent, kind: kind);
    if (span is! _Span) return body(span);
    final T result;
    try {
      result = runZoned(() => body(span), zoneValues: Telemetry.zoneFor(span._data.context));
    } catch (e, s) {
      span._fail(e, s);
      rethrow;
    }
    if (result is Future<Object?>) {
      final Future<Object?> future = result;
      unawaited(future.then<void>((_) => span.end(), onError: span._fail));
      // `whenComplete` keeps the type of the app's future, and an error nobody handles stays one.
      final Object same = future.whenComplete(() {});
      // A client's own kind of future (gRPC) has to stay what it is.
      return same is T ? same as T : result;
    }
    span.end();
    return result;
  }

  @override
  OuoRequest startRequest(String method, Uri url) => _off ? const NoopRequest() : _tracer.start(method, url) ?? const NoopRequest();

  @override
  void log(OuoLogLevel level, String message, Attributes? attributes, OuoSpan? span) => _guard.run('api.log', () {
    _emit(
      'log',
      {..._given(attributes), 'message': message.length > 1024 ? message.substring(0, 1024) : message},
      body: message,
      severity: level,
      span: span is _Span ? span._data.context : null,
    );
  });

  @override
  String? feedback(String message, String? contact, bool screenshot) => _guard.run<String?>('api.feedback', () {
    final text = cutUtf8(message.trim(), maxStringBytes);
    if (_off || text.isEmpty) return null;
    final id = newId();
    final at = _clock.now();
    void send() {
      // First: after a long pause this starts a new session, and all of it belongs there.
      _session.touch();
      final picture = screenshot && (_replay?.isRecording ?? false);
      final from = contact?.trim() ?? '';
      _telemetry.emit(
        'feedback',
        {
          'ouo.feedback.message': text,
          'ouo.feedback.id': id,
          if (from.isNotEmpty) 'ouo.feedback.contact': cutUtf8(from, maxStringBytes),
          if (picture) 'ouo.feedback.screenshot': true,
          'ouo.last_events': RecentEvents.encode(_telemetry.recent.read(_session.active()?.id ?? '')),
        },
        body: text,
        at: at,
      );
      if (picture) _replay?.feedbackSent();
    }

    _when(() {
      // An error just before it still waits for its context, and the feedback is often about that error.
      if (_describing.isEmpty) return send();
      late final Future<void> done;
      done = Future.wait(_describing.toList()).then((_) => _guard.run('feedback', send)).whenComplete(() => _describing.remove(done));
      _describing.add(done);
    });
    return id;
  });

  @override
  OuoReplayEngine get replay => _replay ?? const NoReplay();

  @override
  Future<void> flush() => _flushing = _flushing.then(
    (_) => _guard.runAsync('flush', () async {
      if (!_running || _closed) return;
      _session.persistNow();
      await _replay?.readDrops();
      _drops.flush();
      await Future.wait(_describing.toList());
      await Future.wait([_logs.flush(), _spans.flush(), ?_replay?.flush()]);
      await _outbox.drain();
    }),
  );

  // ---- consent ----

  bool get _replayAllowed => _telemetryConsent == true && _replayConsent == true;

  @override
  void setConsent({bool? telemetry, bool? replay}) => _api('setConsent', () {
    _replayConsent = replay ?? _replayConsent;
    if (telemetry == false) {
      final hadReplay = _replay?.allowed ?? false;
      _denied();
      if (!hadReplay) _discardReplay();
      _consent(() async {
        // Again: a grant before this one may have run in between.
        _denied();
        await Future.wait([..._describing, _logs.flush(), _spans.flush()]);
        await _outbox.clear();
        await _store.withdraw(const [sessionKey, userKey, _contextKey]);
      });
    } else if (telemetry == true && _telemetryConsent != true) {
      _consent(() async {
        if (_telemetryConsent == true) return;
        final denied = _telemetryConsent == false;
        _telemetryConsent = true;
        _telemetry.enabled = true;
        _session.resume();
        if (denied && _lifecycle != AppLifecycleState.paused) _session.touch();
        await _store.allow();
        if (_telemetryConsent != true) return;
        await _outbox.release();
        if (_telemetryConsent != true) return;
        if (config.errors.native) _installCrash();
        _unawaited(_outbox.drain());
        _replay?.setAllowed(_replayAllowed);
      });
    }
    final hadReplay = _replay?.allowed ?? false;
    _replay?.setAllowed(_replayAllowed);
    if (replay == false && telemetry != false && !hadReplay) _discardReplay();
  }, state: true);

  /// A no is also about what an earlier run left, when this one was never allowed to record.
  void _discardReplay() => _unawaited(_native.call<Object>('replayDiscard'));

  /// Stops at once; what is stored goes right after.
  void _denied() {
    if (_telemetryConsent == true && config.errors.native) _unawaited(_native.call<Object>('stopCrash'));
    _telemetryConsent = false;
    _telemetry.enabled = false;
    _outbox.hold();
    _session.forget();
    _telemetry.recent.clear();
    _lastContext = '';
    _replay?.setAllowed(false);
  }

  void _consent(Future<void> Function() step) => _consentTail = _consentTail.then((_) => _guard.runAsync('consent', step));

  // ---- the end ----

  @override
  Future<void> shutdown() {
    final done = _shutdown();
    _lastShutdown = done.catchError((_) {});
    return done;
  }

  Future<void> _shutdown() async {
    if (_closed) return;
    final flushed = Completer<void>();
    if (_running && !_guard.disabled) {
      _guard.run('shutdown', () {
        _replay?.end();
        _vitals.background();
        _session.shutdown();
      });
      _unawaited(flush().whenComplete(flushed.complete));
    } else {
      flushed.complete();
    }
    _removeHooks();
    await flushed.future.timeout(_between(config.transport.shutdownDeadline, Duration.zero, const Duration(seconds: 30)), onTimeout: () {});
    _closed = true;
    _release();
    _unawaited(_native.call<Object>('detach'));
  }

  void _removeHooks() {
    for (final h in _hooks.reversed) {
      _guard.host('remove hook', h);
    }
    _hooks.clear();
  }

  void _release() {
    _drops.stop();
    _logs.stop();
    _spans.stop();
    _outbox.stop();
    _session.stopTimer();
    _contextTimer?.cancel();
    _dropsTimer?.cancel();
    _frustration.stop();
    _pending.clear();
    _sender.close();
    _finishReady();
  }

  /// Too many internal errors: what is queued is not sent, nothing is left running.
  void _disable() {
    _closed = true;
    _guard.host('replay', () => _replay?.end());
    _removeHooks();
    _guard.host('release', _release);
  }

  @visibleForTesting
  void debugFault() => _guard.report('test', StateError('injected'));

  /// What a kill of the process leaves: no goodbye.
  @visibleForTesting
  void abandon() {
    _closed = true;
    _removeHooks();
    _release();
  }

  static void _unawaited(Future<void> f) => unawaited(f);
}

class _Span implements OuoSpan {
  _Span(this._core, this._data);
  final OuoCore _core;
  final SpanData _data;
  bool _ended = false;

  @override
  String get traceId => _data.context.traceId;
  @override
  String get spanId => _data.context.spanId;
  @override
  String get traceparent => network.traceparent(_data.context);

  @override
  void setAttribute(String name, Object value) => setAttributes({name: value});

  @override
  void setAttributes(Attributes attributes) {
    if (!_ended) _data.attributes.addAll(_core._given(attributes));
  }

  @override
  void setError([String? message]) {
    if (_ended) return;
    _data
      ..error = true
      ..statusMessage = message == null ? null : _core._guard.run('span.setError', () => _core._sanitize.inText(message));
  }

  @override
  void end() {
    if (_ended) return;
    _ended = true;
    _core._guard.run('span.end', () {
      _core._telemetry.finish(_data);
      _core._endSpan(_data);
    });
  }

  /// An error left `withSpan`: recorded with this span's ids. The app may still catch it.
  void _fail(Object error, StackTrace stack) => _core._guard.run('withSpan', () {
    setError(errorMessage(error));
    _core._linker.remember(error, _data.context);
    if (_core._reported.add(error)) _core._exception(error, exceptionAttributes(error, stack, handled: true, kind: 'captured'));
    end();
  });
}
