import 'dart:async';
import 'dart:convert';

import '../config.dart';
import 'attributes.dart';
import 'guard.dart';
import 'sampling.dart';
import 'store.dart';
import 'util.dart';

const sessionKey = 'session';
const userKey = 'user';

class Session {
  Session({
    required this.id,
    required this.startedAt,
    required this.lastActivity,
    this.userId = '',
    this.userAttributes = const {},
    this.serviceVersion,
    this.previousId,
    this.sampled = true,
  });
  final String id;
  final int startedAt;
  int lastActivity;
  String userId;
  Map<String, Object> userAttributes;
  final String? serviceVersion;
  String? previousId;
  final bool sampled;
  int? backgroundAt;
  int? endedAt;
  String? endReason;

  Map<String, Object?> toJson() => {
    'id': id,
    'startedAt': startedAt,
    'lastActivity': lastActivity,
    'userId': userId,
    'userAttributes': userAttributes,
    'serviceVersion': serviceVersion,
    'previousId': previousId,
    'sampled': sampled,
    'backgroundAt': backgroundAt,
    'endedAt': endedAt,
    'endReason': endReason,
  };

  static Session? parse(String? raw) {
    if (raw == null) return null;
    try {
      final j = jsonDecode(raw) as Map<String, Object?>;
      final startedAt = (j['startedAt'] as num).toInt();
      return Session(
          id: j['id'] as String,
          startedAt: startedAt,
          lastActivity: (j['lastActivity'] as num?)?.toInt() ?? startedAt,
          userId: j['userId'] as String? ?? '',
          userAttributes: appAttributes(j['userAttributes'] as Map<String, Object?>?, null),
          serviceVersion: j['serviceVersion'] as String?,
          previousId: j['previousId'] as String?,
          sampled: j['sampled'] as bool? ?? true,
        )
        ..backgroundAt = (j['backgroundAt'] as num?)?.toInt()
        ..endedAt = (j['endedAt'] as num?)?.toInt()
        ..endReason = j['endReason'] as String?;
    } catch (_) {
      return null;
    }
  }
}

/// What the native report of the previous run says about its session.
typedef CrashMarker = ({String sessionId, int at, int? startedAt});

/// The session rules of the client SDK spec, as the React Native SDK has them: activity starts a
/// session, telemetry never does; the earliest of inactivity, maximum duration and background
/// stay ends it; what the previous run left open is ended at the next cold start.
class SessionManager {
  SessionManager({
    required Store store,
    required Clock clock,
    required Guard guard,
    required this.options,
    required this.sampleRate,
    required this.serviceVersion,
    required this.onEvent,
    required this.onRotate,
    OuoUser? user,
  }) : _store = store,
       _clock = clock,
       _guard = guard {
    if (user != null && user.id.isNotEmpty) {
      _user = (id: user.id, attributes: userAttributes(user.attributes, null));
      _userGiven = true;
    }
  }

  final Store _store;
  final Clock _clock;
  final Guard _guard;
  final OuoSessionOptions options;
  final double sampleRate;
  final String serviceVersion;

  /// `session.start` and `session.end`, with their time.
  final void Function(String name, Map<String, Object> attributes, int at) onEvent;
  final void Function(Session next) onRotate;

  Session? _current;
  Session? _last;
  ({String id, Map<String, Object> attributes})? _user;
  bool _userGiven = false;
  bool _suspended = false;
  String? _orphan;
  int _persistedAt = 0;
  Timer? _timer;

  /// The id of the next session, for native code that must know it before the session starts.
  String get firstId => _firstId ??= newId();
  String? _firstId;

  Session? get current => _current;
  Session? get lastEnded => _last;
  String get userId => _user?.id ?? '';
  Map<String, Object> get userAttrs => _user?.attributes ?? const {};

  int get _inactivityMs => options.inactivityTimeout.inMilliseconds;
  int get _maxMs => options.maxDuration.inMilliseconds;
  int get _backgroundMs => options.backgroundTimeout.inMilliseconds;

  /// True while [start] closes what the previous run left open.
  bool closingPrevious = false;

