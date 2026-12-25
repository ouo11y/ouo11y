import 'dart:async';
import 'dart:convert';

import '../config.dart';
import 'attributes.dart';
import 'drops.dart';
import 'guard.dart';
import 'otlp.dart';
import 'privacy.dart';
import 'sampling.dart';
import 'session.dart';
import 'util.dart';

const platform = 'mobile';

typedef RecentEvent = ({int ts, String name, String body});

/// The last 20 records of the session's timeline: what an error and a feedback carry.
class RecentEvents {
  static const max = 20;
  final _entries = <({String session, int order, RecentEvent event})>[];
  int _order = 0;

  /// The place of something that happened now and is recorded a moment later.
  int place() => _order++;

  void add(String session, LogRecord r, {int? order}) {
    _entries.add((session: session, order: order ?? place(), event: (ts: r.timeMs, name: r.name, body: cutUtf8(_summary(r), 200))));
    if (_entries.length > max) _entries.removeAt(0);
  }

  /// Oldest first; in one millisecond, in the order they happened.
  List<RecentEvent> read(String session) {
    final mine = [
      for (final e in _entries)
        if (e.session == session) e,
    ]..sort((a, b) => a.event.ts != b.event.ts ? a.event.ts - b.event.ts : a.order - b.order);
    return [for (final e in mine) e.event];
  }

  void clear() => _entries.clear();

  static String encode(List<RecentEvent> events) => jsonEncode([
    for (final e in events) {'ts': e.ts, 'name': e.name, 'body': e.body},
  ]);

  static String _summary(LogRecord r) {
    String join(List<String> keys, String by) => keys.map((k) => '${r.attributes[k] ?? ''}').where((s) => s.isNotEmpty).join(by);
    return switch (r.name) {
      'navigation' => join(['url.path'], ''),
      'exception' => join(['exception.type', 'exception.message'], ': '),
      'http.request' || 'http.request.failed' => join(['http.request.method', 'url.full', 'http.response.status_code'], ' '),
      _ => r.body == r.name ? '' : r.body,
    };
  }
}

/// The one way every log record and span takes: session attributes, `beforeSend`, size limits,
/// the last-events buffer, sampling, then the queue.
class Telemetry {
  Telemetry({
    required this.config,
    required this.clock,
    required this.guard,
    required this.drops,
    required this.session,
    required this.sanitizeUrl,
    required this.onRecord,
    required this.exportLog,
    required this.exportSpan,
  });

  final OuoConfig config;
  final Clock clock;
  final Guard guard;
  final Drops drops;
  final SessionManager session;
  final UrlSanitizer sanitizeUrl;

  /// After a record joined [recent].
  final void Function(LogRecord record) onRecord;
  final void Function(LogRecord record) exportLog;
  final void Function(SpanData span) exportSpan;

  final recent = RecentEvents();

  /// `setGlobalAttributes`: names as given.
  Map<String, Object> globals = const {};

  /// `setAttributes`: sent as `ouo.attr.<key>`.
  final appAttrs = <String, Object>{};

  /// False once consent was denied: nothing is recorded, and that is not a drop.
  bool enabled = true;
  bool _inHook = false;
  ({String session, int count}) _bypassed = (session: '', count: 0);

  static const _spanKey = #ouoSpan;

  SpanContext? get activeSpan => Zone.current[_spanKey] as SpanContext?;
  static Map<Object, Object?> zoneFor(SpanContext span) => {_spanKey: span};

  void emit(
    String name,
    Map<String, Object> attributes, {
    String? body,
    OuoLogLevel severity = OuoLogLevel.info,
    int? at,
    SpanContext? span,
    bool previousRun = false,
    int? order,
  }) {
    if (!enabled) return;
    if (guard.disabled) return drops.count('log', 'self_disabled');
    guard.run('emit', () {
      final a = <String, Object>{'event.name': name, ...attributes};
      final record = LogRecord(
        name: name,
        body: body ?? name,
        timeMs: at ?? clock.now(),
        severity: severity.number,
        severityText: severity.text,
        attributes: a,
        span: span ?? activeSpan,
      );
      final counted = name != dropEvent;
      if (!_stampLog(a, previousRun)) {
        if (counted) drops.count('log', 'no_session');
        return;
      }
      for (final k in const ['exception.message', 'exception.stacktrace']) {
        if (a[k] case final String text) a[k] = sanitizeUrl.inText(text);
      }
      if (counted) {
        final out = _hook(OuoRecordType.log, name, record.body, a);
        if (out == null) return drops.count('log', 'before_send');
        if (out.body case final b?) record.body = b;
      }
      record.body = cutUtf8(record.body, maxStringBytes);
      truncateAttributes(a);
      final id = a['session.id'];
      if (id is! String) return;
      recent.add(id, record, order: order);
      onRecord(record);
      if (session.sampledFor(id) == false) {
        if (!_bypass(id, a)) {
          if (counted) drops.count('log', 'sampling');
          return;
        }
        a['ouo.sampling.bypass'] = true;
      }
      exportLog(record);
    });
  }

