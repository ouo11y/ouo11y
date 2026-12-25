import 'dart:async';
import 'dart:math';

/// Time and timers, replaced in tests.
class Clock {
  const Clock();
  int now() => DateTime.now().millisecondsSinceEpoch;

  /// Microseconds of a clock that never jumps: for durations.
  int elapsedUs() => _stopwatch.elapsedMicroseconds;
  static final _stopwatch = Stopwatch()..start();

  /// Timers run in the root zone: an app that counts or fakes timers in its own zone does not
  /// see the SDK's.
  Timer timer(Duration delay, void Function() fn) => Zone.root.createTimer(delay, fn);
}

Random _random() {
  try {
    return Random.secure();
  } catch (_) {
    return Random();
  }
}

final Random _rng = _random();

/// [bytes] random bytes as lowercase hex, never all zero.
String randomHex(int bytes) {
  final b = StringBuffer();
  for (var i = 0; i < bytes; i++) {
    b.write((i == 0 ? 1 + _rng.nextInt(255) : _rng.nextInt(256)).toRadixString(16).padLeft(2, '0'));
  }
  return b.toString();
}

/// A UUID v4 without dashes: session, view, feedback and replay ids.
String newId() {
  final h = randomHex(16);
  final variant = ((int.parse(h[16], radix: 16) & 3) | 8).toRadixString(16);
  return '${h.substring(0, 12)}4${h.substring(13, 16)}$variant${h.substring(17)}';
}

/// UTF-8 length of [s] without encoding it.
int utf8Length(String s) {
  var n = 0;
  for (var i = 0; i < s.length; i++) {
    final c = s.codeUnitAt(i);
    n += c < 0x80
        ? 1
        : c < 0x800
        ? 2
        : (c >= 0xd800 && c <= 0xdfff)
        ? 2
        : 3;
  }
  return n;
}

/// The longest prefix of whole characters that fits in [max] UTF-8 bytes, then `…`.
String cutUtf8(String s, int max) {
  if (s.length * 3 <= max) return s;
  var bytes = 0;
  var end = 0;
  for (final r in s.runes) {
    final n = r < 0x80
        ? 1
        : r < 0x800
        ? 2
        : r < 0x10000
        ? 3
        : 4;
    if (bytes + n > max) return '${s.substring(0, end)}…';
    bytes += n;
    end += r > 0xffff ? 2 : 1;
  }
  return s;
}

/// `toString()` of something the app passed; empty when that throws.
String safeString(Object? v) {
  try {
    return v is String ? v : v.toString();
  } catch (_) {
    return '';
  }
}

/// A String is an origin with an optional path prefix. The origin is compared as a whole:
/// `https://api.shop` is not `https://api.shop.evil.example`.
bool propagatesTo(Uri url, List<Pattern> patterns) => patterns.any((p) {
  if (p is! String) return matchesAny('$url', [p]);
  final to = Uri.tryParse(p);
  return to != null &&
      to.host.isNotEmpty &&
      to.scheme == url.scheme &&
      to.host == url.host &&
      to.port == url.port &&
      (to.path == '/' || url.path.startsWith(to.path));
});

bool matchesAny(String url, List<Pattern> patterns) {
  for (final p in patterns) {
    try {
      if (p is String ? url.startsWith(p) : p.allMatches(url).isNotEmpty) return true;
    } catch (_) {
      // A pattern of the app that fails matches nothing.
    }
  }
  return false;
}
