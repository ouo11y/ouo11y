# ADR-0034 Native iOS SDK: one dependency-free core with the rules of the React Native SDK

Status: **proposed** (2026-12-23, iOS SDK session). Checklist N105, N107, N94, N101; continues [ADR-0016](../adr-archive/0016-opentelemetry-in-process.md).

## 1. Context

`OuoSDK` 0.3 was written for the MVP stack. It sends replay to a receiver that no longer exists (N105), reads and writes files on the main thread, starts sessions for background launches, has no consent, no `beforeSend`, no URL sanitising, no way to shut down, and does not turn itself off when it fails. Since then `@ouo11y/react-native` and `@ouo11y/browser` 0.4 settled the rules, and `libs/ouo-go` and `@ouo11y/kit` read what those two emit. The iOS SDK has to emit the same and must never disturb the app it lives in.

## 2. Decision

1. **What stays.** The package, its module names, `Ouo.start(OuoConfig)`, iOS 15 as the minimum, and the lower modules (`OuoCrash`, `OuoVitals`, `OuoReplay`, `OuoReplayCore`), which React Native and Flutter compile too. `OuoSDK` is rewritten in place on top of them.
2. **No dependency.** The SDK encodes OTLP/HTTP JSON itself and does not link opentelemetry-swift. Evidence is in section 3.
3. **It joins a host's OpenTelemetry instead of owning it.** `OuoSpan.traceparent` and `Ouo.startSpan(_:attributes:traceparent:)` connect traces in both directions, `Ouo.sessionAttributes` gives an app's own span processor what to stamp, and an existing `traceparent` on a request is never replaced. The SDK sets no global tracer.
4. **One pipeline, in this order:** stamp the session under the lock, sanitise URLs, `beforeSend`, cut to size, sample, batch, disk, send. It runs on the caller's thread up to the batch, so the crash context already holds a tap when the handler of that tap crashes. App callbacks never run under the lock.
5. **Nothing waits for a disk on the main thread.** A session id exists when `start` returns. The previous run's files are read on a queue; until then, and while consent is pending, records wait in bounded memory (1000). The same wait covers a launch before the first unlock, where the files exist and cannot be read.
6. **Failure isolation.** Every entry point and callback runs in one guard that catches Objective-C exceptions, counts them, and after 20 removes the hooks and makes the SDK a no-op, saying so once (`ouo.sdk.disabled`). Hooks are installed once and become pass-through when off: undoing a swizzle would cut off whoever swizzled after us.
7. **Consent, sampling, sessions, drop counting, replay plans** follow the React Native SDK exactly, including names and defaults (background timeout 15 min, was 30 s). There is no `device.id` and no made-up user id any more (PRV-13).
8. **Public API.** Names are those of the other ouo SDKs: `recordEvent`, `recordException`, `trackNavigation`, `trackTap`, `setUser`, `setConsent`, `setGlobalAttributes`, `restartSession`, `shutdown`, `flush`, `feedback`, `replay`. `addEvent`, `captureError` and `trackScreen` stay as aliases. Options are grouped as in the React Native package (`config.session.sampleRate`, `config.replay.enabled`). No option traps or throws: values are clamped, and an unusable endpoint or credential leaves the SDK off.
9. **User and session attributes (N94)** use the names of pull request 166, as Flutter does: `setUser(_:attributes:)`, `setAttributes`, `removeAttribute` write `ouo.attr.<key>`.
10. **Replay leaves as OTLP** (ADR-0021 decision 5) through `OTLPReplayRecorder`. The old upload path in `OuoReplay` and `OuoReplayCore` is deleted.
11. **Concurrency.** Swift tools 5.9, state behind locks, public types `Sendable`. The active span is a `@TaskLocal`, so it follows `async` code and not a thread. The package builds in Swift 6 language mode apps.
12. **App extensions** link the package and get a no-op `start`.

## 3. Why no opentelemetry-swift

Checked on 2026-12-23 with `opentelemetry-swift-core` 2.6.1 and `opentelemetry-swift` 3.0.0.

- **It can break a customer's build.** Both packages now declare targets named `OpenTelemetryApi`, `OpenTelemetrySdk` and `OpenTelemetryConcurrency`. A package depending on both does not resolve (`multiple similar targets … appear in package 'opentelemetry-swift-core' and 'opentelemetry-swift'`). If ouo depended on core, an app on opentelemetry-swift 3 could not add ouo.
- **Size.** A minimal stripped arm64 release executable is 1,658,528 bytes with core's API and SDK and 50,936 without.
- **Fit.** The SDK needs two message shapes, the semantic convention names and W3C trace context. Sampling with a bypass set, the disk queue, partial success and session stamping are ours either way.

An optional product that plugs ouo into opentelemetry-swift can be added in its own package when the two upstream packages can be used together.

## 4. Consequences

- 0.3 apps change their configuration; the README has the table. It is a breaking `0.x` release.
- The session, outbox and replay rules exist once more in Swift. Tests repeat the React Native cases, and `tests/e2e/mobile-conformance` checks the result against a real stack.
- A remote kill switch is not built: no collector response for it is specified yet (client SDK spec section 8.2).

- Some costs are over the proposed budgets and are accepted for 0.4. The numbers are in the [report](../../project/agents/sdk-ios/reports/ios-sdk.html).
  - **App size.** No dependency is left to drop; the recorder, the crash handler and their Objective-C parts are the SDK.
  - **CPU on an idle screen.** Frames are counted with a `CADisplayLink`, which wakes the main thread for every frame, also when nothing moves. Pausing it on a still screen would miss the stall that ends the stillness, so it is a change of its own.
  - **Requests a minute.** A batch leaves after one second, as in the React Native SDK, so a killed app loses about a second. A longer wait saves radio and loses more.
  - **A replay capture** holds the main thread for more than a display frame. Nearly all of it is `drawHierarchy`, which UIKit allows only there. Replay is off by default, and a still screen is drawn every 4 s.

## 5. Rejected

- **Depend on `opentelemetry-swift-core`**: section 3.
- **Vendor it under other names**: hides the conflict, keeps the size, and adds a fork to maintain.
- **Put the session in an `actor`**: every call from a tap or a crash path would become asynchronous, and the context of a crash would miss the last step.
- **Remove swizzles at shutdown**: breaks another SDK that swizzled later.
