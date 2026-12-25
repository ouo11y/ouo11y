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
| All test bundles; the address sanitizer (`ASAN_OPTIONS=quarantine_size_mb=1:handle_segv=0:handle_sigbus=0`: the crash tests need their signals, one test measures memory) | macOS |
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
- Text removed, hidden or replaced in the run loop pass of a capture was readable: the picture is one pass behind the view tree. A frame now waits until every pass for 50 ms saw the same things to mask; that rule replaced the code that watched for motion. See the [kb](../../../kb/client-sdk-ios/replay/swiftui-layers.md).
- Text used as a `mask` (a SwiftUI gradient text on iOS 26, a label as `view.mask`) was readable (CI on iOS 26.4 found it).
- Text hidden, removed or replaced with a cross-dissolve was readable for as long as it ran. A visible layer with a `CATransition` gives no frame.
- Text on its way out of the window (a toast, a marquee, a card that shrinks away) was readable: the tree has its end place. The screen's place counts too now.
- Text that began to move as its picture was drawn was beside its mask. A look right after the draw did not see it; `CATransaction.flush()` before that look renews the presentation layers, and it does.
- SwiftUI screens with a colour, a gradient or a bottom toolbar were black in the replay. The gallery limits that now.
- `pixel/video` recorded once per process: the recorder was gone before its last segment was written.
- The measuring apps were stamped with the iOS 15 and 16 SDK, so they showed only SwiftUI's old drawing. `measure/stamp.sh` sets it, and the gallery runs in both forms. Masks reach out to whole pixels (the Android session's finding).
- A still screen was captured every second. It is drawn every 4 s now, and looked at every second.
- An error or a feedback in the moment the launch delivers the records that waited could overtake the steps before it (CI found it).
- An exporter test took it that 130 records are always three requests; a flush may start while records are still added.
- A replay test failed 2 of 5 runs on the strict thread pool: its uploader "that always fails" ran out of failures after 500. It fails for good now.
- C8.3 failed one run in eight because of the golden app's own [pulse](../../../kb/client-sdk-ios/testing/golden-app-pulse.md).

## Choices

- The kill switch from the server is not built: no response for it is specified.
- ouo started after Sentry does not see a signal crash. It is documented and logged, not worked around: that would need a Mach exception port that competes with Sentry's.
- Dependencies: none in the package. The coexistence harness builds against Sentry, Firebase and opentelemetry-swift because those are what it tests.

## Over the proposed budgets

App size (+670 KiB zipped, 500 proposed), CPU on an idle screen (336 ms a minute, 300 proposed; 1275 with replay, 1000 proposed) and requests (40 a minute, 24 proposed). Idle CPU and requests are as in 0.3; the size grew with the features.

## Not verified

- No physical iPhone (N51, battery). This Mac has iOS 27.0; CI runs the UIKit masking tests and the OCR gallery on iOS 26; no older iOS was run.
- Conformance, coexistence, soak and overhead run by hand.
- C8.3 alone: 4 of 4 repeats on the final code and 15 of 15 on the three versions before, plus one void run (the shared test proxy crashed, reported to its owner). Before that, two of 22 on a loaded Mac had no replay. In the second one (load 160) `session.start` was missing too: 2.5 s after the first screen the SDK's background queues had not run. What is in memory at a crash is lost; the crash was reported.
- The end of the background time (`BackgroundTask`) has no automated test.
- A text shadow that falls outside its text is not masked (README).

## Next

- Merge the Android pull request first: it brings the checker the iOS driver uses.
- [PR 205](https://github.com/ouo11y/ouo11y/pull/205) can be closed; its test fixes are here. [PR 139](https://github.com/ouo11y/ouo11y/pull/139) then releases 0.4.0.
