package dev.ouo.sdk.core

/** Where a request goes, for the span's attributes. */
data class ParsedUrl(val scheme: String, val host: String, val port: Int?, val path: String)

/**
 * URL sanitising (spec PRV-10, PRV-11), once, where the SDK records a URL: credentials become
 * `REDACTED:REDACTED@`, every query value (and a query part without `=`) becomes `REDACTED` unless
 * its key is allowed, the fragment is removed (or sanitised like a query when kept), then the app's
 * hook runs on the result. The request itself is never touched.
 */
class UrlSanitizer(
  queryAllow: Collection<String> = emptyList(),
  private val keepFragment: Boolean = false,
  private val hook: ((String) -> String?)? = null,
  private val guard: Guard? = null,
) {
  private val allow = queryAllow.toSet()

  fun sanitize(url: String): String {
    if (url.isEmpty()) return url
    val redacted = redact(url)
    val h = hook ?: return redacted
    return (if (guard != null) guard.host("sanitizeUrl") { h(redacted) } else h(redacted)) ?: redacted
  }

  /** Sanitises every URL inside a text (a stack trace, an error message); a `:line:column` suffix is kept. */
  fun sanitizeText(text: String): String {
    if (!text.contains("://")) return text
    return URL_IN_TEXT.replace(text) { m ->
      val position = POSITION.find(m.value)?.value ?: ""
      sanitize(m.value.removeSuffix(position)) + position
    }
  }

  private fun redact(url: String): String {
    val hash = url.indexOf('#')
    val fragment = if (hash >= 0) url.substring(hash + 1) else null
    var rest = if (hash >= 0) url.substring(0, hash) else url
    val q = rest.indexOf('?')
    val query = if (q >= 0) rest.substring(q + 1) else null
    if (q >= 0) rest = rest.substring(0, q)
    var out = redactUserInfo(rest)
    if (query != null) out += "?" + sanitizeQuery(query)
    if (keepFragment && fragment != null) {
      val fq = fragment.indexOf('?')
      out += "#" + when {
        fq >= 0 -> fragment.substring(0, fq) + "?" + sanitizeQuery(fragment.substring(fq + 1))
        fragment.contains('=') -> sanitizeQuery(fragment)
        else -> fragment
      }
    }
    return out
  }

  /** `scheme://user:password@host`, also scheme-relative: the userinfo ends at the last `@` of the authority. */
  private fun redactUserInfo(url: String): String {
    val start = AUTHORITY.find(url)?.range?.last?.plus(1) ?: return url
    val end = url.indexOf('/', start).let { if (it < 0) url.length else it }
    val at = url.lastIndexOf('@', end - 1)
    return if (at < start) url else url.substring(0, start) + "$REDACTED:$REDACTED@" + url.substring(at + 1)
  }

  private fun sanitizeQuery(query: String): String =
    query.split('&').joinToString("&") { pair ->
      val eq = pair.indexOf('=')
      // No `=`: a bare token (a signed blob, a flag) cannot be told from a value.
      if (eq < 0) return@joinToString if (pair.isEmpty() || pair in allow) pair else REDACTED
      val key = pair.substring(0, eq)
      val name = try {
        java.net.URLDecoder.decode(key, "UTF-8")
      } catch (e: Exception) {
        key
      }
      if (name in allow || key in allow) pair else "$key=$REDACTED"
    }

  companion object {
    const val REDACTED = "REDACTED"
    private val AUTHORITY = Regex("^(?:[a-zA-Z][a-zA-Z0-9+.-]*:)?//")
    private val URL_IN_TEXT = Regex("\\b[a-zA-Z][a-zA-Z0-9+.-]*://[^\\s()<>\"']+")
    private val POSITION = Regex(":\\d+(?::\\d+)?$")
    private val ABSOLUTE = Regex("^([a-zA-Z][a-zA-Z0-9+.-]*)://([^/?#]*)([^?#]*)")

    fun parse(url: String): ParsedUrl? {
      val m = ABSOLUTE.find(url) ?: return null
      val scheme = m.groupValues[1].lowercase()
      val authority = m.groupValues[2].substringAfterLast('@')
      // `[::1]:8080` keeps its brackets.
      val colon = authority.indexOf(':', maxOf(0, authority.indexOf(']')))
      val host = if (colon >= 0) authority.substring(0, colon) else authority
      val port = (if (colon >= 0) authority.substring(colon + 1).toIntOrNull() else null)
        ?: when (scheme) { "https" -> 443; "http" -> 80; else -> null }
      return ParsedUrl(scheme, host, port, m.groupValues[3].ifEmpty { "/" })
    }
  }
}

/** One entry of `propagateTo` / `ignoreUrls`: a URL prefix, or a regular expression found anywhere in the URL. */
sealed class UrlMatcher {
  abstract fun matches(url: String): Boolean

  /**
   * A prefix with a host matches that host alone, whatever the URL looks like
   * (`https://api.shop.test.evil.example`, `https://api.shop.test:x@evil.example`), so a
   * `traceparent` never leaves for another one (PRP-1). A prefix without a port matches any port.
   */
  class Prefix(private val prefix: String) : UrlMatcher() {
    private class Parts(val scheme: String, val host: String, val port: String, val default: String, val rest: String)

    private val own = parts(prefix)

    override fun matches(url: String): Boolean {
      if (own == null) return prefix.isNotEmpty() && url.startsWith(prefix)
      val u = parts(url) ?: return false
      return u.host.isNotEmpty() && u.scheme.equals(own.scheme, true) && u.host.equals(own.host, true) &&
        (own.port.isEmpty() || u.port.ifEmpty { u.default } == own.port) && u.rest.startsWith(own.rest)
    }

    private companion object {
      val PARTS = Regex("^([a-zA-Z][a-zA-Z0-9+.-]*)://(?:[^/?#]*@)?(\\[[^]/?#]*]|[^/?#:]*)(?::([^/?#]*))?(.*)$", RegexOption.DOT_MATCHES_ALL)

      fun parts(url: String): Parts? {
        // Clients disagree on where a host with a backslash ends.
        if ('\\' in url.substringBefore('?')) return null
        val (scheme, host, port, rest) = PARTS.find(url)?.destructured ?: return null
        val default = when (scheme.lowercase()) { "https" -> "443"; "http" -> "80"; else -> "" }
        return Parts(scheme, host, port, default, if (rest.startsWith("/")) rest else "/$rest")
      }
    }
  }

  class Pattern(private val regex: Regex) : UrlMatcher() {
    override fun matches(url: String): Boolean = regex.containsMatchIn(url)
  }

  companion object {
    fun of(patterns: Collection<*>): List<UrlMatcher> = patterns.mapNotNull {
      when (it) {
        is String -> if (it.isBlank()) null else Prefix(it.trim())
        is Regex -> Pattern(it)
        is java.util.regex.Pattern -> Pattern(it.toRegex())
        else -> null
      }
    }
  }
}

fun List<UrlMatcher>.matches(url: String): Boolean = any { it.matches(url) }
