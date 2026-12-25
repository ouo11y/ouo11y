package dev.ouo.sdk.core

/**
 * Drop counting (spec ERR-7): every record the SDK drops is counted by signal and reason and
 * reported as `ouo.sdk.dropped`, at most once per second. Drop events are never counted as drops, so
 * reporting cannot feed itself. Bounded: signals and reasons are the SDK's own words.
 */
class DropCounter {
  data class Drop(val signal: String, val reason: String, val count: Long)

  private val pending = LinkedHashMap<Pair<String, String>, Long>()
  private val totals = LinkedHashMap<Pair<String, String>, Long>()

  /** Called, outside the lock, when a count waits for a report. */
  @Volatile var onPending: (() -> Unit)? = null

  fun count(signal: String, reason: String, n: Long = 1) {
    if (n <= 0) return
    val key = signal to reason
    synchronized(this) {
      pending[key] = (pending[key] ?: 0) + n
      totals[key] = (totals[key] ?: 0) + n
    }
    onPending?.invoke()
  }

  /** The counts since the last call. */
  @Synchronized
  fun take(): List<Drop> = pending.map { (k, n) -> Drop(k.first, k.second, n) }.also { pending.clear() }

  /** Totals of this run, `signal/reason` to count (diagnostics, tests). */
  @Synchronized
  fun totals(): Map<String, Long> = totals.entries.associate { (k, n) -> "${k.first}/${k.second}" to n }

  companion object {
    const val EVENT = "ouo.sdk.dropped"
  }
}
