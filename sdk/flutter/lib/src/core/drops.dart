import 'dart:async';

import 'guard.dart';
import 'util.dart';

const dropEvent = 'ouo.sdk.dropped';

typedef DropCount = ({String signal, String reason, int count});

/// Counts what the SDK drops, by signal and reason, and reports it as `ouo.sdk.dropped` at most
/// once per second. The report itself is never counted.
class Drops {
  Drops(this._clock, this._guard);
  final Clock _clock;
  final Guard _guard;
  final _pending = <(String, String), int>{};
  final totals = <(String, String), int>{};
  Timer? _timer;

  /// Returns false when there is no session to report on: the counts are kept.
  bool Function(List<DropCount>)? onReport;

  void count(String signal, String reason, [int n = 1]) {
    if (n <= 0) return;
    final key = (signal, reason);
    totals[key] = (totals[key] ?? 0) + n;
    _pending[key] = (_pending[key] ?? 0) + n;
    if (onReport != null) _timer ??= _clock.timer(const Duration(seconds: 1), () => _guard.run('timer.drops', flush));
  }

  void flush() {
    _timer?.cancel();
    _timer = null;
    final report = onReport;
    if (_pending.isEmpty || report == null) return;
    final list = [for (final e in _pending.entries) (signal: e.key.$1, reason: e.key.$2, count: e.value)];
    if (report(list)) _pending.clear();
  }

  void stop() {
    _timer?.cancel();
    _timer = null;
    onReport = null;
  }
}
