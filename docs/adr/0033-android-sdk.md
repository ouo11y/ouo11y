# ADR-0033 Android SDK: one dependency-free AAR on the replay and signals modules

Status: proposed (2026-12-23, Android SDK session). Replaces the Android part of [ADR-0016](../adr-archive/0016-opentelemetry-in-process.md) (build on `opentelemetry-android`) and [ADR-0017](../adr-archive/0017-android-signals-and-opentelemetry-android.md) decision "the native Android package registers with opentelemetry-android". The capture modules those ADRs created stay.

## Context

`sdk/android` held replay capture and crash, hang and termination signals that `@ouo11y/react-native` compiles in. A native app had no init, session, sampling, consent or exporter. The bar is every Android Must of the [feature target list](../../project/kb/client-sdk-features/target-list.md), the checks C1 to C12 of [`mobile-sdk.md`](../specs/mobile-sdk.md), and the golden rule: the app never pays for the SDK's failures.

The founder's direction of 2026-11-10 was to stand on `opentelemetry-android` and build only what it lacks, unless that is a bad fit. It was measured on 2026-12-23 against an empty app (AGP 8.12, minSdk 24, R8 on, unsigned release APK):

| App | APK | Added |
|---|---|---|
| empty | 14,844 B | |
| `opentelemetry-sdk` + `opentelemetry-exporter-otlp` 1.69.1 | 392,392 B | 378 KB |
| `io.opentelemetry.android:android-agent` 1.9.0 | 627,288 B | 612 KB |

- **It does not build in our clients' apps.** The agent brings `okhttp-android:5.5.1`, whose AAR metadata requires the app to compile against API 37 with an Android Gradle Plugin newer than 8.12. React Native 0.86 ships AGP 8.12 (compileSdk 36 at most), so adding the agent fails the build at `checkAarMetadata`. The size above needed that check switched off.
- **It decides the app's toolchain.** Below minSdk 26 the app must turn on core library desugaring.
- **It is not stable.** Most of its modules are `-alpha`, with their API and names free to change.
- **It does not remove much of our work.** Sessions with our expiry and end reasons, the bypass set, consent, `beforeSend`, URL sanitising, drop counting, terminations, replay and masking are ours in every case.
- **It shares global state.** An app that sets up OpenTelemetry itself and an SDK that brings another version of it meet on one class path.

## Decision

1. **One artifact, `ouo11y-android`, that depends on the Kotlin standard library only.** Module `sdk` compiles the sources of `replay-core`, `replay-sentry-core`, `replay`, `signals-core`, `signals` and `sdk-core` into one AAR. The modules stay for their tests and because React Native (and Flutter) vendor the first five. minSdk 24, no desugaring, compileSdk 35 to build and no requirement on the app's.
2. **OpenTelemetry is the wire, not a library.** Telemetry is OTLP/HTTP protobuf with the event names and attributes `@ouo11y/react-native` 0.4 emits, written by a small encoder (`OtlpEncoder`) on the protobuf writer replay already had.
3. **OpenTelemetry in the app works with it.** `OuoOpenTelemetry` implements the OpenTelemetry API's tracer and logger providers over this SDK, for code instrumented against the API. `opentelemetry-api` is `compileOnly`. The SDK never sets or reads the global instance.
4. **The core is plain Kotlin.** `sdk-core` holds every rule (sessions, sampling, consent, pipeline, outbox, vitals, frustration, replay plan) with the clock, the worker and the recorder as interfaces, so the rules are tested on the JVM in milliseconds. `sdk` is the Android hooks.
5. **One worker.** The app's threads take the time and the session and hand the record over. All files, encoding and timers are on `ouo-sdk`. `start` reads no file: it returns with a session id, and the previous run is read afterwards, before the first record is written.
6. **One guard.** Everything that runs on an app's thread or timer is inside `Guard.run`. At 20 internal errors the SDK removes its hooks and stops.
7. **Optional integrations are `compileOnly`**, touched only when the app has the library: OkHttp (`OkHttpClient.Builder.ouo()`), AndroidX Fragment (automatic), AndroidX Navigation (`NavController.trackScreens()`), Compose masking and labels, the OpenTelemetry API. No bytecode weaving and no Gradle plugin: an app adds one line per client instead of a build step that can break its build.
8. **Native crashes come from the system.** From Android 12, `ApplicationExitInfo` keeps the tombstone of an NDK crash; a small protobuf reader turns it into the same report iOS sends. No signal handler and no NDK code in the app. On Android 11 an NDK crash is a termination with cause `unknown`; below 11 it is not seen.
9. **Names follow the other SDKs.** `Ouo.start`, `setUser`, `addEvent`, `captureError`, `trackScreen`, `withSpan`, `flush`, `shutdown`, with `@JvmStatic` and `@JvmOverloads` for Java.

## Rules that differ from the draft spec

Where they differ the published React Native SDK wins, because the readers follow it.

- A cold start always begins a new session (the draft's SES-14 would resume one).
- An app with both `@ouo11y/react-native` and `ouo11y-android` has the shared classes twice and does not build. A React Native app uses the React Native SDK, which records its native side too.

## Consequences

- We own an OTLP encoder and an exporter: small and fully tested, but ours to follow when OTLP adds a field.
- OkHttp calls are recorded only on clients the app adds the interceptor to.
- `HttpURLConnection` and Cronet are recorded by hand (`Ouo.startRequest`).
- If `opentelemetry-android` becomes stable and stops dictating the app's compileSdk, decision 2 can be revisited behind the same public API.

## Alternatives considered

- **`opentelemetry-android` agent**: rejected on the evidence above.
- **`opentelemetry-java` SDK and OTLP exporter only**: builds everywhere, 378 KB for the encoder, batching and retry; its exporter keeps nothing on disk and the disk-buffering contrib module is alpha. The rules that are ours would sit in processors around it.
- **Several artifacts** (`-okhttp`, `-compose`, ...): rejected for now. `compileOnly` gives the same class path without version alignment between our own artifacts.
- **A Gradle plugin that instruments OkHttp and Compose**: it records clients the app never touches, and it is a build step in every client's app that has to follow every AGP and Kotlin release. It can come later, on top.
