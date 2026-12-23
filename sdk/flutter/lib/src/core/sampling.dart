/// The hash every ouo SDK samples with, so a session id gives the same decision everywhere.
/// 32-bit arithmetic, written so it is also exact where ints are doubles (web).
int samplingHash(String s) {
  var h = 0x811c9dc5;
  for (var i = 0; i < s.length; i++) {
    h = _mul(h ^ s.codeUnitAt(i), 0x01000193);
  }
  h = _mul(h ^ (h >>> 16), 0x85ebca6b);
  h = _mul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) & 0xffffffff;
}

int _mul(int a, int b) => ((a & 0xffff) * b + ((((a >>> 16) * (b & 0xffff)) & 0xffff) << 16)) & 0xffffffff;

bool sampled(String sessionId, double rate, String salt) => rate >= 1 || (rate > 0 && samplingHash('$salt:$sessionId') / 4294967296 < rate);

double clampRate(double v, double fallback) => v.isNaN ? fallback : v.clamp(0.0, 1.0);

/// Records sent whatever the sampling says: unhandled exceptions, crashes, hangs, terminations.
bool isBypass(Map<String, Object> a) => a['event.name'] == 'exception' && a['ouo.exception.handled'] == false;
