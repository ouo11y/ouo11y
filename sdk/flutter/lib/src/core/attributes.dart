import '../config.dart';
import 'drops.dart';
import 'util.dart';

const maxStackBytes = 25 * 1024;
const maxStringBytes = 4 * 1024;

/// All attributes of one record stay under Loki's metadata limit.
const maxRecordBytes = 64 * 1000;

/// JSON documents a reader parses: cutting one would leave unreadable JSON.
const _structured = {'ouo.crash.frames', 'ouo.crash.images', 'ouo.last_events'};

bool isReservedName(String name) => (name.startsWith('session.') || name.startsWith('ouo.')) && name != 'ouo.exception.fingerprint';

/// The value as OTLP can carry it, or null.
Object? primitive(Object? v) => switch (v) {
  String() || bool() || int() => v,
  double() when v.isFinite => v,
  _ => null,
};

/// The app's attributes: primitives only, reserved names dropped and counted.
Map<String, Object> appAttributes(Attributes? input, Drops? drops, {Set<String> allow = const {}}) {
  final out = <String, Object>{};
  if (input == null) return out;
  try {
    input.forEach((k, v) {
      final p = primitive(v);
      if (p == null) return;
      if (isReservedName(k) && !allow.contains(k)) {
        drops?.count('attribute', 'reserved_name');
      } else {
        out[k] = p;
      }
    });
  } catch (_) {
    // A map that throws while it is read: what was read so far.
  }
  return out;
}

final _attrKey = RegExp(r'^[A-Za-z][A-Za-z0-9_]{0,39}$');
const maxUserAttributes = 20;

/// `setUser` and `setAttributes` values (N94): short keys, short values, at most 20.
Map<String, Object> userAttributes(Attributes? input, Drops? drops) {
  final out = <String, Object>{};
  if (input == null) return out;
  try {
    input.forEach((k, v) {
      final p = primitive(v);
      if (p == null || !_attrKey.hasMatch(k) || out.length >= maxUserAttributes) {
        drops?.count('attribute', 'invalid');
      } else {
        out[k] = p is String && p.length > 128 ? p.substring(0, 128) : p;
      }
    });
  } catch (_) {
    // As above.
  }
  return out;
}

/// Cuts long strings, then removes the largest attributes until the record fits.
void truncateAttributes(Map<String, Object> a) {
  var total = 0;
  final sizes = <String, int>{};
  for (final k in a.keys.toList()) {
    final v = a[k]!;
    var size = 8;
    if (v is String) {
      final cut = k == 'exception.stacktrace'
          ? cutUtf8(v, maxStackBytes)
          : _structured.contains(k)
          ? v
          : cutUtf8(v, maxStringBytes);
      if (!identical(cut, v)) a[k] = cut;
      size = utf8Length(cut);
    }
    total += sizes[k] = size + k.length;
  }
  if (total <= maxRecordBytes) return;
  final largest = sizes.entries.toList()..sort((x, y) => y.value - x.value);
  for (final e in largest) {
    if (total <= maxRecordBytes) return;
    a.remove(e.key);
    total -= e.value;
  }
}
