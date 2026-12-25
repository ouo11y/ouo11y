# Datadog bridge specification

Status: **accepted** (2026-12-25), [ADR-0031](../adr/0031-datadog-sdk-bridge.md). Implemented by [`collector/receiver/ouodatadogreceiver`](../../collector/receiver/ouodatadogreceiver/doc.go). What was checked with real SDKs, and what was not, is in section 12.

Where the two agree this spec names the section of the Sentry bridge ([sentry-bridge.md](sentry-bridge.md)) it follows instead of repeating it.

## 1. Scope

Requests of the Datadog browser SDK (RUM, Logs, Session Replay), dd-sdk-ios, dd-sdk-android, and the React Native and Flutter SDKs built on them. A track the bridge does not know is forwarded and not translated.

## 2. What the app changes

`B` is the bridge's public URL, for example `https://dd.example.com`. The client token, the application id and `site` stay.

| SDK | Option | Value |
|---|---|---|
| Browser RUM (with replay), Browser Logs | `proxy`, in each `init` | `B` (the SDK appends `?ddforward=<path and query>`), or a function: ``({ path, parameters }) => `B${path}?${parameters}` `` |
| iOS | `customEndpoint` of `RUM.Configuration`, `Logs.Configuration`, `Trace.Configuration`, `SessionReplay.Configuration` | the full URL: `B/api/v2/rum`, `B/api/v2/logs`, `B/api/v2/spans`, `B/api/v2/replay` |
| Android | `useCustomEndpoint` on the `RumConfiguration`, `LogsConfiguration`, `TraceConfiguration`, `SessionReplayConfiguration` builders | the same four full URLs |
| React Native | `customEndpoint` of the RUM, logs, trace and session replay configuration | **differs per platform**: iOS appends the path, so `B`; Android does not, so the full URL as for Android. Choose with `Platform.select` |
| Flutter | `customEndpoint` of the RUM, logging and session replay configuration | the full URL, as for iOS and Android |

React Native and Flutter are read from their sources, not tested.

**Not redirected by these options** (the SDK keeps talking to Datadog directly, or asks the bridge and is refused; it works without):

| What | Why |
|---|---|
| Remote configuration (`sdk-configuration.<site>`) | another host; the browser SDK has `remoteConfigurationProxy` for it, the mobile SDKs no option. Only used when the app sets a remote configuration id |
| The profiling quota check | the browser SDK asks through the proxy with `ddforwardSubdomain=quota`: another host, answered `404` (section 3.2); the SDK then goes on. Android asks `quota.<site>` directly |
| Android's trace statistics | off by default; `useCustomStatsEndpoint` takes `B/api/v0.2/stats` |

`replica` (a second Datadog the browser SDK sends to) uses the same proxy with a client token of its own: give that token a row of the table, or a passthrough upstream.

## 3. Forwarding

### 3.1 Limits

`max_request_body_size` 20 MiB (`413` above it, not forwarded; the SDKs stop at 10 MiB or less). Of an accepted request at most `max_translate_bytes` (40 MiB) are inflated, over all its parts together (`too_large`), at most 10 000 events are read (`too_many_events`; the spans of all envelopes count together), and none over 1 MiB (`event_too_large`). What a request becomes is bounded too: 64 MiB of records (`output_too_large`), sent in exports of about 8 MiB. There is no write timeout for the whole request: it would count the upload, so a slow phone would get no answer to a batch Datadog had taken. Each write of the answer has `upstream_timeout`.

A record's attributes are at most 48 KiB together, because Loki refuses more than 64 KiB: a stack trace is cut at 32 KiB, 256 native frames are kept, and when the sum is still too much the longest text is cut. The states of views (section 7.1) take at most 128 MiB: above it the oldest are reported early and forgotten.

### 3.2 Target

The target is the request's own path and query, or those in `ddforward`, percent-decoded once. It must be `/api/v<digits>/` followed by letters, digits, `.`, `_`, `-` and `/`, already in its shortest form, with a query of printable ASCII. Anything else, and any request with `ddforwardSubdomain`, is answered `404` and not forwarded. The scheme and host are the project's `upstream`. A path in front of `?ddforward=` is ignored, so the bridge can live under a path of the app's own domain.

