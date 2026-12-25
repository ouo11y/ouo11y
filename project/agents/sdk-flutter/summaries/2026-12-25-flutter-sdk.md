# 2026-12-25: the first version of ouo11y_flutter

Checklist N111. Result per feature, checks and numbers: [report](../reports/flutter-sdk.html). Design: [ADR-0032](../../../../docs/adr/0032-flutter-sdk.md). Knowledge: [kb](../../../kb/client-sdk-flutter/index.md).

## Done

- `sdk/flutter`: the package for iOS and Android, with the native sources of `sdk/ios` and `sdk/android` copied in by `tool/sync_native.dart`.
- `tests/e2e/mobile-conformance/flutter`: golden app and driver for the shared checker, plus a masking run in which everything moves.
- `project/agents/sdk-flutter/measure`: cost against a build without the SDK, soak, and a run next to Sentry and Crashlytics.
- CI jobs `flutter` and `flutter-ios` (Flutter 3.35.7 and 3.50.4), `release-flutter.yml`, release-please entry.

## Verified

- `flutter analyze` clean; 203 Dart tests; 15 Swift and 15 Kotlin unit tests of the plugin.
- Conformance: 21 of 21 on an Android emulator, 20 of 21 on an iOS simulator. The one failure, C8.3 (the replay of a crashed session), needs the replay core of the Swift pull request.
- Masking: 0 readable pixels in 61 pictures on Android and 71 on iOS, and in 74 on Android with Skia before the review; the control finds all four colours in a plain screenshot.
- No leak: 14 minutes of scrolling with replay settle at 85 to 91 MB (60 without); 22 minutes of an earlier build with a forced collection every minute stayed at 82 to 84 MB.
- Cost, repeated on the final code (`2923d176`) when the Mac was quiet (load 9.4 at most): start 278 → 275 → 297 ms (without, with, with replay), memory 65 → 66 → 80 MB, frame build p99 3.8 → 2.9 → 3.8 ms and p99.5 4.6 → 4.4 → 6.6 ms: the pictures cost about 2 ms in the ten slowest of 2000 frames. The soak is from before the last masking fix (load median 6, peak 152 from other work). The first numbers were taken under an unknown load; note the load beside any new ones.
- Release builds: Android with AGP 9 (both Kotlin plugins, R8, obfuscated), iOS with SwiftPM and with CocoaPods. The example compiles for web and macOS.
- Next to `sentry_flutter` and `firebase_crashlytics` on Android: 20 of 20, whichever starts first. Next to `sentry_flutter` on iOS: native crashes in both orders, with consent taken back and given again.

## What the device runs found, that unit tests had not

- A crash during the first frame had no handler yet: the first native call waits for the main thread, which draws that frame. `init` now sends `arm` on a channel of its own that is handled off the main thread.
- A crash lost the open replay chunk. Android closes it while the process dies.
- A long press that navigates was reported as a swipe; its replay touch ended in the corner of the screen.
- The feedback did not list an error recorded just before it.

The review of the Android SDK named faults of a kind this package had too, fixed here: `propagateTo` matched a longer host name, the first "no" to consent left an earlier run's replay on disk, error texts of spans were not cleaned.

The reviewer found 15 more faults with tests of their own, all answered: masks below a page inside a clip of another shape, names and places of taps inside `OuoMask`, the excluded page during a swipe back, `const` exceptions, `withSpan` with a client's own kind of future. Tests that waited a fixed time failed on slow CI machines; they wait for the condition now (`eventually`).

Second round of the review:

- An excluded page is now looked for in each picture's own walk over the tree (`pages.dart`), not only by the name of the screen: transitions of any length, a swipe back, nested navigators and see-through pages are one rule. The gesture callbacks of the first round are gone.
- With Sentry installed after ouo, taking the iOS crash handlers out and putting them back made both SDKs call each other for ever: the app froze where it should crash. The handlers go in once per process now. ouo11y/ouo11y#256 changes `OuoCrash.uninstall` to do the same; once it is merged, `stopCrash` can be one call to it.

Fifth round: masks were found after the frame, where a `dispose` or an older frame callback of the app could already have moved them; a masked text was readable for one picture. They are found while the painted layers go into the frame now (`RenderReplayBoundary`, `late_changes_test.dart`).

The last conformance runs failed twice through the golden app, not the SDK, and passed before by luck:

- C2.3: on Android the app noted the crash time when it asked for the crash; the main thread, busy with the first frame, threw 0.3 to 0.6 s later. The SDK's time was within 27 ms of the throw.
- C8.3: the moving square had two colours. Two pictures a second apart could be the same, which replay does not record, so the replay ended early in 3 of 10 crashes (one of them before the first picture was ready, just after the emulator's boot). It has six greys now; the replay then ended with the last picture in 9 of 9.

Two conformance runs on one Mac must not share the proxy's port: another suite's mode changes looked like a delivery bug here. The driver takes a random port.

Once I ran my emulator for some minutes without holding a device slot, over the machine's limit; the start script now refuses that.

## Not verified

The list is at the end of the report. In short: no phone, Flutter 3.35 with AGP 8.9 in CI only, Crashlytics next to ouo on iOS, an iOS release build running.

## For the next session

- **The checker** is in the Android SDK's pull request (`tests/e2e/mobile-conformance/`, by the Kotlin session). Until it is on `main`, pass `--shared <its folder>`.
- **Whichever of the three mobile pull requests lands last adapts the plugin** (tried in a scratch copy with both branches: compiles, unit tests pass):
  - after the Swift one: in `tool/sync_native.dart` replace `ChunkSpool.swift` and `ChunkUploader.swift` with `Transport.swift`; in `Core/ReplayFeed.swift` call `ReplayDelivery.basicAuthorization` and drop the `default` case. A crash on iOS then keeps the replay's open chunk.
  - after the Kotlin one: in `ReplayFeed.kt` pass `UrlConnectionTransport` to `retarget`.
- `tracing.propagateTo` in `sdk/react-native` compares a string prefix (`matchesAny` in `src/url.ts`): `https://api.shop` matches `https://api.shop.evil.example`. Not changed here.
- Dart symbols are not resolved on read; the records carry the build id (`ouo.dart.*`).

## Toolchain on the Mac

Flutter 3.50.4 in `~/development/flutter` (shallow clone of the official repository, analytics off). To remove it: delete that folder and `~/.pub-cache`. Builds also put `~/.gradle/wrapper/dists/gradle-8.12-bin`, `~/.gradle/caches/8.12` and the NDK 28.2.13676358 (`sdkmanager --uninstall "ndk;28.2.13676358"`) there. Simulator and AVD are both named `ouo-flutter-1`.

Dependencies added: none at run time. For tests, only what Flutter brings. The golden app uses `webview_flutter`: a real web view has to be masked.
