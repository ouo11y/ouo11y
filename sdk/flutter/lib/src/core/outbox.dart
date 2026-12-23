import 'dart:async';
import 'dart:io';
import 'dart:math';
import 'dart:typed_data';

import 'drops.dart';
import 'guard.dart';
import 'util.dart';

enum Signal {
  span('traces'),
  log('logs');

  const Signal(this.path);
  final String path;
}

typedef SendResult = ({int status, int? retryAfterMs, int rejected});
typedef Send = Future<SendResult> Function(Signal signal, Uint8List gzipped);

/// No answer (0) and these are tried again; any other status is final.
bool retryable(int status) => status == 0 || status == 429 || status == 502 || status == 503 || status == 504;

class _Item {
  _Item(this.id, this.signal, this.records, this.keep, this.bytes, this.body);
  final int id;
  final Signal signal;
  final int records;

  /// Holds an unhandled error or a crash: evicted last.
  final bool keep;
  final int bytes;

  /// In memory until it is on disk.
  Uint8List? body;

  String get fileName => '${id.toString().padLeft(12, '0')}_${signal.name}_${records}_${keep ? 1 : 0}.gz';

  static final _name = RegExp(r'^(\d{12,18})_(span|log)_(\d{1,9})_([01])\.gz$');
  static _Item? parse(String name, int bytes) {
    final m = _name.firstMatch(name);
    if (m == null) return null;
    return _Item(int.parse(m[1]!), Signal.values.byName(m[2]!), int.parse(m[3]!), m[4] == '1', bytes, null);
  }
}

/// Every OTLP request, written to disk before it is sent and deleted when the Collector has
/// answered. What an outage or a kill leaves is sent first at the next launch, oldest first.
///
/// One file per request; its name holds all there is to know about it, so there is no index to
/// corrupt. Bounded by bytes and entries. No age limit: the wall clock is the user's to move.
class Outbox {
  Outbox({
    required Future<Directory> directory,
    required Send send,
    required Drops drops,
    required Guard guard,
    required Clock clock,
    this.maxBytes = 5 * 1024 * 1024,
    this.maxEntries = 500,
    double Function()? random,
    bool held = false,
  }) : _directory = directory,
       _send = send,
       _held = held,
       _drops = drops,
       _guard = guard,
       _clock = clock,
       _random = random ?? Random().nextDouble {
    _loaded = _load();
  }

  final Future<Directory> _directory;
  late final Directory _dir;
  final Send _send;
  final Drops _drops;
  final Guard _guard;
  final Clock _clock;
  final int maxBytes;
  final int maxEntries;
  final double Function() _random;

  final _items = <_Item>[];
  late final Future<void> _loaded;
  int _next = 1;
  int _failures = 0;
  Timer? _retry;
  Future<void>? _draining;
  _Item? _inFlight;
  bool _stopped = false;

  /// Consent pending or denied: nothing is written or sent.
  bool _held;

  int get length => _items.length;

  Future<void> _load() async {
    _dir = await _directory;
    try {
      await _dir.create(recursive: true);
      await for (final f in _dir.list()) {
        if (f is! File) continue;
        final name = f.uri.pathSegments.last;
        final item = _Item.parse(name, (await f.stat()).size);
        if (item != null) {
          _items.add(item);
        } else if (name.endsWith('.tmp')) {
          await f.delete();
        }
      }
      _items.sort((a, b) => a.id - b.id);
      if (_items.isNotEmpty) _next = _items.last.id + 1;
    } catch (e) {
      _guard.log('delivery: stored requests unreadable', e);
    }
  }

  /// Stores the request, then sends it unless a retry is already waiting.
  Future<void> put(Signal signal, Uint8List gzipped, {required int records, required bool keep}) async {
    await _loaded;
    final item = _Item(_next++, signal, records, keep, gzipped.length, gzipped);
    _items.add(item);
    _enforceBounds();
    if (!_held) await _persist(item);
    if (_retry == null && !_held) unawaited(drain());
  }

