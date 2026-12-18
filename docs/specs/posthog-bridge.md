# PostHog bridge specification

Status: **accepted** (2026-12-18), [ADR-0030](../adr/0030-posthog-sdk-bridge.md). Implemented by [`collector/receiver/ouoposthogreceiver`](../../collector/receiver/ouoposthogreceiver/doc.go) and checked against real traffic of posthog-js 1.467.0, posthog-ios 4.5.11 and 3.98.2, and posthog-android 4.3.13 and 3.77.1 (section 12; what the SDKs send is in the [kb](../../project/kb/vendor-internals/posthog/index.md)). React Native and Flutter are specified from the SDK sources and not yet checked.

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
| Capture | `/e`, `/i/v0/e`, `/batch`, `/capture`, `/track`, `/engage`, `/i/v1/analytics/events` (analytics); `/s`, `/i/v0/s` (replay); `/i/v1/logs` (OTLP logs) | forwarded, then translated (sections 3 to 9) |
| Assets | `/static/*`, `/array/*` | forwarded to the assets upstream, never translated |
| Everything else | `/flags`, `/decide`, `/api/*`, surveys, `/i/v0/ai/*`, `/i/v1/ai/events`, any other path | forwarded to the ingestion upstream, never translated |

**Capture V1.** posthog-ios and posthog-android from 4.0 and React Native from 5.0 send analytics to `/i/v1/analytics/events` instead of `/batch`; replay and logs did not move. It differs in four ways the bridge has to know: the token is only in `Authorization: Bearer`; the send time is in the header `PostHog-Request-Timestamp`; the session and window ids are fields of the event, not properties; and the answer names a result per event. Older SDKs stay in the field, so both generations are read.

Paths are passed on as written (`//e/` is not cleaned and no redirect is added). `OPTIONS` (CORS preflight) and `GET` are forwarded like any other method. A legacy `GET` capture (`?data=`) is forwarded and not translated.

### 2.1 Finding the project

The token is looked up in this order; the first one found decides:

1. path `/array/{token}/...`
2. query `token`, then `api_key`
3. on `/i/v1/*` paths, `Authorization: Bearer {token}`. Elsewhere the header is ignored: it can hold a personal API key
4. the decoded body: top-level `api_key`, then `token`; for a bare array (replay) the first element's `api_key`, `token`, `properties.token`, in that order; for an object without a top-level token the first batch element's the same way
5. form field `data` (base64 mode), decoded, then as rule 4

To read a body the bridge applies the server's own rules: compression from the query `compression`, then `Content-Encoding`, and gzip detected by its magic bytes whatever the hint says (posthog-js sends gzip with `Content-Type: text/plain` and no hint). `gzip`/`gzip-js`, `base64` and none are decoded. `lz64` and anything else are forwarded untranslated, counted with reason `encoding`.

Keys are compared exactly: an app's own `Token` property is not `token`.

A token that is in the project table selects that row. A request without a token, or with one the table does not have, is a passthrough request (section 3.2). Scripts (`/static/*`) and preflights carry no token and their answers do not depend on the project: without a passthrough upstream they go to the first row of the table.

"Could not be read" is not "unknown". A body that ends, stops decoding or meets a limit of section 2.2 before its token was found, or that is not JSON, is forwarded and not translated (reason `encoding`): to the passthrough upstream, else to the upstream all rows share. PostHog reads the token itself and answers. Rows with different upstreams (`none` is one) need a `passthrough_upstream`, and the config is refused without it: the bridge cannot tell whose body it is, and a guess would lose it or show it to another project's PostHog. When every row is `none`, the bridge answers such a body as any other.

### 2.2 Limits

