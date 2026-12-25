package dev.ouo.sdk.okhttp

import dev.ouo.sdk.Ouo
import dev.ouo.sdk.OuoRequest
import okhttp3.Interceptor
import okhttp3.OkHttpClient
import okhttp3.Response

/**
 * Records the requests of an OkHttp client (and of Retrofit, Coil or Apollo on top of it): a span and an
 * event per call, `traceparent` for the backends in `propagateTo`.
 *
 * ```
 * val client = OkHttpClient.Builder().ouo().build()
 * ```
 */
fun OkHttpClient.Builder.ouo(): OkHttpClient.Builder = OuoOkHttp.install(this)

object OuoOkHttp {
  @JvmStatic
  fun install(builder: OkHttpClient.Builder): OkHttpClient.Builder {
    if (builder.interceptors().any { it is CallInterceptor }) return builder
    return builder.addInterceptor(CallInterceptor()).addNetworkInterceptor(HeaderInterceptor())
  }
}

/** One span per call, its retries and redirects included. What the call returns or throws reaches the app unchanged. */
private class CallInterceptor : Interceptor {
  override fun intercept(chain: Interceptor.Chain): Response {
    val request = chain.request()
    val r = Ouo.startRequest(request.method, request.url.toString())
    if (r === OuoRequest.NOOP) return chain.proceed(request)
    val response = try {
      chain.proceed(request.newBuilder().tag(OuoRequest::class.java, r).build())
    } catch (t: Throwable) {
      if (chain.call().isCanceled()) r.cancel() else r.fail(t)
      throw t
    }
    r.end(response.code)
    return response
  }
}

/** The headers, once per hop: a redirect to a host that is not in `propagateTo` gets none, and one the app set is left alone (PRP-3). */
private class HeaderInterceptor : Interceptor {
  override fun intercept(chain: Interceptor.Chain): Response {
    val request = chain.request()
    val r = request.tag(OuoRequest::class.java) ?: return chain.proceed(request)
    val headers = r.headers(request.url.toString())
    if (headers.isEmpty() || request.header("traceparent") != null) return chain.proceed(request)
    val b = request.newBuilder()
    for ((name, value) in headers) {
      val own = if (name == "baggage") request.header(name) else null
      b.header(name, if (own == null) value else "$own,$value")
    }
    return chain.proceed(b.build())
  }
}
