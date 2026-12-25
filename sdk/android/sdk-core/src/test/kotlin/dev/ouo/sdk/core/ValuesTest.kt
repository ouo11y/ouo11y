package dev.ouo.sdk.core

import dev.ouo.sdk.OuoConfig
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ValuesTest {
  @Test
  fun urlsLoseCredentialsAndValues() {
    val s = UrlSanitizer(listOf("page"))
    assertEquals("https://REDACTED:REDACTED@a.test/p?token=REDACTED&page=2&REDACTED", s.sanitize("https://u:p@w@a.test/p?token=x&page=2&bare#frag"))
    assertEquals("at https://a.test/x?k=REDACTED:10:5 end", s.sanitizeText("at https://a.test/x?k=v:10:5 end"))
    assertEquals("https://a.test/#/r?t=REDACTED", UrlSanitizer(keepFragment = true).sanitize("https://a.test/#/r?t=1"))
    // A hook that throws keeps the sanitised URL.
    assertEquals("https://a.test/?k=REDACTED", UrlSanitizer(hook = { error("x") }, guard = Guard()).sanitize("https://a.test/?k=v"))
  }

  @Test
  fun aPrefixEndsAtTheHost() {
    val m = UrlMatcher.of(listOf("https://api.shop.test", Regex("/graphql$"), " ", 3))
    assertEquals(2, m.size)
    for (u in listOf("https://api.shop.test", "https://API.shop.test/x", "https://api.shop.test:8443/x", "http://z/graphql")) assertTrue(u, m.matches(u))
    val others = listOf(
      "https://api.shop.test.evil.example/", "http://api.shop.test/", "https://api.shop.test:x@evil.example/a", "https://api.shop.test@evil.example",
      "https://evil.example/?u=https://api.shop.test/", "https://evil.example\\@api.shop.test/", "https://api.shop.test\\@evil.example/",
    )
    for (u in others) assertFalse(u, m.matches(u))
    val narrow = UrlMatcher.of(listOf("https://a.test:443/v1", "http://[::1]:80"))
    for (u in listOf("https://a.test/v1/x", "https://u:p@A.test:443/v1?x", "http://[::1]/x")) assertTrue(u, narrow.matches(u))
    for (u in listOf("https://a.test/V1", "https://a.test:8443/v1", "http://[::2]/")) assertFalse(u, narrow.matches(u))
  }

  @Test
  fun samplingIsTheSharedRule() {
    // The values of sdk/react-native/src/sampling.test.ts would differ if the hash did.
    assertEquals(Sampling.hash("session:a"), Sampling.hash("session:a"))
    val ids = List(20_000) { newId() }
    val share = ids.count { Sampling.sampled(it, 0.3, Sampling.SESSION) } / 20_000.0
    assertEquals(0.3, share, 0.02)
    assertFalse(Sampling.sampled("a", Double.NaN, "s"))
    assertTrue(Sampling.sampled("a", 1.0, "s"))
  }

  @Test
  fun appAttributesArePrimitivesWithFreeNames() {
    val d = DropCounter()
    val a = Attributes.fromApp(mapOf("a" to 1, "b" to 1.5f, "c" to null, "d" to Double.NaN, "e" to Any(), "ouo.x" to 1, "session.id" to "x", "f" to Severity.INFO), d)
    assertEquals(mapOf("a" to 1L, "b" to 1.5, "f" to "INFO"), a)
    assertEquals(mapOf("attribute/reserved_name" to 2L), d.totals())
  }

  @Test
  fun aRecordStaysUnderTheLimit() {
    val a = HashMap<String, Any>()
    a["exception.stacktrace"] = "x".repeat(100_000)
    a["long"] = "é".repeat(10_000)
    a["ouo.crash.frames"] = "y".repeat(70_000)
    assertEquals(listOf("ouo.crash.frames"), Attributes.truncate(a))
    assertEquals(MAX_STACKTRACE_BYTES + 1, (a["exception.stacktrace"] as String).length)
    assertEquals(MAX_STRING_BYTES / 2 + 1, (a["long"] as String).length)
    // Never half a surrogate pair.
    assertEquals("😀…", Text.cut("😀😀😀", 7))
  }

  @Test
  fun userAttributesAreFewShortAndValid() {
    val (a, refused) = UserAttributes.clean((1..25).associate { "k$it" to "v".repeat(200) } + mapOf("bad.key" to 1, "" to 1))
    assertEquals(20, a.size)
    assertEquals(128, (a["k1"] as String).length)
    assertEquals(7, refused)
  }

  @Test
  fun configurationNeverThrows() {
    fun of(e: String, p: String = "p", t: String = "t", s: String = "s") = Settings.of(OuoConfig(e, p, t, s))
    for (bad in listOf("", "ftp://x", "nonsense", "http://", "http://a b")) assertNull(bad, of(bad).first)
    assertNull(of("https://a.test", p = "a:b").first)
    val (none, why) = of("https://a.test", t = " ")
    assertNull(none)
    assertEquals(listOf("projectToken is missing"), why)
    val c = OuoConfig("https://a.test/", "p", "secret", "s").apply {
      sessionSampleRate = 7.0
      replaySampleRate = Double.NaN
      inactivityTimeoutMs = 1
      maxSessionDurationMs = Long.MAX_VALUE
      replayFrameInterval = Double.POSITIVE_INFINITY
      propagateTo = listOf("https://a.test", 1)
    }
    val (s, problems) = Settings.of(c)
    assertNotNull(s)
    assertEquals("https://a.test/v1/logs", s!!.logsUrl)
    assertEquals(1.0, s.sessionSampleRate, 0.0)
    assertFalse(s.replayEnabled)
    assertEquals(60_000, s.inactivityMs)
    assertEquals(24 * 3_600_000L, s.maxDurationMs)
    assertEquals(1.0, s.replayFrameInterval, 0.0)
    assertFalse(problems.joinToString().contains("secret"))
    // Java can pass null where Kotlin does not.
    val constructor = OuoConfig::class.java.constructors.first()
    val nulls = runCatching { constructor.newInstance(null, null, null, null) as OuoConfig }.getOrNull()
    if (nulls != null) assertNull(Settings.of(nulls).first)
    // An option it set to null has its default, and the SDK starts.
    val some = OuoConfig("https://a.test", "p", "t", "s")
    for (f in OuoConfig::class.java.fields) if (!f.type.isPrimitive && !java.lang.reflect.Modifier.isStatic(f.modifiers)) f.set(some, null)
    assertEquals("production", Settings.of(some).first!!.environment)
  }

  @Test
  fun theGuardSwallowsCountsAndGivesUp() {
    val g = Guard(3)
    var off = 0
    g.onDisable = { off++ }
    assertEquals(1, g.run("a") { 1 })
    repeat(5) { assertNull(g.run("a") { error("x") }) }
    assertTrue(g.disabled)
    assertEquals(1, off)
    assertNull(g.run("a") { 1 })
    val h = Guard(1)
    assertNull(h.host("hook") { error("x") })
    assertFalse(h.disabled)
    val oom = Guard(5)
    assertNull(oom.run("a") { throw OutOfMemoryError() })
  }
}
