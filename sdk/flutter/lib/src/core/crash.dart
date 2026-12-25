import 'dart:convert';
import 'dart:math';

import 'session.dart';

/// A report native code wrote: a crash or a termination of the previous run, or a hang of this
/// one. The format is that of the React Native SDK (`sdk/react-native/src/crash.ts`).
class NativeReport {
  NativeReport._(this._r, this.mechanism, this.timestampMs, this.sessionId, this.frames, this.images);
  final Map<String, Object?> _r;

  /// `signal`, `nsexception`, `jvm`, `hang` or `termination`.
  final String mechanism;
  final int timestampMs;
  final String sessionId;
  final List<Map<String, Object?>> frames;
  final List<Map<String, Object?>> images;

  /// In place of a session: that run ended after a withdrawn consent, nobody may hear of it.
  static const unwanted = 'consent-withdrawn';

  static NativeReport? parse(Object? raw) {
    if (raw is! String || raw.isEmpty) return null;
    try {
      final r = jsonDecode(raw) as Map<String, Object?>;
      final mechanism = r['mechanism'] as String;
      if (!const {'signal', 'nsexception', 'jvm', 'hang', 'termination'}.contains(mechanism)) return null;
      if (mechanism == 'hang' && (r['hang'] as Map?)?['duration_ms'] is! num) return null;
      List<Map<String, Object?>> list(String key, bool Function(Map<String, Object?>) ok) => [
        for (final f in (r[key] is List ? r[key]! as List : const []))
          if (f is Map<String, Object?> && ok(f)) f,
      ];
      return NativeReport._(
        r,
        mechanism,
        (r['timestamp_ms'] as num).toInt(),
        r['session_id'] is String ? r['session_id']! as String : '',
        list('frames', (f) => f['instruction_addr'] is String || (f['module'] is String && f['function'] is String)),
        list('images', (i) => i['image_addr'] is String),
      );
    } catch (_) {
      return null;
    }
  }

  Map<String, Object?> _map(String key) => _r[key] is Map<String, Object?> ? _r[key]! as Map<String, Object?> : const {};

  CrashMarker get marker {
    final s = _r['session_started_ms'];
    return (sessionId: sessionId, at: timestampMs, startedAt: s is num && s > 0 ? s.toInt() : null);
  }

  String get _cause {
    final c = _map('termination')['cause'];
    return const {'memory', 'cpu', 'launch_timeout', 'watchdog'}.contains(c) ? c! as String : 'unknown';
  }

  (String, String) get _title {
    final e = _map('exception');
    final reason = '${e['reason'] ?? ''}';
    String name(String fallback) => e['name'] is String && e['name'] != '' ? e['name']! as String : fallback;
    switch (mechanism) {
      case 'hang':
        final h = _map('hang');
        return (
          'AppHang',
          'App hanging for ${((h['duration_ms']! as num) / 1000).toStringAsFixed(1)} s${h['fully_blocking'] == true ? '' : ' (not fully blocking)'}',
        );
      case 'termination':
        return ('WatchdogTermination', 'The app was terminated in the foreground without a crash report (cause: $_cause)');
      case 'nsexception':
        return (name('NSException'), reason);
      case 'jvm':
        return (name('java.lang.Throwable'), reason);
      default:
        final s = _map('signal');
        final signal = '${s['name'] ?? 'signal'}';
        final address = s['address'];
        return (
          signal,
          [
            '${s['mach_exception'] ?? 'EXC_CRASH'} ($signal)',
            if (s['code_name'] is String) s['code_name'],
            if (address is String && (signal == 'SIGSEGV' || signal == 'SIGBUS')) 'at $address',
          ].join(' '),
        );
    }
  }

  static BigInt? _hex(Object? h) => h is String && h.startsWith('0x') ? BigInt.tryParse(h.substring(2), radix: 16) : null;
  static String _basename(Object? path) => '$path'.substring('$path'.lastIndexOf('/') + 1);

  /// An Apple crash report (iOS) or a Java stack trace (Android): both read without symbols.
  String get stack {
    final (type, message) = _title;
    final main = _map('thread')['main'];
    final thread = main == true
        ? 'main thread'
        : main == false
        ? 'background thread'
        : 'crashed thread';
    final arch = _r['arch'];
    final what = mechanism == 'hang' || mechanism == 'termination' ? 'hung' : 'crashed';
    final lines = ['$type: $message'.trim(), 'Thread ($thread) $what${arch is String && arch.isNotEmpty ? ', $arch' : ''}:'];
    if (frames.any((f) => f['instruction_addr'] is! String)) {
      for (final f in frames) {
        final file = f['filename'];
        final line = f['lineno'];
        lines.add(
          '    at ${f['module'] ?? '?'}.${f['function'] ?? '?'}(${file is String ? '$file${line is num ? ':${line.toInt()}' : ''}' : 'Unknown Source'})',
        );
      }
      return lines.join('\n');
    }
    final byAddress = {for (final i in images) i['image_addr']: i};
    for (final (i, f) in frames.indexed) {
      final image = byAddress[f['image_addr']];
      final address = _hex(f['instruction_addr']);
      final base = _hex(f['image_addr']);
      final at = address == null ? '${f['instruction_addr']}' : '0x${address.toRadixString(16).padLeft(16, '0')}';
      final offset = address != null && base != null ? ' ${f['image_addr']} + ${address - base}' : '';
      lines.add('${'$i'.padRight(4)}${(image == null ? '???' : _basename(image['code_file'])).padRight(32)}$at$offset');
    }
    if (images.isNotEmpty) {
      lines.addAll(['', 'Binary Images:']);
      for (final i in images) {
        final start = _hex(i['image_addr']);
        final size = i['image_size'];
        final end = start == null ? '?' : '0x${(start + BigInt.from(max(0, (size is num ? size.toInt() : 0) - 1))).toRadixString(16)}';
        lines.add('${i['image_addr']} - $end ${_basename(i['code_file'])} ${arch ?? ''} <${'${i['debug_id'] ?? ''}'.toLowerCase()}> ${i['code_file']}');
      }
    }
    return lines.join('\n');
  }

  Map<String, Object> get attributes {
    final (type, message) = _title;
    final kind = mechanism == 'hang' || mechanism == 'termination' ? mechanism : 'native';
    final h = _map('hang');
    final s = _map('signal');
    return {
      'exception.type': type,
      'exception.message': message,
      'ouo.exception.fatal': kind != 'hang',
      'ouo.exception.handled': false,
      'ouo.exception.kind': kind,
      if (kind == 'termination') 'ouo.termination.cause': _cause,
      // A termination has a stack only when the app died while it hung.
      if (kind != 'termination' || frames.isNotEmpty) ...{
        'exception.stacktrace': stack,
        'ouo.crash.mechanism': mechanism,
        'ouo.crash.timestamp': timestampMs,
        'ouo.crash.frames': jsonEncode(frames),
        'ouo.crash.images': jsonEncode(images),
      },
      if (h['duration_ms'] case final num d) ...{'ouo.hang.duration_ms': d, 'ouo.hang.fully_blocking': h['fully_blocking'] == true},
      if (sessionId.isNotEmpty) 'session.id': sessionId,
      if (_r['arch'] case final String a when a.isNotEmpty) 'ouo.crash.arch': a,
      if (s['name'] case final String n) 'ouo.crash.signal': n,
      if (s['mach_exception'] case final String m) 'ouo.crash.mach_exception': m,
      if (s['address'] case final String a) 'ouo.crash.address': a,
      if (_map('thread')['main'] case final bool m) 'ouo.crash.thread_main': m,
    };
  }
}