  /// Starts the session, dated [now] (when the app called `init`). [coldStart] is false after a hot
  /// restart: the process lives on, and so does its session.
  Future<void> start({required int now, required bool coldStart, CrashMarker? crash}) async {
    final results = await Future.wait([
      _store.read(sessionKey),
      _store.read(userKey),
    ]).timeout(const Duration(milliseconds: 1500), onTimeout: () => [null, null]);
    final previous = Session.parse(results[0]);
    if (_userGiven) {
      if (_user != null) _persistUser();
    } else {
      _user = _parseUser(results[1]);
    }
    if (_suspended) return;
    if (!coldStart && previous != null && previous.endedAt == null && _expiredReason(previous, now) == null) {
      _current = previous
        ..userId = userId
        ..userAttributes = userAttrs;
      _schedule();
      onRotate(previous);
      return;
    }
    closingPrevious = true;
    if (previous != null) {
      if (previous.endedAt == null) {
        final (reason, at) = _previousEnd(previous, coldStart ? crash : null, now, coldStart);
        _end(previous, reason, at);
      } else {
        _last = previous;
      }
    }
    // The process died before its session reached the disk: rebuilt from the crash report.
    if (coldStart && crash != null && crash.sessionId.isNotEmpty && crash.sessionId != previous?.id) {
      final at = crash.at < now ? crash.at : now;
      final started = crash.startedAt;
      _end(
        Session(
          id: crash.sessionId,
          startedAt: started != null && started <= at ? started : at,
          lastActivity: at,
          userId: userId,
          serviceVersion: serviceVersion,
        ),
        'crash',
        at,
      );
    }
    closingPrevious = false;
    _create(now);
  }

  (String, int) _previousEnd(Session s, CrashMarker? crash, int now, bool coldStart) {
    if (crash != null && (crash.sessionId.isEmpty || crash.sessionId == s.id)) {
      return ('crash', crash.at.clamp(s.startedAt, now < s.startedAt ? s.startedAt : now));
    }
    final reason = _expiredReason(s, now);
    if (reason != null) return (reason, _deadline(s, reason));
    return ('terminated', s.lastActivity < now ? s.lastActivity : now);
  }

  ({String id, Map<String, Object> attributes})? _parseUser(String? raw) {
    if (raw == null) return null;
    try {
      final j = jsonDecode(raw) as Map<String, Object?>;
      final id = j['id'] as String;
      return id.isEmpty ? null : (id: id, attributes: userAttributes(j['attributes'] as Map<String, Object?>?, null));
    } catch (_) {
      return null;
    }
  }

  /// The valid session. Ends one whose time is up; never starts one, except at the maximum
  /// duration with the user present.
  Session? active() {
    final s = _current;
    if (s == null) return null;
    final now = _clock.now();
    final reason = _expiredReason(s, now);
    if (reason == null) return s;
    _expire(s, reason, now);
    return _current;
  }

  /// For an unhandled error while no session is valid: the last session's id, or one made up.
  String lastId() => _current?.id ?? _last?.id ?? (_orphan ??= newId());

  bool? sampledFor(String id) => _current?.id == id
      ? _current!.sampled
      : _last?.id == id
      ? _last!.sampled
      : null;

  /// The user did something: starts a session when there is none.
  void touch() {
    if (_suspended) return;
    final now = _clock.now();
    var s = _current;
    if (s != null) {
      final reason = _expiredReason(s, now);
      if (reason != null) {
        _end(s, reason, _endTime(s, reason, now));
        s = null;
      }
    }
    s ??= _create(now);
    s.lastActivity = now;
    _persist(s, force: false);
  }

  void background() {
    final s = _current;
    if (_suspended || s == null || s.backgroundAt != null) return;
    s.backgroundAt = _clock.now();
    _persist(s);
    _schedule();
  }

  void foreground() {
    if (_suspended) return;
    final s = _current;
    if (s != null) {
      final now = _clock.now();
      final reason = _expiredReason(s, now);
      if (reason == null) {
        s.backgroundAt = null;
      } else {
        _end(s, reason, _endTime(s, reason, now));
      }
    }
    touch();
  }

  void restart() {
    if (_suspended) return;
    final now = _clock.now();
    if (_current case final s?) _end(s, 'manual', now);
    _create(now);
  }

  void shutdown() {
    if (_current case final s?) _end(s, 'shutdown', _clock.now());
    _timer?.cancel();
  }

