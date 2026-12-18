# PostHog mobile SDKs: what our capture saw, and answers to the bridge spec

- **SDKs:** posthog-ios 4.5.11 and 3.98.2 (iOS 27.0 Simulator, Xcode 27), posthog-android 4.3.13 and 3.77.1 (Android 15 emulator, arm64). posthog-js 1.467.0 is in [../web-sdk/observed-capture.md](../web-sdk/observed-capture.md); section 8 below answers the spec for all three.
- **Harness:** [tests/posthog-bridge](../../../../../tests/posthog-bridge/README.md): a small native app per platform, real touches, host pointed at a fake PostHog (`posthogtap -sink`).
- **Date:** 2026-12-18. Fixtures: [testdata/golden](../../../../../collector/receiver/ouoposthogreceiver/testdata/golden/README.md). Paths below are relative to that folder.
- **Not captured:** React Native (posthog-react-native 5.4.5 read in source only: same capture V1 client as below), Flutter, a physical device, a real PostHog.

## 1. Two generations on the wire

4.0.0 of both SDKs moved analytics to a new endpoint, "capture V1", and removed wireframe replay. Both generations are in the field.

| | 3.x | 4.x |
|---|---|---|
| Analytics | `POST /batch` | `POST /i/v1/analytics/events` |
| Token | body `api_key` | header `Authorization: Bearer phc_…` only: nothing in the body or query |
| Body | `{api_key, batch, sent_at}` | `{created_at, batch}` |
| Send time | body `sent_at`, rewritten per attempt | header `PostHog-Request-Timestamp`; `created_at` is when the batch was built and stays the same on a retry |
| Event | `{uuid, event, distinct_id, timestamp, properties}` with `$session_id` in `properties` | the same plus top-level `session_id` and `options` (`{"process_person_profile": false}` before identify; after it `{}` on iOS, absent on Android); **no `$session_id` in `properties`** |
| Other headers | | `PostHog-Sdk-Info: posthog-ios/4.5.11`, `PostHog-Attempt: 1…n`, `PostHog-Request-Id` (the same on every attempt) |
| Answer the SDK needs | any 2xx | 2xx with `{"results": {"<uuid>": {"result": "ok"}}}`. From source: without `results` the batch is dropped as undeliverable |
| Replay modes | wireframe (default) or screenshot | screenshot only |

Examples: `ios-3.98.2/wireframe/000005`, `ios-4.5.11/screenshot/000002`, `android-4.3.13/screenshot/000003`.

Both generations, both platforms: JSON bodies, gzip with `Content-Encoding: gzip`, `User-Agent: posthog-ios/<version>` or `posthog-android/<version>`. Go prints the header names as `Posthog-…`.

## 2. The other endpoints

| Request | Observed |
|---|---|
| `GET /array/{token}/config` | first request of a launch, on the app's `host`. iOS 3.98.2 sent it three times in some launches. Never `config.js` |
| `POST /flags?v=2` (iOS), `POST /flags/?v=2` (Android) | `api_key` in the body, plain on iOS, gzip on Android. At launch and after identify. `{"errorsWhileComputingFlags":false,"flags":{}}` is accepted |
| `POST /s/` | a bare array of `$snapshot` events, `api_key` on each element, `Content-Encoding: gzip`. No `sent_at`, no `token` property. `$session_id` and `$window_id` stay in `properties` in 4.x too |
| `POST /i/v1/logs?token=phc_…` | OTLP/JSON, gzip |

## 3. Events

Common to both platforms: `$screen_name` on every event but `Application Installed`, `$is_identified`, `$app_version`, `$app_build` (a number), `$os_name`, `$os_version`, `$device_model`, `$lib`, `$lib_version`. `distinct_id` is only top-level. No `$window_id` on analytics events, only on `$snapshot`.

