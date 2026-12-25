# 2026-12-23: the native Android SDK

## What was done

- `sdk/android` became a complete SDK: `Ouo.start(app, OuoConfig(...))` for Kotlin and Java, one AAR that needs only the Kotlin standard library ([ADR-0033](../../../../docs/adr/0033-android-sdk.md)). Feature by feature: [gap list](../findings/gap-list.md).
- Replay records every window of the app and masks Compose per element. The upload path to `:4319/v1/replay/chunks` is gone from Android and from the React Native module (N105).
- `tests/e2e/mobile-conformance/`: one checker for every native SDK, reading Loki, Tempo and Muninn, and the sessions through `libs/ouo-go` (N101). Android's driver and golden app (`sdk/android/sample`).
- `release-android.yml`, the `android` release-please component, CI job `android` extended and job `mobile-conformance` added.

## What was verified, and how

See the [report](../reports/android-sdk.html) for numbers.

| What | Where |
|---|---|
| Unit tests of the three core modules | JVM |
| Instrumented tests of `sdk` and `replay` | emulators API 24, 35 and 36.1 |
| Conformance, 21 of 21 checks | minified sample, API 35, env `sdk-kotlin` |
| `@ouo11y/react-native`: Vitest, `tsc`, its Android module compiled in an Expo host app, debug and release | |
| README quickstart in Java from a Maven repository, minified, `compileSdk` 34 | built, not run |

## Bugs the device runs found, all fixed

- Two threads leaked on every `shutdown`; `flush` and `shutdown` never answered after an internal failure.
- The previous run's crash was lost when the worker loaded it before it knew the folder (2 of 5 starts on a fast emulator), and after a `kill -9` the exit record came later than the next start.
- Replay and the lifecycle took a splash screen's `stopped` for the background.
- A minified app with `compileSdk` below 35 did not build.
- A long press that opens a screen was not recorded; feedback on a still screen had no frame.

## What the review found, all fixed

The reviewer broke the first version with probes; each is now a test (`MovedViewsTest`, `ComposeMaskTest`, `SdkTest`, `HarmlessTest`, `PipelineTest`, `ValuesTest`).

- **Masks missed what Android draws elsewhere**: running view animations, removed views that fade out, views in an overlay, stretched lists (also under a finger that holds still), lazy items that fade out, Material chips, number pickers, custom views ([kb](../../../kb/client-sdk-android/replay/views-drawn-elsewhere.md)).
- A denial did not delete an earlier run's replay when replay had not run yet, and `shutdown` while consent was pending sent what it held.
- `propagateTo` compared text: `https://api.example.com@evil.example` matched. It compares scheme, host and port now.
- A span's error message skipped URL sanitising and `beforeSend`.
- `beforeSend` could run while the main thread waited for the session's lock.
- Runs of one process overlapped: a start right after a `shutdown` waits, on the worker, until the run before it has ended. An old run's denial deleted the new run's crash report.
- A crash the app's own handler swallowed was reported as the end of the process.
- Nulls from Java threw, or counted as internal errors.
- Masks were rounded to the nearest frame pixel and used the width's scale down the screen too: a row of glyph tops showed while a list scrolled. They round outwards now, with one scale per axis.
- `url.full` of spans the app or an OpenTelemetry instrumentation makes was not sanitised (the React Native SDK leaves it to the app; the spec's PRV-10 does not).
- Baggage was sent while the user's consent was pending. `traceparent` still is, as in the browser SDK: its ids are random per request and are stored nowhere.
- A `start` that failed half way left its hooks.
- A denial that waited for the disk queue while a shutdown closed it waited for ever: one thread leaked, and the next start waited 10 s for it.
- Text that had just left a screen with a spinner was readable in replay, about 1 capture in 20 (`LeavingTextTest`, [kb](../../../kb/client-sdk-android/replay/surface-behind-the-tree.md)). A capture now waits until the frame its masks belong to is on the surface. `@ouo11y/react-native` 0.4.0 has the same rule, so probably the same leak: it needs a release with these sources.
- After an internal error during a capture the next one could write into the same bitmap (found while fixing the one above).

The reviewer approved `a8fc7013` (its product code) on 2026-12-25, after its own probe found nothing readable on Android 7 and 15.

And one that a conformance run found: when the main thread was held up during the start, the worker looked for a session before there was one, and `session.start` was never sent (`SessionTest`).

## Not verified

- Android 8 and 9: no image here. Their way of waiting for the frame is tested on Android 15 with the commit callback switched off.
- No physical phone, no app of a client. The overhead numbers are an emulator's.
- The conformance suite does not run in CI, and the instrumented tests are only compiled there.
- `release-android.yml` has not run on GitHub before this PR; nothing was published.
- The React Native module was compiled, not run on a device, after the replay changes.
- Compose: run on 1.7.6 with material3 1.3.1 only.
- Four of eight soaks ended in an ANR; the last, planned for 40 minutes, after 17.6. The app without the SDK has them as often in the same rounds (6 in 587 against 5 in 579), but the numbers are small and frames over 3 s were more common with the SDK (21 against 10). Only a phone can settle it (report, section 4).
- A view that was in a `ViewOverlay` before recording began, and pictures of views that transitions draw, are not masked (README, Privacy).
- No CI job compiles the React Native module's Kotlin against these sources; it was done by hand in a host app.

## Next

1. The founder's Maven Central namespace, token and signing key (N109, `docs/releasing.md` section 8).
2. An emulator job in CI for the instrumented tests and the suite (N101).
3. Upload of R8 mappings and retrace (N110; PR 210 has a start).
4. `sdk/ios` still has the old upload path (N105).
