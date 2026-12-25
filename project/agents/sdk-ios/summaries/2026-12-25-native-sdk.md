# 2026-12-25: the native iOS SDK

## What was done

- `OuoSDK` was rewritten on the client SDK spec ([ADR-0034](../../../../docs/adr/0034-ios-sdk.md)): sessions, sampling, consent, `beforeSend`, crashes, hangs, vitals, screens, taps, `URLSession`, spans, logs, feedback, replay. Swift and Objective-C, iOS 15, no dependency. A breaking 0.4; the [README](../../../../sdk/ios/README.md) has the migration table.
- Replay goes to `/v1/logs` only; the uploader for `/v1/replay/chunks` is deleted (N105, iOS part). It survives a crash, and SwiftUI is masked where iOS 26 and later draw it.
- `tests/e2e/mobile-conformance/ios`: a UIKit and a SwiftUI golden app and their driver, on the checker of the Android pull request (N101).
- N84, N87 and N108 are closed. CI runs the Swift suite in parallel and the masking tests on a simulator.

## What was verified, and how

Numbers are in the [report](../reports/ios-sdk.html).

| What | Where |
|---|---|
| All test bundles; thread and address sanitizer | macOS |
| All test bundles, also with the thread sanitizer | iOS 27.0 simulator |
| Conformance, 21 of 21 checks for each app | Release, env `sdk-swift` |
| Masking read by OCR; ouo with Sentry, Firebase and opentelemetry-swift; soak; overhead | iOS 27.0 simulator |
| `@ouo11y/react-native`: Vitest, `tsc`, its iOS module built in a blank Expo app in Release | not run on a device |

## Bugs the simulator runs found, all fixed

- Every screen shown leaked about 600 bytes (its vitals record and that record's timer held each other). The soak found it.
- SwiftUI text and images were readable in the replay of an app built with the SDK of iOS 26 or later. **`@ouo11y/react-native` 0.4.0 has this leak** for SwiftUI content and needs a release.
- A crash lost the last seconds of its replay.
- What a crash left was not sent when the next session does not record.
- With 500 requests waiting, every write and every send left up to 7 MB in the autorelease pool: 1.37 GiB in a soak on a starved Mac. See the [kb](../../../kb/client-sdk-ios/platform/dispatch-autorelease.md). **`@ouo11y/react-native` 0.4.0 compiles the same file.**
- Feedback chose its screenshot flag before the session could change (N84).

## What the review found, all fixed

- Stopping and starting ouo behind a crash reporter that started later made the two handlers call each other for ever. Handlers go in once per process now; see the [kb](../../../kb/client-sdk-ios/platform/other-crash-reporters.md).
- Declined replay consent left the files of the run before. `replay` consent has three states: not asked, yes, no.
- A record held in `beforeSend` while consent was withdrawn was still sent.
- A kill in the middle of a triggered replay lost its trigger.
- Images in layer contents, snapshot copies and layers added without their view were not masked; see the [kb](../../../kb/client-sdk-ios/replay/swiftui-layers.md).
- SwiftUI text that moves or fades in was readable: iOS 27 animates it in the render tree only, iOS 26 moves the model with the render a frame behind (CI on iOS 26.4 found that one); see the [kb](../../../kb/client-sdk-ios/replay/swiftui-layers.md).
- An error or a feedback in the moment the launch delivers the records that waited could overtake the steps before it (CI found it).
- C8.3 failed one run in eight because of the golden app's own [pulse](../../../kb/client-sdk-ios/testing/golden-app-pulse.md).

## Choices

- The kill switch from the server is not built: no response for it is specified.
- ouo started after Sentry does not see a signal crash. It is documented and logged, not worked around: that would need a Mach exception port that competes with Sentry's.
- Dependencies: none in the package. The coexistence harness builds against Sentry, Firebase and opentelemetry-swift because those are what it tests.

## Over the proposed budgets

App size (+658 KiB zipped, 500 proposed), CPU on an idle screen (425 ms a minute, 300 proposed; 2368 with replay, 1000 proposed) and requests (39 a minute, 24 proposed). Idle CPU and requests are as in 0.3; the size grew with the features.

## Not verified

- No physical iPhone (N51, battery), and no iOS but 27.0.
- Conformance, coexistence, OCR, soak and overhead run by hand.
- C8.3 alone, 16 repeats on a loaded Mac: one had no replay, probably because its first frame was still being encoded at the crash.
- The end of the background time (`BackgroundTask`) has no automated test.

## Next

- Merge the Android pull request first: it brings the checker the iOS driver uses.
- [PR 205](https://github.com/ouo11y/ouo11y/pull/205) can be closed; its test fixes are here. [PR 139](https://github.com/ouo11y/ouo11y/pull/139) then releases 0.4.0.