  bool _stampLog(Map<String, Object> a, bool previousRun) {
    a.putIfAbsent('ouo.platform', () => platform);
    a.putIfAbsent('service.version', () => config.service.version);
    if (previousRun) return true;
    if (a.containsKey('session.id')) {
      // About a named session (its start or end): only what is missing.
      _addUser(a);
      return true;
    }
    final current = session.active();
    if (current != null) {
      a['session.id'] = current.id;
      if (current.previousId case final p?) a['session.previous_id'] = p;
    } else if (isBypass(a)) {
      a['session.id'] = session.lastId();
      a['ouo.session.expired'] = true;
    } else {
      return false;
    }
    _addUser(a);
    return true;
  }

  void _addUser(Map<String, Object> a) {
    final id = session.userId;
    if (id.isNotEmpty) {
      a.putIfAbsent('user.id', () => id);
      a.putIfAbsent('ouo.user.anonymous', () => false);
    }
    var n = 0;
    for (final e in {...appAttrs, ...session.userAttrs, ...appAttrs}.entries) {
      if (n++ >= maxUserAttributes) break;
      a.putIfAbsent('ouo.attr.${e.key}', () => e.value);
    }
    for (final e in globals.entries) {
      a.putIfAbsent(e.key, () => e.value);
    }
  }

  bool _bypass(String id, Map<String, Object> a) {
    if (!isBypass(a)) return false;
    final kind = a['ouo.exception.kind'];
    if (kind == 'native' || kind == 'termination') return true;
    if (_bypassed.session != id) _bypassed = (session: id, count: 0);
    if (_bypassed.count >= config.sampling.bypassPerSessionCap) return false;
    _bypassed = (session: id, count: _bypassed.count + 1);
    return true;
  }

  /// Runs `beforeSend`. Null: dropped. What the hook itself records does not pass here again.
  OuoRecord? _hook(OuoRecordType type, String name, String? body, Map<String, Object> attributes) {
    final record = OuoRecord(type: type, name: name, body: body, attributes: attributes);
    final hook = config.beforeSend;
    if (hook == null || _inHook) return record;
    final copy = OuoRecord(type: type, name: name, body: body, attributes: Map.of(attributes));
    _inHook = true;
    final OuoRecord? out;
    try {
      out = guard.host<OuoRecord?>('beforeSend', () => hook(copy), record);
    } finally {
      _inHook = false;
    }
    if (out == null || identical(out, record)) return out;
    final next = {
      for (final e in out.attributes.entries)
        if (primitive(e.value) case final v?) e.key: v,
    };
    attributes
      ..clear()
      ..addAll(next);
    return out;
  }

  // ---- spans ----

  /// The sampled flag is the session's decision; an unsampled request still carries its trace id on.
  SpanData startSpan(String name, {OuoSpanKind kind = OuoSpanKind.internal, SpanContext? parent, Map<String, Object> attributes = const {}}) {
    final from = parent ?? activeSpan;
    final current = guard.run('session', session.active);
    final span = SpanData(
      name: name,
      context: (traceId: from?.traceId ?? randomHex(16), spanId: randomHex(8), sampled: from?.sampled ?? current?.sampled ?? config.sampling.sessionRate >= 1),
      parentSpanId: from?.spanId,
      kind: kind.number,
      startUs: clock.now() * 1000,
      monotonicStartUs: clock.elapsedUs(),
    );
    span.attributes.addAll(attributes);
    if (current != null) _stampSpan(span, current);
    return span;
  }

  void _stampSpan(SpanData span, Session current) {
    final a = span.attributes;
    a['session.id'] = current.id;
    if (current.previousId case final p?) a['session.previous_id'] = p;
    a['ouo.platform'] = platform;
    a['service.version'] = config.service.version;
    _addUser(a);
  }

  void finish(SpanData span) => span.endUs = span.startUs + clock.elapsedUs() - span.monotonicStartUs;

  /// [startedEarly]: the span began before the SDK had a session, so it gets the one there is now.
  void endSpan(SpanData span, {bool startedEarly = false}) {
    if (!enabled) return;
    if (guard.disabled) return drops.count('span', 'self_disabled');
    guard.run('span.end', () {
      final a = span.attributes;
      if (startedEarly && !a.containsKey('session.id')) {
        if (session.active() case final s?) _stampSpan(span, s);
      }
      final id = a['session.id'];
      if (id is! String) return drops.count('span', 'no_session');
      final out = _hook(OuoRecordType.span, span.name, null, a);
      if (out == null) return drops.count('span', 'before_send');
      if (out.name.isNotEmpty) span.name = out.name;
      truncateAttributes(a);
      if (session.sampledFor(id) == false) return drops.count('span', 'sampling');
      exportSpan(span);
    });
  }
}
