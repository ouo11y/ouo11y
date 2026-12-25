package dev.ouo.sdk

import dev.ouo.sdk.core.Attributes
import dev.ouo.sdk.core.LiveSpan
import dev.ouo.sdk.internal.Instance

/** A span: something that takes time. Safe from any thread; after [end] every call does nothing. */
class OuoSpan internal constructor(internal val live: LiveSpan, private val instance: Instance?) {
  /** 32 hex characters, all zero when the SDK is not running. */
  val traceId: String get() = live.ids.traceId
  val spanId: String get() = live.ids.spanId

  /** The W3C header that makes a backend's spans children of this one. */
  val traceparent: String get() = live.ids.traceparent()

  /** A string, number or boolean. Names starting with `ouo.` or `session.` are the SDK's own and are ignored. */
  fun setAttribute(key: String, value: Any): OuoSpan {
    instance?.guard?.run("span.setAttribute") {
      for ((k, v) in Attributes.fromApp(mapOf(key to value), instance.drops)) live.set(k, v)
    }
    return this
  }

  fun setError(message: String): OuoSpan {
    instance?.guard?.run("span.setError") { live.status(2, message) }
    return this
  }

  /** Marks the span failed and links [error] to it, so its `exception` record carries this trace. */
  fun setError(error: Throwable): OuoSpan {
    instance?.guard?.run("span.setError") {
      live.status(2, error.message ?: error.javaClass.name)
      instance.errors.span(error, live.ids)
    }
    return this
  }

  fun end() {
    instance?.guard?.run("span.end") { live.end() }
  }

  internal companion object {
    val NOOP = OuoSpan(LiveSpan.NOOP, null)
  }
}

/**
 * One HTTP request of a client the SDK has no integration for (`HttpURLConnection`, Cronet, Ktor's
 * other engines): send [headers] with it, then call one of [end], [fail] and [cancel].
 */
class OuoRequest internal constructor(private val live: LiveSpan, private val instance: Instance?, private val method: String, private val url: String) {
  val traceId: String get() = live.ids.traceId
  val spanId: String get() = live.ids.spanId

  /**
   * The headers to add when the request goes to [target] (the redirect's URL after a redirect):
   * `traceparent` for the backends in `propagateTo`, nothing for others.
   */
  @JvmOverloads
  fun headers(target: String = url): Map<String, String> = instance?.guard?.run("request.headers") { instance.requests.headers(live, target) } ?: emptyMap()

  /** The answer's status code. */
  fun end(statusCode: Int) {
    instance?.guard?.run("request.end") { instance.requests.end(live, method, url, statusCode, null) }
  }

  /** No answer: the network failed. */
  fun fail(error: Throwable) {
    instance?.guard?.run("request.fail") { instance.requests.end(live, method, url, 0, error) }
  }

  /** The app gave up on it: not an error. */
  fun cancel() {
    instance?.guard?.run("request.cancel") { instance.requests.cancel(live) }
  }

  internal companion object {
    val NOOP = OuoRequest(LiveSpan.NOOP, null, "", "")
  }
}

enum class OuoLogLevel { TRACE, DEBUG, INFO, WARN, ERROR, FATAL }
