package dev.ouo.sdk.internal

import dev.ouo.sdk.OuoRequest
import dev.ouo.sdk.core.Consent
import dev.ouo.sdk.core.LiveSpan
import dev.ouo.sdk.core.Severity
import dev.ouo.sdk.core.SpanIds
import dev.ouo.sdk.core.matches

/** Requests as CLIENT spans and `http.request` / `http.request.failed` records. */
internal class Requests(private val i: Instance) {
  private val s = i.settings

  fun start(method: String, url: String): OuoRequest {
    if (s.ignoreUrls.matches(url)) return OuoRequest.NOOP
    val m = method.uppercase()
    val live = i.tracer.request(m, url)
    return if (live === LiveSpan.NOOP) OuoRequest.NOOP else OuoRequest(live, i, m, url)
  }

  fun headers(live: LiveSpan, target: String): Map<String, String> {
    if (live.ids == SpanIds.INVALID || !s.propagateTo.matches(target)) return emptyMap()
    val h = linkedMapOf("traceparent" to live.ids.traceparent())
    // The session's id leaves the device only when the user agreed, as in the browser SDK.
    if (s.sessionBaggage && i.pipeline.consent == Consent.GRANTED) i.sessions.active()?.let { h["baggage"] = "session.id=${it.id}" }
    return h
  }

  /** 5xx or no answer is a failed request, 4xx is an answer (ADR-0004). */
  fun end(live: LiveSpan, method: String, url: String, status: Int, error: Throwable?) {
    if (!live.recording) return
    val recorded = i.sanitizer.sanitize(url)
    val a = linkedMapOf<String, Any>("http.request.method" to method, "url.full" to url, "http.response.status_code" to status.toLong())
    if (error == null) live.set("http.response.status_code", status.toLong())
    else {
      a["error.type"] = error.javaClass.name
      live.set("error.type", error.javaClass.name)
      i.errors.span(error, live.ids)
    }
    if (status == 0 || status in 500..599) {
      live.status(2, if (error == null) "HTTP $status" else error.message ?: error.javaClass.name)
      live.set("ouo.http.failed", true)
      i.errors.failedRequest(live.ids)
      i.pipeline.event("http.request.failed", a, Severity.ERROR, body = "$method $recorded", span = live.ids)
    } else if (s.requestEvents) {
      i.pipeline.event("http.request", a, body = "$method $recorded", span = live.ids)
    }
    live.end()
  }

  fun cancel(live: LiveSpan) {
    live.set("error.type", "cancelled")
    live.end()
  }
}
