package dev.ouo.sdk.core

/** Attribute values as they are recorded: String, Boolean, Long, Double, or a List of Strings. */
typealias Attrs = Map<String, Any>

/** `exception.stacktrace` is cut to 25 KiB (the top frames are kept), other strings to 4 KiB (spec REC-8). */
const val MAX_STACKTRACE_BYTES = 25 * 1024
const val MAX_STRING_BYTES = 4 * 1024

/** All attributes of one record stay under 64 KB, the Loki metadata limit (spec REC-8). */
const val MAX_RECORD_ATTRIBUTE_BYTES = 64_000

object Attributes {
  /** JSON documents the readers parse: cutting one would leave unreadable JSON, so only the record total bounds them. */
  private val STRUCTURED = setOf("ouo.crash.frames", "ouo.crash.images", "ouo.last_events")
  private val RESERVED_PREFIXES = listOf("session.", "ouo.")
  private const val FINGERPRINT = "ouo.exception.fingerprint"

  /** Names the app may set on an exception although they are in a reserved prefix. */
  val EXCEPTION_SETTABLE = setOf("ouo.exception.handled")

  fun isReserved(name: String, allowed: Set<String> = emptySet()): Boolean =
    name != FINGERPRINT && name !in allowed && RESERVED_PREFIXES.any(name::startsWith)

  /** What the SDK records for [value]: null for what it cannot (null, NaN, an object). */
  fun value(value: Any?): Any? = when (value) {
    is String, is Boolean, is Long -> value
    is Int, is Short, is Byte -> (value as Number).toLong()
    is Float -> value.toDouble().takeIf { it.isFinite() }
    is Double -> value.takeIf { it.isFinite() }
    is CharSequence, is Char -> value.toString()
    is Enum<*> -> value.name
    else -> null
  }

  /** App-supplied attributes: primitives only; keys in a reserved prefix are dropped and counted (API-3). Never throws. */
  fun fromApp(input: Map<String, *>?, drops: DropCounter?, allowed: Set<String> = emptySet()): Attrs {
    if (input.isNullOrEmpty()) return emptyMap()
    val out = LinkedHashMap<String, Any>()
    try {
      // `Map<String, *>` from Java can hold anything.
      for ((k, v) in input as Map<*, *>) {
        val key = k as? String ?: continue
        val clean = value(v) ?: continue
        if (key.isEmpty()) continue
        if (isReserved(key, allowed)) drops?.count("attribute", "reserved_name") else out[key] = clean
      }
    } catch (e: Exception) {
      // Changed while it was read, or a getter that throws: what was read so far.
    }
    return out
  }

  /** Cuts long strings, then removes the largest attributes until the record is under the total. Returns the names removed. */
  fun truncate(attributes: MutableMap<String, Any>): List<String> {
    var total = 0
    val sizes = ArrayList<Pair<String, Int>>(attributes.size)
    for (e in attributes.entries) {
      val v = e.value
      if (v is String && e.key !in STRUCTURED) {
        val cut = Text.cut(v, if (e.key == "exception.stacktrace") MAX_STACKTRACE_BYTES else MAX_STRING_BYTES)
        if (cut !== v) e.setValue(cut)
      }
      val now = e.value
      val size = e.key.length + when (now) {
        is String -> Text.utf8Length(now)
        is List<*> -> now.sumOf { Text.utf8Length(it.toString()) + 2 }
        else -> 8
      }
      sizes.add(e.key to size)
      total += size
    }
    if (total <= MAX_RECORD_ATTRIBUTE_BYTES) return emptyList()
    val removed = ArrayList<String>()
    for ((key, size) in sizes.sortedByDescending { it.second }) {
      if (total <= MAX_RECORD_ATTRIBUTE_BYTES) break
      attributes.remove(key)
      removed.add(key)
      total -= size
    }
    return removed
  }
}

object Text {
  fun utf8Length(s: String): Int {
    var n = 0
    for (c in s) n += if (c.code < 0x80) 1 else if (c.code < 0x800 || c.isSurrogate()) 2 else 3
    return n
  }

  /** The longest prefix of whole code points that fits in [maxBytes] of UTF-8, followed by "…"; [s] itself when it fits. */
  fun cut(s: String, maxBytes: Int): String {
    if (s.length * 3 <= maxBytes) return s
    var bytes = 0
    var i = 0
    while (i < s.length) {
      val cp = s.codePointAt(i)
      val n = if (cp < 0x80) 1 else if (cp < 0x800) 2 else if (cp < 0x10000) 3 else 4
      if (bytes + n > maxBytes) return s.substring(0, i) + "…"
      bytes += n
      i += Character.charCount(cp)
    }
    return s
  }
}

/**
 * User and session attributes (checklist N94): `ouo.attr.<key>` on every later record. A user's set
 * lives and is persisted with the user; the app's set is in memory and wins on a clash.
 */
object UserAttributes {
  const val PREFIX = "ouo.attr."
  const val MAX_KEYS = 20
  const val MAX_VALUE_CHARS = 128
  // No dots or dashes: Loki rewrites them to `_`, and two keys would become one.
  private val KEY = Regex("^[A-Za-z][A-Za-z0-9_]{0,39}$")

  fun validKey(key: String): Boolean = KEY.matches(key)

  /** The valid entries of [input], at most [max], and how many were left out. */
  fun clean(input: Map<String, *>?, max: Int = MAX_KEYS): Pair<Attrs, Int> {
    val out = LinkedHashMap<String, Any>()
    var refused = 0
    try {
      for ((k, v) in (input ?: emptyMap<String, Any>()) as Map<*, *>) {
        val clean = Attributes.value(v)
        if (k !is String || !validKey(k) || clean == null || out.size >= max) {
          refused++
          continue
        }
        out[k] = if (clean is String) clean.take(MAX_VALUE_CHARS) else clean
      }
    } catch (e: Exception) {
      refused++
    }
    return out to refused
  }
}
