# Retries and duplicates

| SDK | Retries | Gives up |
|---|---|---|
| Browser | 408, 429, 5xx, and a connection error while `navigator.onLine` is false; tracks with the policy `MINIMIZE_DATA_LOSS` also one while online, once the endpoint has answered before | every other status; with `MINIMIZE_DUPLICATES` a connection error while online (source: `sendWithRetryStrategy.ts`) |
| iOS, Android | 408, 429, 500, 502, 503, 504, 507, network errors | everything else, `200` included |

So a proxy that cannot reach Datadog must answer `503` with `Access-Control-Allow-Origin`: dropping the connection, as the Sentry and PostHog bridges do, loses the browser's batch.

**Recognising a repeat.**

- RUM, logs, spans: the inflated body is the same. The query is not (`_dd.retry_count`, `batch_time` stay in the browser; mobile adds `ddtags=retry_count:N,retry_after:<status>`), nor is `DD-REQUEST-ID`. `DD-IDEMPOTENCY-KEY` is the SHA-1 of the inflated body, on mobile RUM only.
- Browser replay: the same segment in a new multipart boundary.
- Mobile replay: nothing is byte-identical. The segments are written again, and iOS writes JSON keys in random order. The metadata beside a segment (session, view, start, end, record count) identifies it.