| Event | iOS | Android |
|---|---|---|
| `$screen` | `$screen_name` is the view controller's class without `ViewController` (`Home`), not its title. A SwiftUI screen with `.postHogScreenView("Offers")` in a hosting controller gives two: `Offers` and `OffersView`. Not sent again when the app comes back | `$screen_name` is the activity's label (`Green tea`), or its class name when the label equals the app's (`HomeActivity`). Sent again when the app comes back |
| `$autocapture` | `$event_type` is `touch` (button), `change` (text field, when editing ends), `toggle` (switch) or `value_changed` (segmented control). `$elements_chain` is a chain of class names. **No `$touch_x`** for a UIKit control, only for a SwiftUI tap (4.x) | `$event_type: "touch"`, `$touch_x`, `$touch_y`, `$elements` (array) **and** `$elements_chain`, with the view's resource name as `attr__id` |
| `$rageclick` | yes: `$event_type`, `$touch_x`, `$touch_y`, `$elements_chain` | opt-in (`captureRageClicks`) |
| `$dead_click` | not seen | opt-in (`captureDeadClicks`): the click's properties plus `$dead_click_event_timestamp`, `$dead_click_absolute_delay_ms`, `$dead_click_absolute_timeout`. `timestamp` is the click's, about 3 s before it is sent |
| `Application Installed`, `Opened`, `Backgrounded` | yes; `Opened` has `from_background`. `version` and `build` only in 3.x | the same; `Installed` and the first `Opened` have `version` and `build` in both generations |
| `Application Became Active` | never sent by either | |
| `$identify` | `$anon_distinct_id`, `$set`; the event's `distinct_id` is already the new id | the same |

**iOS autocaptures target-action controls only.** A `UIButton` built with a `UIAction` closure sends nothing (seen in a first run of the harness), so an app can have taps in its replay and none in its events.

**iOS autocapture sends text.** `$elements_chain` starts with `UITextField:text="Ada Example"`: what the user typed, and button titles (`captureAutocaptureElementText` is on by default), whatever the replay masking says (`ios-4.5.11/screenshot`, `$autocapture` on the Checkout screen). Anything that keeps the chain keeps the text.

## 4. Exceptions and crashes

Frames are outermost first, innermost last, as in Sentry. The **thrown exception is first** in `$exception_list` (`exception_id: 0`), causes follow with `mechanism.type: "chained"` and `parent_id` (`android-4.3.13/crash`). This is the same as on web and the reverse of Sentry.

| | iOS handled | iOS crash | Android handled | Android crash |
|---|---|---|---|---|
| `$exception_level` | `error` | `fatal` | `error` | `fatal` |
| `mechanism` | `generic`, `handled: true`, `synthetic: true` | `signal` with `meta.signal`, or `nsexception`; `handled: false` | `generic`, `handled: true` | `onuncaughtexception`, `handled: false` |
| `$exception_source` | none | `ios.crash_reporter` | none | none |
| Frames | symbolicated by `dladdr`: `function`, `package` (a full path), `symbol_addr` | addresses only: `package`, `module`, `image_addr`, `instruction_addr` | `module`, `function`, `filename`, `lineno`, `map_id` | the same |
| `$debug_images` | yes | yes: `debug_id`, `image_addr`, `image_size`, `arch`, `code_file` (a full path) | no | no |

**A crash carries the session it happened in, on both platforms.** It is sent on the next launch, before that launch's own events, with the crashed session's `session_id`, the crash time as `timestamp` (iOS: whole seconds) and the crashed launch's `$screen_name`. The next launch has a new session id (`ios-4.5.11/crash/000009` then `000013`; `android-4.3.13/crash/000008` then `000012`; the same on 3.x). Events and snapshots the crashed launch left on disk also arrive after the relaunch, the snapshots even after the new session's first events (`android-3.77.1/crash/000010`).

## 5. Replay

