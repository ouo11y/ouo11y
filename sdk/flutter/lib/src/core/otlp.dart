import 'dart:convert';

/// Trace and span id of a record.
typedef SpanContext = ({String traceId, String spanId, bool sampled});

class LogRecord {
  LogRecord({
    required this.name,
    required this.body,
    required this.timeMs,
    required this.severity,
    required this.severityText,
    required this.attributes,
    this.span,
  });
  final String name;
  String body;
  final int timeMs;
  final int severity;
  final String severityText;
  final Map<String, Object> attributes;
  final SpanContext? span;
}

class SpanData {
  SpanData({required this.name, required this.context, this.parentSpanId, required this.kind, required this.startUs, this.monotonicStartUs = 0});
  String name;
  final SpanContext context;
  final String? parentSpanId;
  final int kind;
  final int startUs;
  final int monotonicStartUs;
  int endUs = 0;
  final attributes = <String, Object>{};
  bool error = false;
  String? statusMessage;
}

Map<String, Object> _value(Object v) => switch (v) {
  String() => {'stringValue': v},
  bool() => {'boolValue': v},
  int() => {'intValue': v},
  // As the JavaScript SDKs write numbers: a whole number is an int.
  double() => v == v.truncateToDouble() && v.abs() < 9e15 ? {'intValue': v.toInt()} : {'doubleValue': v},
  _ => {'stringValue': v.toString()},
};

List<Object> _attributes(Map<String, Object> a) => [
  for (final e in a.entries) {'key': e.key, 'value': _value(e.value)},
];

/// Writes OTLP/HTTP JSON requests for one resource and scope.
class OtlpEncoder {
  OtlpEncoder({required Map<String, Object> resource, required String scope, required String version})
    : _resource = {'attributes': _attributes(resource)},
      _scope = {'name': scope, 'version': version};
  final Map<String, Object> _resource;
  final Map<String, Object> _scope;

  String logs(List<LogRecord> records) => jsonEncode({
    'resourceLogs': [
      {
        'resource': _resource,
        'scopeLogs': [
          {
            'scope': _scope,
            'logRecords': [
              for (final r in records)
                {
                  'timeUnixNano': '${r.timeMs}000000',
                  'observedTimeUnixNano': '${r.timeMs}000000',
                  'severityNumber': r.severity,
                  'severityText': r.severityText,
                  'eventName': r.name,
                  'body': {'stringValue': r.body},
                  'attributes': _attributes(r.attributes),
                  if (r.span case final s?) ...{'traceId': s.traceId, 'spanId': s.spanId, 'flags': s.sampled ? 1 : 0},
                },
            ],
          },
        ],
      },
    ],
  });

  String spans(List<SpanData> spans) => jsonEncode({
    'resourceSpans': [
      {
        'resource': _resource,
        'scopeSpans': [
          {
            'scope': _scope,
            'spans': [
              for (final s in spans)
                {
                  'traceId': s.context.traceId,
                  'spanId': s.context.spanId,
                  if (s.parentSpanId case final p?) 'parentSpanId': p,
                  'name': s.name,
                  'kind': s.kind,
                  'startTimeUnixNano': '${s.startUs}000',
                  'endTimeUnixNano': '${s.endUs}000',
                  'attributes': _attributes(s.attributes),
                  'status': {'code': s.error ? 2 : 0, if (s.statusMessage case final m?) 'message': m},
                },
            ],
          },
        ],
      },
    ],
  });
}
