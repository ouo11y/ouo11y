# PostHog bridge specification

Status: **draft** (2026-12-18), [ADR-0030](../adr/0030-posthog-sdk-bridge.md). Not implemented yet. Items marked **(verify)** come from reading SDK source or from one web capture ([kb](../../project/kb/vendor-internals/posthog/index.md)) and are settled from real captures before this spec becomes normative; the session that settles one replaces the mark with what it observed.

Scope: requests from posthog-js (web), posthog-ios, posthog-android, and the React Native and Flutter SDKs built on them. Server SDKs are forwarded and not translated.

The bridge follows the Sentry bridge ([sentry-bridge.md](sentry-bridge.md)) wherever the two can agree; this spec names the section it copies instead of repeating it.

## 1. What the app changes

| SDK | Option | Value |
|---|---|---|
| posthog-js | `api_host` | the bridge's public URL. `ui_host` stays `https://us.posthog.com` (or `eu`), so links into PostHog keep working |
| posthog-ios, posthog-android, React Native, Flutter | `host` | the bridge's public URL |

The project token does not change. Nothing else in the app changes.

## 2. Endpoint

Receiver `ouoposthog` in `ouo-collector`, port 4321. It accepts every method and path and sorts them into three classes:

| Class | Paths (with or without a trailing slash) | Handling |
|---|---|---|
| Capture | `/e`, `/i/v0/e`, `/batch`, `/capture`, `/track`, `/engage` (analytics); `/s`, `/i/v0/s` (replay); `/i/v1/logs` (OTLP logs) | forwarded, then translated (sections 3 to 9) |
| Assets | `/static/*`, `/array/*` | forwarded to the assets upstream, never translated |
| Everything else | `/flags`, `/decide`, `/api/*`, surveys, `/i/v0/ai/*`, any other path | forwarded to the ingestion upstream, never translated |

`OPTIONS` (CORS preflight) and `GET` are forwarded like any other method. A legacy `GET` capture (`?data=`) is forwarded and not translated.

### 2.1 Finding the project

The token is looked up in this order; the first one found decides:

1. path `/array/{token}/...`
2. query `token`, then `api_key`
3. the decoded body: top-level `api_key`, then `token`; for a bare array (replay) the first element's `api_key`, `token`, `properties.token`, in that order; for an object without a top-level token the first batch element's the same way
4. form field `data` (base64 mode), decoded, then as rule 3

To read a body the bridge applies the server's own rules: compression from the query `compression`, then `Content-Encoding`, and gzip detected by its magic bytes whatever the hint says (posthog-js sends gzip with `Content-Type: text/plain` and no hint). `gzip`/`gzip-js`, `base64` and none are decoded. `lz64` and anything else are forwarded untranslated, counted with reason `encoding`.

A token that is in the project table selects that row. A request without a token, or with one the table does not have, is a passthrough request (section 3.2).

### 2.2 Limits

