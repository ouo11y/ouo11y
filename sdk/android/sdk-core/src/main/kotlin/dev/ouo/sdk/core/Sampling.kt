package dev.ouo.sdk.core

/**
 * Deterministic session sampling, the rule every ouo SDK and the server share: a session is in the
 * sample of `rate` for a decision `salt` when `fmix32(fnv1a32(salt + ":" + id)) / 2^32 < rate`.
 * FNV-1a over UTF-16 code units, then MurmurHash3's finalizer.
 */
object Sampling {
  const val SESSION = "session"
  const val REPLAY = "replay"
  const val REPLAY_ON_ERROR = "replay_on_error"

  fun hash(s: String): Long {
    var h = 0x811c9dc5.toInt()
    for (c in s) h = (h xor c.code) * 0x01000193
    h = (h xor (h ushr 16)) * 0x85ebca6b.toInt()
    h = (h xor (h ushr 13)) * 0xc2b2ae35.toInt()
    return (h xor (h ushr 16)).toLong() and 0xffffffffL
  }

  fun sampled(id: String, rate: Double, salt: String): Boolean =
    if (rate >= 1) true else if (!(rate > 0)) false else hash("$salt:$id") / 4294967296.0 < rate

  /**
   * The bypass set (spec SMP-5): the records an unsampled session still sends, and the last ones the
   * offline store evicts: every `exception` nobody handled (crashes, hangs, terminations).
   */
  fun isBypass(attributes: Attrs): Boolean =
    attributes["event.name"] == "exception" && attributes["ouo.exception.handled"] == false
}
