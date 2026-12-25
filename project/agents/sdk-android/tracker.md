# Tracker: sdk-android

| Step | State | Verified by |
|---|---|---|
| ADR-0033 | written | measurements in the ADR |
| Shared conformance checker | done | its node and Go tests |
| Core: sessions, sampling, consent, pipeline, outbox | done | `:sdk-core:test` |
| Hooks: errors, hangs, tombstones, vitals, screens, taps, OkHttp | done | `SdkTest` on API 24, 35, 36.1; C1 to C11 |
| Replay: OTLP only, all windows, Compose masks | done | `:replay-core:test`, `RecorderTest`, `MaskPixelTest`, `ComposeMaskTest` on API 24, 35, 36.1 |
| Host safety: faults, StrictMode, leaks, second process | done | `HarmlessTest`, `StrictModeTest`, `RecorderStrictModeTest` |
| Conformance against an env | done, by hand | 21 of 21 on API 35, minified; CI is open (N101) |
| Overhead against a build without the SDK, soak | done on an emulator | [report](reports/android-sdk.html); no phone |
| Release pipeline | written | dry run on the PR; keys are the founder's (N109) |

## Commands

```bash
cd sdk/android
./gradlew :replay-core:test :signals-core:test :sdk-core:test
./gradlew :sdk:connectedDebugAndroidTest :replay:connectedDebugAndroidTest
./gradlew :sample:assembleRelease
node --test ../../tests/e2e/mobile-conformance/test/*.test.mjs
node scripts/overhead.mjs --serial emulator-5554            # against the sample without the SDK
node scripts/soak.mjs --serial emulator-5554 --minutes 20
node ../../tests/e2e/mobile-conformance/android/run.mjs --serial emulator-5554   # needs an ouo-env
```