- `max_request_body_size` (default 25 MiB, PostHog's replay limit): `413` above it, not forwarded.
- `max_translate_bytes` (default 20 MiB decoded): larger bodies are forwarded and not translated. Decoding stops at 20 times the wire size (PostHog's own gzip-bomb rule), counted `encoding`. The token search reads the body as a stream, builds nothing from it, and stops at the same two limits, so a body over either still finds its project when the token comes before the cut.
- Events are parsed and translated one at a time. A body has at most 5,000 events, or 200,000 JSON objects in a log export, braces in its texts not counted (`too_many_events`: the events after those, or the whole export, are left out); an event with over 10,000 properties is `malformed`; a `$snapshot` has at most 50,000 recorded events and a request's recordings inflate to at most 64 MiB, what fails to inflate included (`replay_too_large`). The SDKs stay far below these (a batch is 100 events). Of a click the first 500 elements are read, of an exception 32 causes with the 1,000 frames nearest the crash, of a URL 16 KiB.
- There is no write timeout: `write_timeout` of the collector's HTTP server (30 s by default) also counts the upload, so a slow phone would get no answer to a batch PostHog had taken, and send it again. It is off by default here; do not set it.

## 3. Forwarding

### 3.1 A project with an upstream

As [sentry-bridge.md section 2](sentry-bridge.md#2-forwarding), with these differences:

1. The target is `{upstream}{path}?{query}` for capture and other paths, `{assets_upstream}{path}?{query}` for assets. `assets_upstream` defaults to the upstream with its first host label suffixed `-assets` when the upstream is `us.i.posthog.com` or `eu.i.posthog.com`, else to the upstream itself (self-hosted PostHog serves both).
2. The `Host` header is the upstream's (PostHog's proxy guide requires it). Every other end-to-end header is passed except `Cookie`: on a host under the app's own domain the browser adds the app's session cookies, and no PostHog SDK needs one. `X-Forwarded-For` gets the client address appended (PostHog takes the user's IP and GeoIP from it), and the query string is passed as sent (`ip`, `_`, `ver`, `compression`, `retry_count`, `beacon`).
3. The upstream's status, headers (CORS headers included) and body go back unchanged. The body is not buffered beyond what forwarding needs: scripts and flag answers stream through, and an answer the upstream breaks off is broken off for the SDK too. `upstream_timeout` covers the time to the response headers.
4. Upstream timeout or connection error: the client connection is aborted. posthog-js then sees status 0 and retries (3 times); the mobile SDKs keep the batch on disk and retry. A client that hangs up after sending (a beacon on page unload) does not cancel the forward.
5. Capture requests are queued for translation when the upstream answered `2xx`. A replay answer whose JSON body lists `"recordings"` in `quota_limited` is not translated (reason `quota_limited`). Analytics dropped for quota cannot be seen (PostHog answers `200 {"status":"Ok"}`) and are translated: the one known place where ouo can hold more than PostHog. In a V1 answer, events with the result `drop` or `retry` are not translated (reason `not_accepted`); a retried event is translated when PostHog takes it. An answer the bridge cannot read (for example brotli) counts as accepting everything.

Translation queue, byte bound, panic handling and shutdown: as the Sentry bridge, but with one worker, which keeps the order in which PostHog accepted the requests (`translate_queue_size`, `translate_queue_bytes`, reasons `queue_full`, `queue_bytes`, `panic`, `shutdown`).

### 3.2 Passthrough

`passthrough_upstream` and `passthrough_assets_upstream` (same defaulting; the first is required when the rows do not all have the same upstream, section 2.1): requests without a known token go there as in 3.1 and are never translated; counted `outcome = passthrough`. Without it the bridge answers `401 {"type":"authentication_error","code":"invalid_api_key"}` to capture requests and `404` to the rest. A bridge in front of a production PostHog project should set it.

### 3.3 `upstream: none`

For tests and for apps that no longer send to PostHog. The bridge answers by itself:

| Request | Answer |
|---|---|
| capture | `200 {"status":"Ok"}`; `204` with `beacon=1`; V1: `200 {"results":{}}` (an event missing from `results` counts as delivered, an answer without `results` makes the SDK drop the batch); then queued for translation |
| `/flags`, `/decide` | `200 {"flags":{},"featureFlags":{},"featureFlagPayloads":{},"errorsWhileComputingFlags":false}` for every version: v2 clients read `flags`, older ones need the other two keys. posthog-js asks with `v=4` and the mobile SDKs with `v=2`; all take this answer |
| `/array/{token}/config`, `/array/{token}/config.js` | JSON; for `.js` a script that sets `window._POSTHOG_REMOTE_CONFIG[token] = {config, siteApps: []}`, where posthog-js looks for it (it asks for the script only with `opt_in_site_apps`). Default document: `token`, `supportedCompression`, `hasFeatureFlags: false`, `sessionRecording: {"endpoint": "/s/"}`, `autocapture_opt_out: false` (without it posthog-js sends no click), `elementsChainAsString: true`, `captureDeadClicks: true`, `capturePerformance.web_vitals: true`, `autocaptureExceptions: true`, `errorTracking.autocaptureExceptions: true`. The row's `remote_config` keys replace the default's |
| `/static/*` | forwarded to `assets_upstream` when the row sets one (the scripts are public), else `404` |
| anything else | `404` |
| `OPTIONS` | `204` with CORS headers |

CORS in this mode: the request's `Origin` is echoed in `Access-Control-Allow-Origin` with `Access-Control-Allow-Credentials: true`, methods `GET, POST, OPTIONS`, and the requested headers echoed. With an upstream the bridge adds no CORS header of its own.

## 4. Decoding capture bodies

| Path class | Body shapes |
|---|---|
| analytics | `{"api_key", "batch": [event...], "sent_at"}`; V1: `{"created_at", "batch": [event...]}`; a single event object; a bare array of events |
| replay | a bare array of `$snapshot` events, each with the token (every SDK observed); `{"api_key","batch":[...]}` is read too |
| logs | OTLP/JSON `ExportLogsServiceRequest` |

An event is `{uuid, event, timestamp, distinct_id?, properties{...}}`. `distinct_id` is top-level on mobile and in `properties` on web; both are read. In V1 `session_id`, `window_id` and `options` are event fields. A body, or one event of it, that does not parse is counted `malformed`; a field of an unexpected type is read as absent. Different tokens in a body without an envelope: the whole body is skipped (`malformed`), as PostHog rejects it. Inside an envelope a `token` property is the app's own.

**Time.** A record's time is the event's `timestamp` (RFC 3339 or epoch), on the device's clock. Only a clock that is wrong by a minute or more is corrected, by the server's rule: when the send time is known (`sent_at` of the event, else of the body, else the header `PostHog-Request-Timestamp`, else `_` in the query, ms), `timestamp + (received_at - sent_at)`, unless the event's `options.disable_skew_correction` is true. A smaller difference is mostly network time, which differs per request: applied, it would reorder a session's events and move them against its recording, whose times are the device's. An event without a timestamp but with `offset` (ms) happened that long before the receipt (PostHog's API has it; none of the SDKs in section 12 sends it). An event more than 23 h in the future is stamped at receipt.

**Retries.** The SDKs resend a batch with the same event `uuid`s (`retry_count` on web). The bridge remembers the uuids it translated per session (the latest 512; events without a session: per distinct id) and skips repeats, counted `duplicate`. Log records have no uuid: a resent log batch is translated again.

## 5. Resource and common attributes

| ouo attribute | Source |
|---|---|
| `ouo.project.id` (resource) | project table |
| `service.name` (resource) | project table `service_name` |
| `service.version` (resource) | `$app_version` (mobile); none on web |
| `ouo.app.build` (resource) | `$app_build` |
| `ouo.platform` (resource) | `web` when `$lib` is `web`; `mobile` for `posthog-ios`, `posthog-android`, `posthog-react-native`, `posthog-flutter`; else the event is not translated (`lib`). A `$snapshot` without `$lib` follows `$snapshot_source` |
| `ouo.rum.mode` (resource) | `posthog` |
| `telemetry.sdk.name`, `telemetry.sdk.version` (resource) | `$lib`, `$lib_version` |
| `os.name`, `os.version` (resource) | `$os_name` (else `$os`), `$os_version`; `Mac OS X` is written `macOS` and `Chrome OS` `ChromeOS`, as the ouo SDKs do |
| `device.model.identifier` (resource) | `$device_model` (mobile) |
| `browser.document.url.full` | `$current_url` (web), sanitised as the browser SDK does by default: credentials and query values become `REDACTED`, query keys stay, the fragment is dropped |
| `ouo.view.id` | `$pageview_id` (web), as 32 hex characters |
| `session.id` | `$session_id` as 32 lowercase hex characters, the only form Muninn and `libs/ouo-go` read: a UUID without its dashes, anything else the first 16 bytes of its SHA-256 |
| `ouo.posthog.window_id` | `$window_id` (web) |
| `enduser.id` (web), `user.id` (mobile) | `distinct_id`, only when `$is_identified` is true |
| `ouo.posthog.distinct_id` | `distinct_id` |
| `ouo.posthog.event_uuid` | `uuid` |

Scope `ouo.rum`, the schema URL of the SDK spec. The event name is set on the record and as the attribute `event.name`. Mobile records have a body, the event name or the readable text the mobile SDKs write; web records have none, as the browser SDK. An event without `$session_id` is translated without `session.id` (`ouo.posthog.session_match = none`).

**Governing rule.** A translated record uses the event name and the attribute names that the ouo SDK of the same platform emits for the same signal (`sdk/browser` for web; `sdk/react-native`, `sdk/ios`, `sdk/android` and [mobile-sdk.md](mobile-sdk.md) for mobile), so that `libs/ouo-go` and `@ouo11y/kit` read it unchanged. Where the tables below and the SDK code disagree, the SDK code wins and this spec is corrected.

## 6. Sessions

PostHog sends no session start or end. `$session_id` is a UUIDv7 whose first 48 bits are the session's start in ms.

- **`session.start`**: emitted once per `$session_id`, with the first record the bridge translates for it. Timestamp and `ouo.session.started_at`: the UUIDv7 time when the id is a v7 and that time is within 24 h before the event, else the event's time. (posthog-js stamps the first `$pageview` some ms before it makes the id; that session starts at the pageview.) The time rule of section 4 applies, so a repeated start after a restart has the same timestamp. `session.previous_id`: the same `distinct_id`'s latest earlier session, when the bridge knows it.
- **`session.end`**: not emitted, with one exception: a fatal `$exception` (section 7.3) ends its session once with `ouo.session.end_reason = crash`, `ouo.session.started_at`, `.ended_at` and `.duration_ms` at the exception's time. posthog-ios and posthog-android, 3.x and 4.x, report a crash on the next launch with the id of the session that crashed, so the end lands on the right session, after the new session has started. posthog-ios stamps crashes in whole seconds: one that falls before the session's start is moved to the start. Readers fold a session without an end by its last activity, as they do for a killed app.
- State: an LRU of `max_sessions` (default 200 000), TTL 4 h after the last record; up to 256 windows per session. Session, window and distinct ids are kept as 32 hex characters and screen names cut at 128 bytes, so an entry has a bounded size. After a restart a session can get a second `session.start` with the same timestamp.

## 7. Events

Translated or not, every event is counted in `ouo_posthog_events_total{event, translated}` (the `event` label is the name for `$`-prefixed names listed in this spec, `logs` for log records, `other` for other `$` names and `custom` for the rest).

### 7.1 Navigation

| PostHog | ouo |
|---|---|
| `$pageview` (web) | the browser SDK's navigation record: `url.full` from `$current_url` (sanitised), `browser.navigation.same_document` true when the event has `$prev_pageview_pathname`: posthog-js names the previous pageview of the same page load only, so a full load has none. The browser SDK has no referrer attribute, so none is copied |
| `$pageleave` (web) | none; `$prev_pageview_duration` is not copied |
| `$screen` (mobile) | `navigation`: `url.path` = `/` + `$screen_name`, `ouo.navigation.kind = screen`, `ouo.navigation.from` = the session's previous screen from state when it is another one |

### 7.2 Interactions

| PostHog | ouo |
|---|---|
| `$autocapture` with `$event_type = click` (web) | `browser.user_action.click`: `browser.tag_name`, `browser.css_selector`, `ouo.viewport.width`, `.height`. The target is the innermost link, button or form control of `$elements_chain` (or the older `$elements`), as in the browser SDK; the selector is the SDK's (tags, usable ids and `nth-of-type`, no classes). PostHog sends no click position. `$el_text`, classes, other attribute values and `$input_value` are never copied |
| `$autocapture` `change`, `submit` (web) | an event `posthog.autocapture.<type>` with `ouo.event.custom = true` and the same target attributes |
| `$autocapture` (mobile) | `ui.tap` with `ouo.ui.gesture` `tap` (`touch`, `click`, `tap`, `primary_action`, `menu_action`), `long_press` or `swipe`; other types (`change`, `toggle`, `value_changed`, `submit`, `scroll` ...) become `posthog.autocapture.<type>` as on web. `ouo.ui.target` is the nearest id the app gave (`attr_id`, testID, `ph-label`), else the element's type, never its text or accessibility label; `ouo.ui.view_type`, `ouo.ui.path`, `app.screen.name` from `$screen_name`, else the session's screen. `$touch_x`, `$touch_y` are not copied: ouo's SDKs record no position. posthog-ios puts the text of the touched view, typed text included, in `$elements_chain`; only its tags and ids are read |
| `$rageclick`, `$dead_click` | `ouo.user_action.frustration`, type `rage` / `dead`, with the click's target attributes |
| `$$heatmap` | none |

### 7.3 Errors

`$exception` becomes the `exception` record of the platform. `$exception_list` has Sentry's shape, so type, message, stack text, and `ouo.exception.handled` follow [sentry-bridge.md section 6](sentry-bridge.md#6-errors-event-item) (frames top first; 32 KiB cap), with one difference: every PostHog SDK puts the thrown error **first** in the list and its causes after it. URLs in web stacks are sanitised as section 5. SDKs from before the list sent `$exception_type` and `$exception_message`.

| ouo attribute | Source |
|---|---|
| severity, `ouo.exception.fatal` | mobile: `$exception_level` (`fatal` → FATAL and `true`, else ERROR and `false`). Web: always ERROR and no fatal attribute, as the browser SDK |
| `ouo.posthog.exception_level`, `ouo.posthog.mechanism` | `$exception_level`, `mechanism.type` |
| `ouo.exception.source` | web: from `mechanism.type` (`onerror` → `error`, `onunhandledrejection` → `unhandledrejection`, a handled `generic` → `manual`; everything else: none). posthog-js 1.467 reports a thrown error and an unhandled rejection both as `generic` with `handled` false; they cannot be told apart, so neither gets a source |
| `ouo.exception.kind` | mobile: `native` (unhandled signal, mach exception, NSException), `unhandledrejection`, `console`, else `captured` when handled, `uncaught` when not |
| `ouo.posthog.exception_source` | `$exception_source` (mobile, for example `ios.crash_reporter`) |
| `ouo.posthog.debug_images` | `$debug_images` reduced as the Sentry bridge reduces `debug_meta.images` |

A fatal mobile `$exception` is the session's crash. It is emitted as a fatal `exception` followed by `session.end` with reason `crash` (section 6), not as `app.crash`: these are the records ouo's own mobile SDK sends for a crash, and `libs/ouo-go` takes a session's health from exactly these two (an `app.crash` would only count as an error).

### 7.4 Web vitals

`$web_vitals` becomes one `browser.web_vital` record per vital present (`$web_vitals_LCP_value` and its `_event` object, the same for FCP, CLS, INP): name (lowercase), value, `id`, rating and navigation type from the event object, timestamp from the event object's `timestamp`. `delta` equals the value, as in the browser SDK, because each vital is reported once. INP attribution is copied only for the attributes SIG-02 names; class names are taken out of the target selector.

### 7.5 App lifecycle (mobile)

`Application Opened`, `Application Became Active`, `Application Backgrounded` become `app.lifecycle` with `ouo.app.state` `foreground`, `foreground` and `background`, only when the session's state changes. `Application Installed` and `Application Updated` become `custom` records.

### 7.6 The app's own events

Any event whose name does not start with `$` and is not named above becomes a record of its own: event name = the PostHog event name (128 bytes), `ouo.event.custom = true`. A name that readers would take for one of ouo's own (`exception`, `navigation`, `log`, `console`, or starting with `session.`, `ouo.`, `browser.`, `app.`, `ui.`) gets the prefix `posthog.`. With the project option `copy_properties` (default `true`), scalar properties whose key does not start with `$` and is not `token` or `distinct_id` are copied as `ouo.posthog.prop.<key>`: at most 32 in key order, strings cut at 1 KiB. Funnels ([funnels.md](funnels.md)) read these records by name.

### 7.7 Not translated

`$identify`, `$set`, `$create_alias`, `$groupidentify`, `$feature_flag_called`, `$opt_in`, `$$client_ingestion_warning`, `$ai_*`, survey events, and every other `$`-prefixed event not named in this section. Counted with `translated = false`.

### 7.8 Logs (`/i/v1/logs`)

The body is OTLP/JSON. Each record becomes a `log` record (`console` when the attribute `log.source` starts with `console`): body, severity, time and trace ids as sent, the text also as `message` (1 KiB); `session.id` from the record attribute `sessionId`, distinct id from `posthogDistinctId`, `window.id`, `url.full`, `screen.name` likewise; resource rebuilt per section 5. Attributes the SDK adds itself are dropped; the app's are copied as 7.6 copies properties, `copy_properties` included.

## 8. Replay (`$snapshot`)

One `$snapshot` event becomes one or more `ouo.replay.chunk` records on the Muninn wire ([muninn.md](muninn.md) section 3.1, [sentry-bridge.md section 9d](sentry-bridge.md#9d-replay-records-the-muninn-wire)): scope `ouo.replay`, the chunk bytes as the body.

| Attribute | Value |
|---|---|
| `session.id`, `ouo.replay.id` | `$session_id` as in section 5 (PostHog has one recording per session). A `$snapshot` without it is dropped (`replay_no_session`) |
| `ouo.replay.stream.id` | `$window_id`, else `$session_id`, as 32 hex characters |
| `ouo.replay.sequence` | a counter per stream, from 0, in translation order (after a restart: below) |
| `ouo.replay.segment.index` | the sequence of the stream's latest keyframe chunk (before the first one: 0, or after a restart the stream's first sequence) |
| `ouo.replay.keyframe` | the chunk holds a full snapshot (rrweb type 2) |
| `ouo.replay.start_time`, `.end_time` | first and last rrweb event time in the chunk, as recorded (the device's clock, like the events in the body) |
| `ouo.replay.format` | `rrweb/2` when `$snapshot_source` is `web` or absent; `posthog-mobile/1` when it is `mobile` |
| `ouo.replay.encoding` | `gzip` |
| `ouo.replay.masked` | web: from the recording's `$session_options` custom event, `sessionRecordingOptions`: `false` only when `maskAllInputs` is false and `maskTextSelector` is not set; kept per stream, `true` when unknown. Mobile: always `true`, the SDKs' default and not an observation: no SDK reports its masking options, and Muninn requires the attribute |
| `ouo.replay.sha256`, `ouo.replay.byte_size` | of the chunk body |
| `ouo.replay.mode` | `session` |
| `ouo.replay.source.vendor`, `ouo.replay.source.id` | `posthog`, `$session_id` |

**Body.** The events of `$snapshot_data`, one compact JSON object per line, gzip.

- Web: posthog-js gzips parts of some events and marks them `cv: "2024-10"` (full snapshot `data`; mutation `texts`, `attributes`, `removes`, `adds`; stylesheet rule `adds`, `removes`). The bridge inflates them and removes `cv`, so the stored events are plain rrweb that any rrweb player reads. An event whose compressed part does not inflate is dropped with its chunk (`replay_malformed`), as is an unknown `cv`.
- Mobile: events are stored exactly as sent.
- A body over 1 MiB compressed is split at event boundaries into several chunks (RPL-11); a single event over the limit is dropped (`replay_too_large`).

**Order and retries.** Sequence numbers follow translation order; the queue preserves the order of one stream. A resent `$snapshot` (same `uuid`) is skipped.

**Sequence after a restart.** Muninn keeps the first chunk of a sequence and rejects another one with `conflict`, so a forgotten stream must never restart at 0. The bridge starts a stream it does not know at 0 only when it cannot have forgotten it: the time in the UUIDv7 `$session_id` (corrected for the device's clock) is after the bridge's start and after the id time of every session it evicted. Any other stream goes on from the time of receipt in hundredths of a second, modulo 900 000 000, and counts by one from there. That number is beyond everything the stream used before as long as it got fewer than 100 chunks per second, and stays below Muninn's highest sequence. The cost is one gap in the stream, listed as one range in `missing`; a reader resumes at the next keyframe (RDR-3). An id that is not a UUIDv7, or whose time is a minute or more after the receipt, says nothing, so its stream always starts this way and its eviction does not count. (Such an id that is evicted and comes back once its time has passed starts at 0: no chunk is lost, but the later part sorts first. It takes a device that is ahead, does not send its clock, and pauses for hours.) A `$snapshot` resent across the restart is stored a second time.

No `ouo.replay.ended` is sent. The plugins `rrweb/network@1` and `rrweb/console@1` stay inside the recording and are not turned into records.

## 9. Privacy

Only what sections 5 to 8 name is produced. Never copied: `$ip`, `$set`, `$set_once`, `$group_*`, person and group properties, `$el_text`, `$elements_chain` beyond the tags, usable ids and positions in the selector, `$input_value`, `$raw_user_agent`, feature flag values, `$geoip_*`, the query values and fragment of URLs. App-chosen content reaches ouo in three places, by design: custom event properties (`copy_properties`), log attributes, and whatever the PostHog recorder was configured to record.

## 10. Collector wiring

As [sentry-bridge.md section 10](sentry-bridge.md#10-collector-wiring): the receiver puts `username = <ouo_project_id>` and the client address into `client.Info`, emits logs only (no traces), and its logs take `routing/replay`.

```yaml
receivers:
  ouoposthog:
    endpoint: 0.0.0.0:4321
    max_request_body_size: 26214400
    upstream_timeout: 10s
    max_translate_bytes: 20971520
    translate_queue_size: 10000
    translate_queue_bytes: 268435456
    passthrough_upstream: https://us.i.posthog.com   # section 3.2; required when upstreams differ
    passthrough_assets_upstream: https://us-assets.i.posthog.com  # optional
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

Metrics: `ouo_posthog_requests_total{ouo.project.id, class, outcome, status_code}` (class `events`, `replay`, `logs`, `assets`, `other`; outcome `forwarded`, `passthrough`, `accepted_local`, `rejected`, `upstream_error`), `ouo_posthog_upstream_duration_seconds{class}`, `ouo_posthog_events_total{ouo.project.id, event, translated}`, `ouo_posthog_translate_dropped_total{ouo.project.id, reason}`, `ouo_posthog_queue_bytes`.

Deployment: one replica (in-memory state), as the Sentry bridge. In compose the receiver is a file merged over the collector's config (`deploy/compose/compose.posthog.yaml`) until a released collector has it; in the Helm chart it is `collector.posthog.enabled`.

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

Done on 2026-12-18 with posthog-js 1.467.0 (Chromium, Firefox, WebKit), posthog-ios 4.5.11 and 3.98.2 (iOS 27.0 Simulator), posthog-android 4.3.13 and 3.77.1 (Android 15 emulator). Numbers per scenario: [report](../../project/agents/posthog-bridge/reports/2026-12-18-validation.html).

1. **Capture.** The SDKs drove a scripted journey against a recording fake PostHog ([`tests/posthog-bridge`](../../tests/posthog-bridge/README.md)). The captures are the golden fixtures under `collector/receiver/ouoposthogreceiver/testdata/golden/`.
2. **Unit tests** (in CI): token lookup in every position, each compression, forwarding against a fake upstream, `upstream: none` answers, translation of every table above, retries, restart behaviour, replay chunking and `cv` inflation, fuzzing of the body decoder, the JSON scanner and the element chain, bounds on time, memory and state with hostile input, and golden tests on the captures.
3. **End to end** on an `ouo-env` stack, with a tap before the bridge and the fake PostHog behind it: 26 scenarios, 209 of 209 checks. Every request PostHog got is byte-identical to the one sent, with the same answer back; all 1,939 events are matched by uuid with no record missing or doubled; every replay event is in Muninn, equal and in order; `libs/ouo-go` reads every session with the expected health; the web replays play in `@ouo11y/kit`. With PostHog answering `500` or gone, the SDKs retry and ouo holds each event once.
4. **Failure cases** (`npm run failures`): 14 of 14.

Not done: a real PostHog upstream (counts compared with PostHog's own), React Native and Flutter, physical devices, a player for `posthog-mobile/1`.
