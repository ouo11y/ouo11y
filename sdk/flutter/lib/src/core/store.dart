import 'dart:async';
import 'dart:io';

import 'guard.dart';

/// Small records kept between launches (session, user, error context), one file each.
///
/// While consent is pending or denied nothing is written: values wait in memory, and reads see
/// them first. Operations run one after the other, so the last write wins.
class Store {
  Store(this._dir, this._log, {required bool persist}) : _persist = persist;
  final Future<Directory> _dir;
  final DebugLog _log;
  bool _persist;
  final _overlay = <String, String?>{};
  Future<void> _tail = Future.value();

  Future<File> _file(String key) async => File('${(await _dir).path}/$key.json');

  Future<String?> read(String key) {
    if (_overlay.containsKey(key)) return Future.value(_overlay[key]);
    return _serial(() async {
      final f = await _file(key);
      return await f.exists() ? await f.readAsString() : null;
    });
  }

  Future<void> write(String key, String value) {
    if (!_persist) {
      _overlay[key] = value;
      return Future.value();
    }
    return _serial(() async {
      final dir = await _dir;
      await dir.create(recursive: true);
      // Replaced in one step: a kill leaves the old value or the new one, never half of it.
      final tmp = File('${dir.path}/$key.tmp');
      await tmp.writeAsString(value);
      await tmp.rename('${dir.path}/$key.json');
    });
  }

  Future<void> delete(String key) {
    if (!_persist) {
      _overlay[key] = null;
      return Future.value();
    }
    return _delete(key);
  }

  Future<void> _delete(String key) => _serial(() async {
    final f = await _file(key);
    if (await f.exists()) await f.delete();
  });

  /// Consent given: what waited is written, later writes go through.
  Future<void> allow() async {
    if (_persist) return;
    _persist = true;
    final held = Map.of(_overlay);
    _overlay.clear();
    for (final e in held.entries) {
      final v = e.value;
      await (v == null ? _delete(e.key) : write(e.key, v));
    }
  }

  /// Consent withdrawn: later writes wait in memory again and [keys] are deleted from disk.
  Future<void> withdraw(Iterable<String> keys) async {
    _persist = false;
    _overlay.clear();
    for (final k in keys) {
      await _delete(k);
    }
  }

  /// A failing disk is the device's problem: logged, answered with null.
  Future<T?> _serial<T>(Future<T?> Function() op) {
    final done = _tail
        .then((_) => op())
        .then<T?>(
          (v) => v,
          onError: (Object e) {
            _log('storage', e);
            return null;
          },
        );
    _tail = done;
    return done;
  }
}