  void setUser(String id, Map<String, Object> attributes) {
    _user = (id: id, attributes: attributes);
    _userGiven = true;
    _persistUser();
    _userChanged();
  }

  void clearUser() {
    _user = null;
    _userGiven = true;
    unawaited(_store.delete(userKey));
    _userChanged();
  }

  void _persistUser() => unawaited(_store.write(userKey, jsonEncode({'id': _user!.id, 'attributes': _user!.attributes})));

  void _userChanged() {
    final s = _current;
    if (s == null) return;
    s.userId = userId;
    s.userAttributes = userAttrs;
    _persist(s);
  }

  /// Consent withdrawn: the session is forgotten without an end, and none starts until [resume].
  void forget() {
    _suspended = true;
    _timer?.cancel();
    _current = _last = null;
    _orphan = null;
  }

  void resume() => _suspended = false;

  void persistNow() {
    if (_current case final s?) _persist(s);
  }

  void stopTimer() => _timer?.cancel();

  Map<String, int> _deadlines(Session s) => {
    'inactivity': s.lastActivity + _inactivityMs,
    'max_duration': s.startedAt + _maxMs,
    if (s.backgroundAt case final b?) 'background': b + _backgroundMs,
  };

  int _deadline(Session s, String reason) => _deadlines(s)[reason]!;

  int _endTime(Session s, String reason, int now) {
    final d = _deadline(s, reason);
    return d < now ? d : now;
  }

  String? _expiredReason(Session s, int now) {
    final first = _deadlines(s).entries.reduce((a, b) => b.value < a.value ? b : a);
    return now >= first.value ? first.key : null;
  }

  void _expire(Session s, String reason, int now) {
    final present = reason == 'max_duration' && s.backgroundAt == null;
    _end(s, reason, _endTime(s, reason, now));
    if (present) _create(now);
  }

  Session _create(int now) {
    final id = _firstId ?? newId();
    _firstId = null;
    final s = Session(
      id: id,
      startedAt: now,
      lastActivity: now,
      userId: userId,
      userAttributes: userAttrs,
      serviceVersion: serviceVersion,
      previousId: _last?.id,
      sampled: sampled(id, sampleRate, 'session'),
    );
    _current = s;
    _persist(s);
    _schedule();
    // First: native code must know the session before anything can crash in it.
    onRotate(s);
    onEvent('session.start', {
      'session.id': id,
      'ouo.session.started_at': now,
      'ouo.session.sample_rate': sampleRate,
      if (userId.isNotEmpty) 'user.id': userId,
      if (s.previousId case final p?) 'session.previous_id': p,
    }, now);
    return s;
  }

  void _end(Session s, String reason, int at) {
    s
      ..endedAt = at
      ..endReason = reason
      ..backgroundAt = null;
    _last = s;
    if (identical(_current, s)) {
      _current = null;
      _timer?.cancel();
    }
    // Marked as ended, so the next launch does not end it again.
    if (_current == null) _persist(s);
    onEvent('session.end', {
      'session.id': s.id,
      'ouo.session.end_reason': reason,
      'ouo.session.duration_ms': at > s.startedAt ? at - s.startedAt : 0,
      'ouo.session.started_at': s.startedAt,
      'ouo.session.ended_at': at,
      if (s.userId.isNotEmpty) 'user.id': s.userId,
      for (final e in s.userAttributes.entries) 'ouo.attr.${e.key}': e.value,
      if (s.serviceVersion case final v?) 'service.version': v,
      if (s.previousId case final p?) 'session.previous_id': p,
    }, at);
  }

  void _schedule() {
    _timer?.cancel();
    final s = _current;
    if (s == null) return;
    final next = _deadlines(s).values.reduce((a, b) => a < b ? a : b) - _clock.now();
    _timer = _clock.timer(
      Duration(milliseconds: next < 0 ? 0 : next),
      () => _guard.run('timer.session', () {
        final s = _current;
        if (s == null) return;
        final now = _clock.now();
        final reason = _expiredReason(s, now);
        reason == null ? _schedule() : _expire(s, reason, now);
      }),
    );
  }

  void _persist(Session s, {bool force = true}) {
    final now = _clock.now();
    if (!force && (now - _persistedAt).abs() < 5000) return;
    _persistedAt = now;
    unawaited(_store.write(sessionKey, jsonEncode(s.toJson())));
  }
}
