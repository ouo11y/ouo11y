# Capture V1: how current mobile SDKs send analytics

Read on 2026-12-18 from posthog-ios 4.5.11 (`PostHog/PostHogApi.swift` L198-470) and posthog-android 4.3.13 (`internal/PostHogApi.kt`). From source, not from a capture. [endpoints-and-payloads.md](endpoints-and-payloads.md) describes the generation before it (3.x, `/batch`), which is still in the field.

`POST /i/v1/analytics/events`; AI events go to `/i/v1/ai/events` with the same format. Replay (`/s/`) and logs (`/i/v1/logs?token=`) did not move.

| | 3.x `/batch` | V1 |
|---|---|---|
| Token | `api_key` in the body | only `Authorization: Bearer phc_...` |
| Send time | `sent_at` in the body | header `PostHog-Request-Timestamp`, new for every attempt |
| Envelope | `{api_key, batch, sent_at}` | `{created_at, batch}` |
| Session, window | `properties.$session_id`, `$window_id` | event fields `session_id`, `window_id`; not in the properties |
| SDK options | `$process_person_profile`, `$ignore_sent_at` ... in the properties | event field `options`: `process_person_profile`, `disable_skew_correction`, `cookieless_mode`, `product_tour_id` |
| Retry | the batch again | `PostHog-Request-Id` stays, `PostHog-Attempt` counts up |
| Answer | `{"status":"Ok"}` | `{"results":{"<uuid>":{"result":"ok"}}}`, with `drop` and `retry` as the other results |

What a proxy has to know:

- A `2xx` without a readable `results` object makes the SDK **drop the batch**. `{"results":{}}` is a valid answer: an event missing from it counts as delivered.
- After `retry` the SDK resends only those uuids. After `404` it keeps everything and retries, so a proxy that does not serve the path loses nothing but delivers nothing.
- An app's own `token` property (a push token, say) stays in the properties. Do not take it for the project token.