  Future<void> _persist(_Item item) async {
    final body = item.body;
    if (body == null) return;
    try {
      final tmp = File('${_dir.path}/${item.fileName}.tmp');
      await tmp.writeAsBytes(body, flush: true);
      // Sent, evicted or withdrawn while it was written: nothing to keep.
      if (_held || !_items.contains(item)) {
        await tmp.delete();
        return;
      }
      await tmp.rename('${_dir.path}/${item.fileName}');
      if (_held || !_items.contains(item)) return await _deleteFile(item);
      item.body = null;
    } catch (e) {
      // Disk full or gone: still sent from memory, but a kill now loses it.
      _drops.count(item.signal.name, 'persistence_failed', item.records);
      _guard.log('delivery: could not store a request', e);
    }
  }

  void _enforceBounds() {
    var bytes = _items.fold(0, (n, i) => n + i.bytes);
    // Never the newest, nor the one being sent.
    final candidates = [..._items.take(_items.length - 1).where((i) => !i.keep), ..._items.take(_items.length - 1).where((i) => i.keep)];
    for (final victim in candidates) {
      if (bytes <= maxBytes && _items.length <= maxEntries) return;
      if (identical(victim, _inFlight)) continue;
      bytes -= victim.bytes;
      _drops.count(victim.signal.name, 'outbox_evicted', victim.records);
      _forget(victim);
    }
  }

  void _forget(_Item item) {
    _items.remove(item);
    unawaited(_deleteFile(item));
  }

  Future<void> _deleteFile(_Item item) async {
    try {
      final f = File('${_dir.path}/${item.fileName}');
      if (await f.exists()) await f.delete();
    } catch (e) {
      _guard.log('delivery: could not delete a request', e);
    }
  }

  /// Sends what waits, oldest first, until it is all sent or one has to be tried again later.
  Future<void> drain() => _draining ??= _guard.runAsync('outbox.drain', _run).whenComplete(() => _draining = null);

  Future<void> _run() async {
    await _loaded;
    if (_held) return;
    _cancelRetry();
    while (!_stopped && !_held && _items.isNotEmpty) {
      final head = _items.first;
      _inFlight = head;
      SendResult res;
      try {
        final body = head.body ?? await _readBody(head);
        if (body == null) {
          _drops.count(head.signal.name, 'outbox_evicted', head.records);
          _forget(head);
          continue;
        }
        res = await _send(head.signal, body);
      } catch (_) {
        res = (status: 0, retryAfterMs: null, rejected: 0);
      } finally {
        _inFlight = null;
      }
      // Consent was withdrawn while it was on its way.
      if (!_items.contains(head)) continue;
      if (res.status >= 200 && res.status < 300) {
        _drops.count(head.signal.name, 'partial_rejected', res.rejected);
        _failures = 0;
        _forget(head);
      } else if (!retryable(res.status)) {
        _drops.count(head.signal.name, 'rejected_status', head.records);
        _guard.log('delivery: refused with HTTP ${res.status}, dropped');
        _forget(head);
      } else {
        _failures++;
        // Full jitter under a doubling ceiling; Retry-After wins, both at most 5 minutes.
        final ceiling = min(1000 * pow(2, min(_failures - 1, 20)).toInt(), 300000);
        final after = res.retryAfterMs;
        final wait = after != null ? min(after, 300000) : (_random() * ceiling).round();
        _guard.log('delivery: HTTP ${res.status}, ${_items.length} waiting, next try in $wait ms');
        _retry = _clock.timer(Duration(milliseconds: wait), () {
          _retry = null;
          unawaited(drain());
        });
        return;
      }
    }
  }

  Future<Uint8List?> _readBody(_Item item) async {
    try {
      return await File('${_dir.path}/${item.fileName}').readAsBytes();
    } catch (_) {
      return null;
    }
  }

  void _cancelRetry() {
    _retry?.cancel();
    _retry = null;
  }

  void hold() {
    _held = true;
    _cancelRetry();
  }

  /// Consent given: what waited in memory is stored, then sent.
  Future<void> release() async {
    await _loaded;
    _held = false;
    for (final item in _items.toList()) {
      if (_held) return;
      await _persist(item);
    }
  }

  /// Consent withdrawn: everything waiting is deleted. Not counted as dropped.
  Future<void> clear() async {
    await _loaded;
    _cancelRetry();
    _failures = 0;
    _items.clear();
    try {
      await for (final f in _dir.list()) {
        if (f is File) await f.delete();
      }
    } catch (e) {
      _guard.log('delivery: could not delete stored requests', e);
    }
  }

  void stop() {
    _stopped = true;
    _cancelRetry();
  }
}