One `$snapshot` per captured step with 1 to 10 rrweb events in `$snapshot_data`, up to 50 `$snapshot` per request. rrweb events are not strictly in time order, inside a request or across two: some are up to 2 s older than one already sent (`ios-3.98.2/wireframe`). Properties are only `distinct_id`, `$session_id`, `$window_id`, `$snapshot_source: "mobile"`, `$lib`, `$lib_version`, `$snapshot_data`. `$window_id` equals `$session_id`. No `cv` compression.

| rrweb event | iOS | Android |
|---|---|---|
| 4 meta | before a full snapshot; `href` is the screen name (4.x: `Home`), a container's class (3.98.2 wireframe: `UINavigationController`) or absent (3.98.2 screenshot) | `href` is the activity class |
| 2 full snapshot | `data.wireframes[]`, `initialOffset`. Screenshot mode: one per changed frame, `[{type: "screenshot", base64, x, y, width, height, id}]`, `data:image/webp;base64,…` | the same; the base64 has line breaks in it |
| 3 incremental | `source: 2`, touch start (`type: 7`) and end (`type: 9`), `pointerType: 2`. iOS wireframe mode never sends `source: 0` | touches, and `source: 0` with `updates` in wireframe mode |
| 5 custom | none | `tag: "keyboard"`, `{open, height}` |
| 6 plugin | `rrweb/network@1`: `payload.requests[]`, the SDK's own `/flags` calls included. `rrweb/console@1`: `{level, payload}` with `payload` a **string** | network only through the OkHttp interceptor; console `payload` is an **array** |

**The recording never says whether it is masked.** With `maskAllTextInputs` and `maskAllImages` off, every key and property is the same as with them on; only the contents differ. In wireframe mode masked text is a run of `*` of the same length (`ios-3.98.2/wireframe` against `wireframe-unmasked`). In screenshot mode there is nothing to read.

## 6. Logs

Resource: `service.name` is the bundle id, `service.version`, `os.name`, `os.version`, `telemetry.sdk.name`. Scope: the SDK's name. Record attributes: `sessionId`, `posthogDistinctId`, `screen.name`, `app.state`, then the app's own. `traceId` and `spanId` are top-level when given. Only `captureLog` sends records: the mobile SDKs never send console output here, so there is no `log.source`.

## 7. Retries

| | Observed after a 500 |
|---|---|
| iOS 4.5.11 | the same batch again after 5 s, 5 s, 5 s, with `PostHog-Attempt` 2, 3, 4 and the same `PostHog-Request-Id` (`ios-4.5.11/retry-500`). Newer events wait. `/s/` is resent the same way with the same event uuids |
| Android 4.3.13 | after 5, 5, 5 and 10 s (`android-4.3.13/retry-500`) |
| 3.x | `/batch` with the same event uuids and a new `sent_at`, at the same intervals; nothing marks it as a retry. iOS adds events captured since to the resent batch (`ios-3.98.2/retry-500`) |

## 8. Answers to the spec's (verify) marks

[docs/specs/posthog-bridge.md](../../../../../docs/specs/posthog-bridge.md), draft of 2026-12-18. Web paths are under `web-posthog-js-1.467.0/`.

