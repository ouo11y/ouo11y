import '../config.dart';
import 'guard.dart';

const _redacted = 'REDACTED';

/// Sanitises every URL the SDK records: credentials, query values and the fragment go; then the
/// app's `sanitizeUrl` runs.
class UrlSanitizer {
  UrlSanitizer(OuoPrivacy privacy, this._hook, this._guard) : _allow = privacy.urlQueryAllow.toSet(), _keepFragment = privacy.keepUrlFragment;
  final Set<String> _allow;
  final bool _keepFragment;
  final String Function(String)? _hook;
  final Guard _guard;

  static final _userinfo = RegExp(r'^((?:[a-z][a-z0-9+.-]*:)?//)([^/]*)@', caseSensitive: false);
  static final _inText = RegExp(r'''\b[a-z][a-z0-9+.-]*://[^\s()<>"']+''', caseSensitive: false);
  static final _position = RegExp(r'(:\d+(?::\d+)?)$');

  String call(String url) {
    if (url.isEmpty) return url;
    final redacted = _redact(url);
    final hook = _hook;
    return hook == null ? redacted : _guard.host('sanitizeUrl', () => hook(redacted), redacted)!;
  }

  String _redact(String url) {
    final hash = url.indexOf('#');
    var fragment = hash >= 0 ? url.substring(hash + 1) : null;
    var rest = hash >= 0 ? url.substring(0, hash) : url;
    final q = rest.indexOf('?');
    final query = q >= 0 ? rest.substring(q + 1) : null;
    if (q >= 0) rest = rest.substring(0, q);
    rest = rest.replaceFirstMapped(_userinfo, (m) => '${m[1]}$_redacted:$_redacted@');
    var out = query == null ? rest : '$rest?${_query(query)}';
    if (_keepFragment && fragment != null) {
      final fq = fragment.indexOf('?');
      if (fq >= 0) {
        fragment = '${fragment.substring(0, fq)}?${_query(fragment.substring(fq + 1))}';
      } else if (fragment.contains('=')) {
        fragment = _query(fragment);
      }
      out = '$out#$fragment';
    }
    return out;
  }

  String _query(String query) => query
      .split('&')
      .map((pair) {
        final eq = pair.indexOf('=');
        // No `=`: a bare token cannot be told from a flag, so it goes too.
        if (eq < 0) return pair.isEmpty || _allow.contains(pair) ? pair : _redacted;
        final key = pair.substring(0, eq);
        var name = key;
        try {
          name = Uri.decodeQueryComponent(key);
        } catch (_) {
          // A malformed escape: compared as written.
        }
        return _allow.contains(name) || _allow.contains(key) ? pair : '$key=$_redacted';
      })
      .join('&');

  /// URLs inside a message or a stack trace; a frame's `:line:column` is kept. Dart frames
  /// (`package:`, `dart:`) have no `//` and are left alone.
  String inText(String text) {
    if (!text.contains('://')) return text;
    return text.replaceAllMapped(_inText, (m) {
      final match = m[0]!;
      final position = _position.firstMatch(match)?[1] ?? '';
      return call(match.substring(0, match.length - position.length)) + position;
    });
  }
}