- `max_request_body_size` (default 25 MiB, PostHog's replay limit): `413` above it, not forwarded.
- `max_translate_bytes` (default 20 MiB decoded): larger bodies are forwarded and not translated. Decoding stops at 20 times the wire size (PostHog's own gzip-bomb rule), counted `encoding`.

## 3. Forwarding

### 3.1 A project with an upstream

As [sentry-bridge.md section 2](sentry-bridge.md#2-forwarding), with these differences:

1. The target is `{upstream}{path}?{query}` for capture and other paths, `{assets_upstream}{path}?{query}` for assets. `assets_upstream` defaults to the upstream with its first host label suffixed `-assets` when the upstream is `us.i.posthog.com` or `eu.i.posthog.com`, else to the upstream itself (self-hosted PostHog serves both).
2. The `Host` header is the upstream's (PostHog's proxy guide requires it). Every other end-to-end header is passed, `X-Forwarded-For` gets the client address appended (PostHog takes the user's IP and GeoIP from it), and the query string is passed as sent (`ip`, `_`, `ver`, `compression`, `retry_count`, `beacon`).
3. The upstream's status, headers (CORS headers included) and body go back unchanged. The body is not buffered beyond what forwarding needs: scripts and flag answers stream through.
4. Upstream timeout or connection error: the client connection is aborted. posthog-js then sees status 0 and retries (3 times); the mobile SDKs keep the batch on disk and retry.
5. Capture requests are queued for translation when the upstream answered `2xx`. A replay answer whose JSON body lists `"recordings"` in `quota_limited` is not translated (reason `quota_limited`). Analytics dropped for quota cannot be seen (PostHog answers `200 {"status":"Ok"}`) and are translated: the one known place where ouo can hold more than PostHog.

Translation queue, byte bound, panic handling and shutdown: as the Sentry bridge (`translate_queue_size`, `translate_queue_bytes`, reasons `queue_full`, `queue_bytes`, `panic`, `shutdown`).

### 3.2 Passthrough

`passthrough_upstream` and `passthrough_assets_upstream` (optional, same defaulting): requests without a known token go there as in 3.1 and are never translated; counted `outcome = passthrough`. Without it the bridge answers `401 {"type":"authentication_error","code":"invalid_api_key"}` to capture requests and `404` to the rest. A bridge in front of a production PostHog project should set it.

### 3.3 `upstream: none`

For tests and for apps that no longer send to PostHog. The bridge answers by itself:

| Request | Answer |
|---|---|
| capture | `200 {"status":"Ok"}`; `204` with `beacon=1`; then queued for translation |
| `/flags`, `/decide` | `200` with an empty flag set in the shape of the requested version **(verify the minimal body each SDK accepts)** |
| `/array/{token}/config`, `/array/{token}/config.js` | the row's `remote_config` document (JSON; for `.js` wrapped as posthog-js expects **(verify)**). Default: replay on with endpoint `/s/`, exception autocapture on, nothing else |
| `/static/*` | forwarded to `assets_upstream` when the row sets one (the scripts are public), else `404` |
| anything else | `404` |
| `OPTIONS` | `204` with CORS headers |

CORS in this mode: the request's `Origin` is echoed in `Access-Control-Allow-Origin` with `Access-Control-Allow-Credentials: true`, methods `GET, POST, OPTIONS`, and the requested headers echoed. With an upstream the bridge adds no CORS header of its own.

## 4. Decoding capture bodies

| Path class | Body shapes |
|---|---|
| analytics | `{"api_key", "batch": [event...], "sent_at"}`; a single event object; a bare array of events |
| replay | a bare array of `$snapshot` events; also `{"api_key","batch":[...]}` **(verify mobile)** |
| logs | OTLP/JSON `ExportLogsServiceRequest` |

An event is `{uuid, event, timestamp, distinct_id?, properties{...}}`. `distinct_id` is top-level on mobile and in `properties` on web; both are read. A body that does not parse is counted `malformed`. Different tokens in one batch: the whole batch is skipped (`malformed`), as PostHog rejects it.

**Time.** A record's time is the event's `timestamp` (RFC 3339 or epoch) corrected by the server's rule: when the request has `sent_at` (body) or `_` (query, ms), `timestamp + (received_at - sent_at)`; else `timestamp` as sent; a negative `offset` is honoured **(verify which SDKs still send `offset`)**. An event more than 23 h in the future is stamped at receipt.

**Retries.** The SDKs resend a batch with the same event `uuid`s (`retry_count` on web). The bridge remembers the uuids it translated per session (bounded) and skips repeats, counted `duplicate`.

## 5. Resource and common attributes

| ouo attribute | Source |
|---|---|
| `ouo.project.id` (resource) | project table |
| `service.name` (resource) | project table `service_name` |
| `service.version` (resource) | `$app_version` (mobile); none on web |
| `ouo.app.build` | `$app_build` |
| `ouo.platform` (resource) | `web` when `$lib` is `web`; `mobile` for `posthog-ios`, `posthog-android`, `posthog-react-native`, `posthog-flutter`; else the event is not translated (`lib`) |
| `ouo.rum.mode` (resource) | `posthog` |
| `telemetry.sdk.name`, `telemetry.sdk.version` (resource) | `$lib`, `$lib_version` |
| `os.name`, `os.version` (resource) | `$os_name` (else `$os`), `$os_version` |
| `device.model.identifier` (resource) | `$device_model` (mobile) |
| `browser.document.url.full` | `$current_url` (web), sanitised as the browser SDK does by default (query and fragment dropped) |
| `session.id` | `$session_id` |
| `ouo.posthog.window_id` | `$window_id` (web) |
| `user.id` | `distinct_id`, only when `$is_identified` is true |
| `ouo.posthog.distinct_id` | `distinct_id` |
| `ouo.posthog.event_uuid` | `uuid` |

Scope `ouo.rum`, the schema URL of the SDK spec. An event without `$session_id` is translated without `session.id` (`ouo.posthog.session_match = none`).

**Governing rule.** A translated record uses the event name and the attribute names that the ouo SDK of the same platform emits for the same signal (`sdk/browser` for web; `sdk/react-native`, `sdk/ios`, `sdk/android` and [mobile-sdk.md](mobile-sdk.md) for mobile), so that `libs/ouo-go` and `@ouo11y/kit` read it unchanged. Where the tables below and the SDK code disagree, the SDK code wins and this spec is corrected.

## 6. Sessions

PostHog sends no session start or end. `$session_id` is a UUIDv7 whose first 48 bits are the session's start in ms.

- **`session.start`**: emitted once per `$session_id`, with the first record the bridge translates for it. Timestamp and `ouo.session.started_at`: the UUIDv7 time when the id is a v7 and that time is within 24 h before the event, else the event's time. `session.previous_id`: the same `distinct_id`'s latest earlier session, when the bridge knows it.
- **`session.end`**: not emitted, with one exception: a fatal `$exception` (section 7.3) ends its session with `ouo.session.end_reason = crash` **(verify which session id a crash reported on the next launch carries)**. Readers fold a session without an end by its last activity, as they do for a killed app.
- State: an LRU of `max_sessions` (default 200 000), TTL 4 h after the last record. After a restart a session can get a second `session.start` with the same timestamp.

## 7. Events

Translated or not, every event is counted in `ouo_posthog_events_total{event, translated}` (the `event` label is the name for `$`-prefixed names and `custom` for the rest).

### 7.1 Navigation

| PostHog | ouo |
|---|---|
| `$pageview` (web) | the browser SDK's navigation record: `url.full` from `$current_url` (sanitised), `browser.navigation.same_document` true when the session already had a pageview in this window, referrer from `$referrer` when the SDK carries one |
| `$pageleave` (web) | none; `$prev_pageview_duration` is not copied |
| `$screen` (mobile) | the mobile SDKs' screen navigation record with `$screen_name`; `ouo.navigation.from` = the session's previous screen from state |

### 7.2 Interactions

| PostHog | ouo |
|---|---|
| `$autocapture` with `$event_type = click` (web) | the browser SDK's click record. Tag name and a CSS selector are derived from the first element of `$elements_chain` (tag, id, classes); `$el_text`, attribute values and `$input_value` are never copied |
| `$autocapture` `change`, `submit` (web) | `custom` record `posthog.autocapture.<type>` with the same target attributes |
| `$autocapture` (mobile, `$event_type = touch`) | the mobile SDKs' tap record **(verify the properties posthog-ios and posthog-android send)** |
| `$rageclick`, `$dead_click` | `ouo.user_action.frustration`, type `rage` / `dead`, with the click's target attributes |
| `$$heatmap` | none |

### 7.3 Errors

`$exception` becomes the `exception` record of the platform. `$exception_list` has Sentry's shape, so type, message, stack text, `ouo.exception.handled` and the chain order follow [sentry-bridge.md section 6](sentry-bridge.md#6-errors-event-item) (the last element is the thrown one; frames top first; 32 KiB cap).

| ouo attribute | Source |
|---|---|
| severity, `ouo.exception.fatal` | `$exception_level` (`fatal` → FATAL and `true`, else ERROR and `false`) |
| `ouo.exception.source` | web: from `mechanism.type` (`onerror` → `error`, `onunhandledrejection` → `unhandledrejection`, `generic` → `manual`) |
| `ouo.posthog.exception_source` | `$exception_source` (mobile, for example `ios.crash_reporter`) |
| `ouo.posthog.debug_images` | `$debug_images` reduced as the Sentry bridge reduces `debug_meta.images` |

A fatal mobile `$exception` is the session's crash: it carries what `app.crash` needs where PostHog sends it, and ends the session (section 6). Whether it is emitted as `app.crash` or as a fatal `exception` follows what the mobile SDKs and `ouo-go` do for a crash **(decide from the code, record here)**.

### 7.4 Web vitals

`$web_vitals` becomes one `browser.web_vital` record per vital present (`$web_vitals_LCP_value` and its `_event` object, the same for FCP, CLS, INP): name, value, `delta`, `id`, rating and navigation type from the event object, timestamp from the event object's `timestamp`. INP attribution is copied only for the attributes SIG-02 names.

### 7.5 App lifecycle (mobile)

`Application Opened`, `Application Became Active`, `Application Backgrounded` become the mobile SDKs' lifecycle record with the matching state. `Application Installed` and `Application Updated` become `custom` records.

### 7.6 The app's own events

Any event whose name does not start with `$` and is not named above becomes a `custom` record: event name = the PostHog event name, `ouo.event.custom = true`. With the project option `copy_properties` (default `true`), scalar properties whose key does not start with `$` and is not `token` or `distinct_id` are copied as `ouo.posthog.prop.<key>`: at most 32 in key order, strings cut at 1 KiB. Funnels ([funnels.md](funnels.md)) read these records by name.

### 7.7 Not translated

`$identify`, `$set`, `$create_alias`, `$groupidentify`, `$feature_flag_called`, `$opt_in`, `$$client_ingestion_warning`, `$ai_*`, survey events, and every other `$`-prefixed event not named in this section. Counted with `translated = false`.

### 7.8 Logs (`/i/v1/logs`)

The body is OTLP/JSON. Each record becomes a `log` record (or `console` when the SDK marks console capture **(verify the marker)**): body, severity, time and trace ids as sent; `session.id` from the record's or resource's session attribute **(verify its name)**; resource rebuilt per section 5; app attributes copied under the limits of 7.6.

## 8. Replay (`$snapshot`)

One `$snapshot` event becomes one or more `ouo.replay.chunk` records on the Muninn wire ([muninn.md](muninn.md) section 3.1, [sentry-bridge.md section 9d](sentry-bridge.md#9d-replay-records-the-muninn-wire)): scope `ouo.replay`, the chunk bytes as the body.

| Attribute | Value |
|---|---|
| `session.id`, `ouo.replay.id` | `$session_id` (PostHog has one recording per session). A `$snapshot` without it is dropped (`replay_no_session`) |
| `ouo.replay.stream.id` | `$window_id`, else `$session_id` |
| `ouo.replay.sequence` | a counter per stream, from 0, in translation order |
| `ouo.replay.segment.index` | the sequence of the stream's latest keyframe chunk (0 before the first) |
| `ouo.replay.keyframe` | the chunk holds a full snapshot (rrweb type 2) |
| `ouo.replay.start_time`, `.end_time` | first and last rrweb event time in the chunk |
| `ouo.replay.format` | `rrweb/2` when `$snapshot_source` is `web` or absent; `posthog-mobile/1` when it is `mobile` |
| `ouo.replay.encoding` | `gzip` |
| `ouo.replay.masked` | web: from the recording's `$session_options` / `$posthog_config` custom event when it shows text or input masking **(verify the fields)**, kept per stream, `true` when unknown; mobile: `true` unless the SDK reports its masking options off **(verify)** |
| `ouo.replay.mode` | `session` |
| `ouo.replay.source.vendor`, `ouo.replay.source.id` | `posthog`, `$session_id` |

**Body.** The events of `$snapshot_data`, one compact JSON object per line, gzip.

- Web: posthog-js gzips parts of some events and marks them `cv: "2024-10"` (full snapshot `data`; mutation `texts`, `attributes`, `removes`, `adds`; stylesheet rule `adds`, `removes`). The bridge inflates them and removes `cv`, so the stored events are plain rrweb that any rrweb player reads. An event whose compressed part does not inflate is dropped with its chunk (`replay_malformed`).
- Mobile: events are stored exactly as sent.
- A body over 1 MiB compressed is split at event boundaries into several chunks (RPL-11); a single event over the limit is dropped (`replay_too_large`).

**Order and retries.** Sequence numbers follow translation order; the queue preserves the order of one stream. A resent `$snapshot` (same `uuid`) is skipped. After a restart the bridge has lost a stream's counter: it continues the stream from a sequence derived from the event time so that it cannot collide with what Muninn holds **(the receiver session picks the rule after reading Muninn's duplicate and conflict handling, and records it here)**.

No `ouo.replay.ended` is sent. The plugins `rrweb/network@1` and `rrweb/console@1` stay inside the recording and are not turned into records.

## 9. Privacy

Only what sections 5 to 8 name is produced. Never copied: `$ip`, `$set`, `$set_once`, `$group_*`, person and group properties, `$el_text`, `$elements_chain` beyond tag, id and classes of the target, `$input_value`, `$raw_user_agent`, feature flag values, `$geoip_*`, the query string and fragment of URLs. App-chosen content reaches ouo in three places, by design: custom event properties (`copy_properties`), log attributes, and whatever the PostHog recorder was configured to record.

## 10. Collector wiring

As [sentry-bridge.md section 10](sentry-bridge.md#10-collector-wiring): the receiver puts `username = <ouo_project_id>` and the client address into `client.Info`, emits logs only (no traces), and its logs take `routing/replay`.

```yaml
receivers:
  ouoposthog:
    endpoint: 0.0.0.0:4321
    max_request_body_size: 26214400
    upstream_timeout: 10s
    translate_queue_size: 10000
    translate_queue_bytes: 268435456
    passthrough_upstream: https://us.i.posthog.com   # optional (section 3.2)
    state: { max_sessions: 200000, ttl: 4h }
    projects:
      - tokens: ["phc_..."]
        upstream: https://us.i.posthog.com           # or none
        assets_upstream: https://us-assets.i.posthog.com  # optional
        ouo_project_id: web-store
        service_name: web-store
        copy_properties: true
        remote_config: {}                            # upstream: none only (section 3.3)

service:
  pipelines:
    logs/posthog:
      receivers: [ouoposthog]
      processors: [memory_limiter, ouoratelimit, resource/project]
      exporters: [routing/replay]
```

Metrics: `ouo_posthog_requests_total{project, class, outcome}` (`forwarded`, `passthrough`, `accepted_local`, `rejected`, `upstream_error`), `ouo_posthog_upstream_duration_seconds{class}`, `ouo_posthog_events_total{event, translated}`, `ouo_posthog_translate_dropped_total{reason}`, `ouo_posthog_queue_bytes`.

Deployment: one replica (in-memory state), as the Sentry bridge.

## 11. Expected differences between PostHog and ouo

| Topic | PostHog | ouo through the bridge |
|---|---|---|
| Sessions | derived at query time from `$session_id` | the same ids; start from the id's time, no end except a crash |
| Events dropped for quota | dropped silently | kept (section 3.1) |
| Replay dropped for quota | dropped | dropped |
| Sampling, consent, opt-out | decided in the SDK | whatever the SDK sent |
| Persons, groups, flags, surveys, heatmaps | PostHog features | not translated |
| Traces | none | none |
| Mobile replay | plays | stored; plays once kit decodes `posthog-mobile/1` |

## 12. Verification

Planned, and recorded here with dates and SDK versions when done:

1. **Capture.** Real SDKs (posthog-js in Chromium, Firefox and WebKit; posthog-ios on the iOS Simulator in wireframe and screenshot mode; posthog-android on an emulator when one is available) drive a scripted journey through a recording tap in front of the bridge (A) and a fake PostHog behind it (B). The captures are committed as golden fixtures under `collector/receiver/ouoposthogreceiver/testdata/golden/`.
2. **Unit tests**: token lookup in every position, each compression, forwarding against a fake upstream (bytes and headers identical, status and CORS headers echoed, unknown token to passthrough or `401`, unreachable upstream aborts), `upstream: none` answers, translation of every table above, retries skipped, restart behaviour, replay chunking and `cv` inflation, body-decoder fuzzing, and golden tests on the real captures.
3. **End to end** on an `ouo-env` stack: A and B byte-identical with identical answers; every session, error, navigation and custom event of the raw capture found in Loki; every web replay read back from Muninn and played by `@ouo11y/kit`; a run with the fake PostHog stopped shows the SDK retrying and ouo recording each event once.
4. **Real upstream**: the same journey against a real PostHog (self-hosted or a PostHog Cloud project), counts compared with PostHog's own.