Everything else follows [sentry-bridge.md section 2](sentry-bridge.md#2-forwarding): body and query byte for byte, end-to-end headers except `Cookie`, the client address appended to `X-Forwarded-For`, the answer streamed back unchanged. A body that came in chunks (dd-sdk-android) goes on with its `Content-Length`: the bytes are the same, the framing is per hop. A client that hangs up after sending (a beacon) does not cancel the forward.

### 3.3 Answers

| Case | Answer |
|---|---|
| Datadog answered | its answer, unchanged; translated when `2xx` |
| Datadog unreachable, or no headers within `upstream_timeout` (30 s) | `503` with `Access-Control-Allow-Origin: *`; not translated. Every SDK sends the batch again |
| Datadog's answer stops coming for `upstream_timeout` after its headers | cut off there, as when Datadog cuts it; translated by its status |
| unknown or missing client token | forwarded to `passthrough_upstream` and not translated; without one `403` |
| `upstream: none` | `202 {}` (`204` with CORS headers to a preflight), then translated. dd-sdk-android takes only `202` for success |

The client token is read from the header `DD-API-KEY`, else from the query's `dd-api-key`. Browser requests are simple requests, so no preflight is needed; one is forwarded like any other request.

### 3.4 Retries

A request that reached Datadog but whose answer was lost is sent again. The bridge remembers the SHA-256 of the last 20 000 accepted bodies (inflated) and skips a repeat (`duplicate`). Replay is compared per segment, by its session, view, times, record count and number: the mobile SDKs write a segment's JSON anew for every attempt.

## 4. Decoding

gzip and zlib are recognised by their first bytes, whatever the headers say. RUM and spans are one JSON document per line, logs one per line or an array. A field of an unexpected type is read as absent; a line that is no JSON object is counted `malformed`.

**Time.** An event's time is its `date`, on the device's clock. The browser SDK sends `batch_time` with RUM requests; when it differs from the receipt by a minute or more, the difference is applied to the session's events (a smaller one is network time). A time more than 5 minutes after the receipt becomes the receipt. Replay times stay as recorded.

## 5. Resource and common attributes

| ouo attribute | Source |
|---|---|
| `ouo.project.id` (resource) | project table |
| `service.name` (resource) | the table's `service_name`, else the event's `service`, else `unknown_service` |
| `service.version`, `deployment.environment.name` (resource) | `version`, `env` in `ddtags` |
| `ouo.app.build`, `device.model.identifier` (resource, mobile) | `build_version`, `device.model` |
| `ouo.platform` (resource) | `web` when `source` is `browser`, else `mobile` |
| `ouo.rum.mode` (resource) | `datadog` |
| `telemetry.sdk.name`, `.version` (resource) | `datadog-<source>`, the SDK version |
| `os.name`, `os.version` (resource) | `os` |
| `session.id`, `ouo.view.id` | `session.id`, `view.id` as 32 lowercase hex characters |
| `browser.document.url.full` (web) | `view.url`: credentials and query values become `REDACTED`, the fragment is dropped, as in the browser SDK |
| `app.screen.name` (mobile) | `view.name`, except the SDK's own `ApplicationLaunch` and `Background` |
| `enduser.id` (web), `user.id` (mobile) | `usr.id` |
| `ouo.datadog.event_id` | the id of the action, error, resource, long task, vital or view |

An event without a session is translated with `ouo.datadog.session_match = none`. A replay request that arrives before the first view does not name its service: set `service_name` to avoid `unknown_service` on that chunk.

## 6. Sessions

- **`session.start`** with the session's first view (the earliest `date` in the request). `device.id` = `usr.anonymous_id`; `session.previous_id` = the session before it on that device, when known (iOS names the device only from the second view on; the bridge learns it from there); `ouo.datadog.session_sample_rate` as configured in the app.
- **`session.end`** once, on a crash (`crash`) or when a view says `session.is_active: false`: `max_duration` from 4 h, `inactivity` when the last view or action is 14 minutes or more old, else `manual`. Datadog does not name the reason. Readers fold a session without an end by its last activity.
- **Sampling** is the SDK's: what it does not send reaches neither side.
- State: an LRU of `max_sessions` (100 000), TTL 4 h, on average at most 4 views each.

## 7. Events

Every event is counted in `ouo_datadog_events_total{event, translated}`.

### 7.1 `view`, `view_update`

A state is taken in when its `_dd.document_version` is higher than the known one, or the same and it is a full `view` where the known one is an update: Android sends every tenth state and the last one twice, first as an update, and only the full one says that the session is over. A `view_update` (the default on mobile) holds only what changed and is merged into the known state. The state is kept until the view is quiet for `view_idle`, also after it was reported. When the bridge does not have all of it (after a restart, when a view goes on after that, or when an update skips a version, as Android's often do) the record is marked `ouo.datadog.view.partial = true` until the SDK sends a full view, which holds everything. A partial end waits for that view until `view_idle`.

An update that arrives after a newer one is not taken in: the bridge cannot tell which of its values are older. The gap it left has marked the state as partial already.

| When | Record |
|---|---|
| first state, web | `browser.navigation`: `url.full`, `browser.navigation.same_document` for a route change |
| first state, mobile | `navigation`: `url.path` = `/` + name, `ouo.navigation.kind = screen`, `ouo.navigation.from` |
| page first hidden or left (a beacon, or `is_active: false`), web, full page loads only | one `browser.web_vital` each for `ttfb`, `fcp`, `lcp`, `cls`, `inp` |
| the view ends (`is_active: false`), is quiet for `view_idle` (10 min), or the collector stops | `datadog.view` (`ouo.event.custom`), attributes `ouo.datadog.view.*`: `document_version`, `started_at`, `loading_type`, times in ms, counts, memory, CPU, refresh rates; `ouo.datadog.timing.*`, `ouo.datadog.feature_flag.*`. A view that goes on is reported again with a higher version: the highest one counts, and of two with the same version the one that is not `partial` |

### 7.2 `action`

| Datadog | ouo |
|---|---|
| `click` (web) | `browser.user_action.click`: selector, viewport; `ouo.datadog.action.name` only when the app named it (`data-dd-action-name`), never the element's text |
| `tap`, `click`, `swipe`, `scroll` (mobile) | `ui.tap`: `ouo.ui.target`, `ouo.ui.gesture`. Android leaves the name empty: the view's resource id is used, else its class (`action.target.resource_id`, `action.target.classname` beside the action). Flutter's names lose the text in parentheses. React Native names an element by its accessibility label when the app gives no name |
| `custom` | the app's own event under its name (a name of ouo's own gets the prefix `datadog.`), `ouo.event.custom` |
| `application_start` | `ouo.app.start`, once per session |
| `back`, others | `datadog.action.<type>` |
| `frustration.type` | `ouo.user_action.frustration` `rage`, `dead`, `error`, one each |

### 7.3 `error`

| Datadog | ouo |
|---|---|
| any | `exception`: type, message, stack (browser frames written as V8 does, causes as `Caused by:`), `ouo.exception.handled`, `ouo.datadog.error.source`, `.source_type`, `.category`, `.fingerprint` |
| web `source` | `ouo.exception.source`: `custom` is `manual`, `console` is `console`, unhandled is `error` (Datadog does not tell a rejection from a throw) |
| `is_crash` (mobile) | FATAL, `ouo.exception.fatal`, kind `native` or `uncaught`, then `session.end` `crash` on the session that crashed |
| App Hang, ANR | kind `hang`, `ouo.hang.duration_ms` when sent |
| Watchdog Termination | kind `termination`, fatal |
| `source: network` (mobile) | `http.request.failed` and an error span |
| `binary_images` (iOS) | `ouo.crash.frames`, `ouo.crash.images` with the images the stack points into, for symbolication against uploaded dSYMs |

### 7.4 `resource`

Requests (`xhr`, `fetch`, `beacon` on the web; every resource on mobile) become a CLIENT span `HTTP <METHOD>`. With `_dd.trace_id` and `_dd.span_id` it has those ids, the ones the SDK sent to the server; the browser's 64-bit id is padded with zeros as in its `traceparent`. Mobile requests also become `http.request`, or `http.request.failed` from status 500.

Everything else a page loads is counted as not translated, or kept as `browser.resource_timing` with `resource_timing: true`: it is most of a page's events.

### 7.5 `long_task`, `vital`

`datadog.long_task` with its durations. `app_launch` `ttid` is `ouo.app.start`; other launch metrics are `datadog.app_launch.<metric>`; durations and operation steps are records under their own name with `ouo.datadog.duration_ms` and `ouo.datadog.operation.*`.

### 7.6 Logs

`log`, or `console` for the browser's console: message, severity, session, view, error kind, message and stack. The answer text that a failed request's log carries as its stack is dropped.

### 7.7 Spans (mobile tracing)

OpenTelemetry spans with the same ids (high bits from `_dd.p.tid`), parent, times, status, and the app's tags as context.

### 7.8 Context

With `copy_context` (default) up to 32 scalar attributes of the app per action, error, vital, log or span as `ouo.datadog.context.<key>`, strings cut at 1 KiB.

### 7.9 Not translated

`telemetry` (the SDK about itself), `transition`, `timeseries` and unknown types; profiles, flag exposures and trace statistics are forwarded only.

## 8. Replay

One segment becomes one `ouo.replay.chunk` on the Muninn wire ([muninn.md](muninn.md) section 3.1).

| Attribute | Value |
|---|---|
| body | the segment's JSON as sent, compressed again with gzip (the SDKs use zlib, which Muninn does not store) |
| `ouo.replay.format` | `datadog-browser/1`, `datadog-mobile/1` |
| `ouo.replay.id` | the session |
| `ouo.replay.stream.id`, `ouo.replay.sequence` | browser: the view and its own `index_in_view`, so a restart or a late segment changes nothing. Mobile SDKs number nothing: a random stream per view and a counter in the order Datadog accepted the segments |
| `ouo.replay.keyframe`, `ouo.replay.segment.index` | `has_full_snapshot`, the sequence of the latest one; a segment that arrives after a later keyframe has its own |
| `ouo.replay.masked` | `false` only when the view's `privacy.replay_level` is `allow`; `true` when unknown |

A segment over 1 MiB compressed is dropped (`replay_too_large`). Images of mobile replays are uploaded apart from the segments and are dropped (`replay_image`): Muninn has no place for them yet.

## 9. Privacy

Only what sections 5 to 8 name is produced. Never copied: `usr.name`, `usr.email` and other user attributes, `account`, element text, the names the browser SDK derives from it, geo and IP data, query values and fragments of URLs (every text of every record is searched for them, on all platforms), response texts. App-chosen content reaches ouo in custom events and context (`copy_context`), logs, feature flags and in the recording as the SDK masked it.

## 10. Configuration

```yaml
receivers:
  ouodatadog:
    endpoint: 0.0.0.0:4322
    passthrough_upstream: https://browser-intake-datadoghq.com   # optional
    upstream_timeout: 30s
    max_translate_bytes: 41943040
    translate_queue_size: 10000
    translate_queue_bytes: 268435456
    state: { max_sessions: 100000, ttl: 4h, view_idle: 10m }
    projects:
      - client_tokens: ["pub..."]
        upstream: https://browser-intake-datadoghq.com           # or none
        ouo_project_id: web-store
        service_name: ""                                         # optional
        copy_context: true
        resource_timing: false
```

It is a source of `logs/datadog` (to `routing/replay`) and `traces/datadog`. Metrics: `ouo_datadog_requests_total{ouo.project.id, track, outcome, status_code}` (outcome `forwarded`, `passthrough`, `accepted_local`, `rejected`, `upstream_error`), `ouo_datadog_upstream_duration_seconds{track}`, `ouo_datadog_events_total{ouo.project.id, event, translated}`, `ouo_datadog_translate_dropped_total{ouo.project.id, reason}`, `ouo_datadog_queue_bytes`. **One replica.**

## 11. Expected differences between Datadog and ouo

| Topic | Datadog | ouo through the bridge |
|---|---|---|
| Sessions, sampling | decided in the SDK | the same ids |
| Views | the last state | the same, as one record when the view is over |
| Static resources | kept | left out by default |
| Replay | plays | stored; does not play yet |
| Profiles, flags, heatmaps, accounts | Datadog features | not translated |

## 12. Verification

1. **Capture.** browser-rum and browser-logs 7.22.0 (Chromium, Firefox, WebKit), dd-sdk-ios 3.24.0 (iOS 27.0 Simulator) and dd-sdk-android 3.18.0 (Android 15 emulator) drove a scripted journey against a recording fake intake ([`tests/datadog-bridge`](../../tests/datadog-bridge/README.md)). The captures are the golden fixtures under `collector/receiver/ouodatadogreceiver/testdata/golden/`.
2. **Unit tests** (in CI): forwarding against a fake upstream, the targets a request may name, `upstream: none`, every table above, resends, limits on time, memory and state with hostile input, fuzzing of the translator and of the target parser, and golden tests on the captures.
3. **Failure cases** (`npm run failures`): the collector binary with an upstream that is down, slow or answers 429 and 500, oversized, compressed and garbage bodies, unknown tokens, two projects, attempts to use it as an open proxy.
4. **End to end** on an `ouo-env` stack, with a tap before the bridge and the fake intake behind it: every scenario of item 1, and one with the intake away for a while (web). A script works out from what the intake got which records, spans and replay segments ouo must hold, and looks each one up in Loki, Tempo and Muninn by Datadog's id; `libs/ouo-go` then reads the sessions. Numbers: [report](../../project/agents/datadog-bridge/reports/2026-12-25-validation.html).

Not done: a real Datadog intake (no account), React Native and Flutter (sections 2 and 7 say what their source says), physical devices, a player for either replay format.
