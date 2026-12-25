# Changelog

## 0.1.0

First release of the native Android SDK ([ADR-0033](../../docs/adr/0033-android-sdk.md)).

### Added

- `Ouo.start` with one `OuoConfig`, for Kotlin and Java, minSdk 24, no dependency but the Kotlin standard library.
- Sessions with timeouts, sampling, consent, `beforeSend`, URL sanitising, user and session attributes.
- Uncaught exceptions, handled errors, hangs, native crashes from system tombstones (Android 12+), foreground terminations (Android 11+).
- App start, time to initial and full display, slow and frozen frames.
- Screens from Activities, Fragments and Navigation (Compose included), taps, rage and error taps.
- OkHttp spans with `traceparent` for listed backends, spans, logs, events, feedback, and the OpenTelemetry API over the same pipeline.
- Masked session replay with Compose support, whole sessions or a buffer sent on an error.
- Delivery through a disk outbox with gzip, retries and bounds.