| Mark | Answer | Shown by |
|---|---|---|
| 3.3 "verify the minimal body each SDK accepts" (`/flags`) | `{"errorsWhileComputingFlags":false,"flags":{}}`, for posthog-js (`v=4`), posthog-ios and posthog-android (`v=2`), both generations. No SDK retried or stopped | every scenario |
| 3.3 "for `.js` wrapped as posthog-js expects" | `(function(){window._POSTHOG_REMOTE_CONFIG=window._POSTHOG_REMOTE_CONFIG||{};window._POSTHOG_REMOTE_CONFIG["<token>"]={config:{…},siteApps:[]}})();` works. Requested only with `opt_in_site_apps: true`; everything else reads the JSON `/config` | `config-js` |
| 4 "`{"api_key","batch"}` for replay (verify mobile)" | never. Mobile replay is a bare array with `api_key` on each element, in both generations | `ios-4.5.11/screenshot`, `android-3.77.1/wireframe` |
| 4 "verify which SDKs still send `offset`" | none of the five. Web and 3.x send `sent_at` (envelope; web replay: on each element), 4.x the header `PostHog-Request-Timestamp`, mobile replay no send time at all | all |
| 6 "verify which session id a crash reported on the next launch carries" | the crashed session's, on iOS and Android, 3.x and 4.x. `session.end` with reason `crash` at the exception's `timestamp` is right | `*/crash` |
| 7.2 "verify the properties posthog-ios and posthog-android send" | section 3 above. `$event_type` is not always `touch` on iOS; `$elements_chain` is on both, with text inside on iOS; `$touch_x`/`$touch_y` (points, dp) always on Android and mostly absent on iOS | `*/screenshot` |
| 7.3 "decide from the code" (crash as `app.crash` or fatal `exception`) | a capture cannot decide it. What is there to use: `$exception_level: "fatal"` with `handled: false` on both platforms; `$exception_source: "ios.crash_reporter"` on iOS only; `$debug_images` on iOS only | `*/crash` |
| 7.8 "verify the marker" (console) | web: scope name `console`, and record attribute `log.source` = `console.log`, `console.warn`, `console.error`. `captureLog` has neither. Mobile never sends console as logs | `journey-chromium` |
| 7.8 "verify its name" (session) | record attribute `sessionId`, on all SDKs. Also `posthogDistinctId`; web adds `window.id`, mobile `screen.name` and `app.state` | `journey-chromium`, `*/screenshot` |
| 8 "verify the fields" (web masking) | rrweb custom event `tag: "$session_options"`, `payload.sessionRecordingOptions`: `maskAllInputs` (boolean), `maskInputOptions` (object), `maskTextSelector` (`"*"` masks all text), `maskTextClass` | `replay-unmasked`, `replay-text-masked`, `journey-chromium` |
| 8 "verify" (mobile masking) | no SDK reports it. `true` is a guess that is wrong for an app that turned masking off | `ios-3.98.2/wireframe` against `wireframe-unmasked` |

## 9. What the spec has wrong or misses

1. **Capture V1 is missing** (sections 2, 2.1, 3.3, 4): endpoint, bearer token, top-level `session_id`, `options`, and the per-event `results` answer. Without it no posthog-ios or posthog-android 4.x analytics event is translated, and the `{"status":"Ok"}` answer of `upstream: none` loses them in the SDK. With a real upstream, only events whose result is not `drop` or `retry` were accepted.
2. **Exception order is reversed** (7.3): the thrown exception is the first element, not the last. Following the Sentry rule reports the root cause as the error.
3. **`mechanism.type` does not tell web error sources apart** (7.3): a thrown error, an unhandled rejection and a manual capture are all `generic`. Only `handled` separates automatic from manual.
4. **`ouo.replay.masked = true` by default on mobile** (8) states something no SDK sent.
5. **`$elements_chain` holds typed text and labels on iOS** (7.2, 9): take class names only, as section 9 already demands.
6. **Retries can grow** (4): posthog-ios 3.x resends a batch with newer events added. The duplicate check must be per event, not per batch or request id.
7. **base64 bodies are bare base64** (2.1, rule 4): `Content-Type: text/plain`, `?compression=base64`, no `data=` form. posthog-js can also fall back to plain JSON (`application/json`, with a preflight) when its gzip fails (`journey-webkit-json-fallback`).
8. Smaller: unload beacons carry no `beacon=1`; PostHog answers a preflight with `200`, not `204`; `$web_vitals` comes as several events per page; `$current_url` inside the vitals' `_event` objects keeps its query string; on mobile `service.version` is also in the log resource; the SDK's own `/flags` calls appear in iOS replay network data.
