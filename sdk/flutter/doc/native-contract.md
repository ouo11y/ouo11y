# Dart to native contract

One `MethodChannel`, `dev.ouo/flutter`, standard codec (and `dev.ouo/flutter/early` for `arm`). Dart owns the session, the telemetry queue and every decision ([ADR-0032](../../../docs/adr/0032-flutter-sdk.md)); native never makes a session id. A native method never throws into the app: a failure is a `null` answer.

## Dart calls native

| Method | Arguments | Answer |
|---|---|---|
| `attach` | `{sessionId, startedAtMs}` when crashes may be recorded, else none: the first attach of a process installs the crash handler with them, unless `arm` did | `{granted: false, reason: "other_engine" or "headless"}`, or `{granted: true, directory, firstAttach, pendingReport?, appStart: {processStartMs, type, prewarmed}, resource: {os.name, os.version, device.*}, simulator, locale?}` |
| `arm` | `{sessionId, startedAtMs}` | none. Sent by `init` itself, when crashes may be recorded, on the channel `dev.ouo/flutter/early`, whose handler does not wait for the main thread. The first one of a process with a screen installs the crash handler; `attach` still hands over the previous report |
| `installCrash` | `{sessionId, startedAtMs}` | bool. Also starts the hang watchdog |
| `stopCrash` | none | bool. Consent was withdrawn: no crash is kept from now on, until the next `installCrash`. The handlers stay in place and pass crashes on. The native run record then names the session `consent-withdrawn`; Dart drops a report with that name |
| `setSession` | `{sessionId, startedAtMs}` | none |
| `errorContext` | none | `{memoryFootprintBytes?, memoryAvailableBytes?, networkType?}` |
| `replayStart` | `{sessionId, projectId, projectToken, logsUrl, resource, schemaUrl, scopeVersion, previousExit?, bufferSeconds?, debug}` | bool |
| `replayFrame` | `{pixels: Uint8List, width, height, scale, reason, timestampMs, keyframe}` | bool: false when the stream ended on its own |
| `replayTouch` | `{phase: began, moved or ended, x, y, timestampMs}` | none |
| `replayGap` | none | none. Capture paused or the app went to the background: cut the chunk, try to send |
| `replayRotate` | `{sessionId}` | none |
| `replayCapture` | `{trigger}` | none |
| `replaySetViewId` | `{id}` | none |
| `replayEnd` | `{reason: stop or session_end}` | none |
| `replayDiscard` | none | after the queue was deleted |
| `replayFlush` | none | after the open chunk was cut and a send was tried |
| `replayDiagnostics` | none | cumulative counters by name |
| `detach` | none | none. Gives ownership back |

`pixels` are RGBA, 8 bits each, premultiplied, `width * height * 4` bytes, and **already masked**: native code never receives an unmasked picture. `scale` is picture pixels per logical pixel. `timestampMs` is epoch milliseconds. `reason` is `timer`, `navigation`, `resume` or `feedback`; anything else is written as `timer`. A `feedback` frame is always a full image and is never dropped because the encoder is behind.

## Native calls Dart

| Method | Arguments | When |
|---|---|---|
| `onHang` | `{report}` | A main-thread hang is over (report format of `sdk/react-native/src/crash.ts`) |
| `onOwnershipAvailable` | none | The owning engine is gone, or this engine got a screen: call `attach` again |

## Ownership

One engine per process owns the SDK. `attach` grants it to the first engine that has a screen (Android: an activity is attached; iOS: the app is not in the background), to the owner again (a hot restart, with `firstAttach` false), and to nobody else. An engine that is destroyed gives it back.
