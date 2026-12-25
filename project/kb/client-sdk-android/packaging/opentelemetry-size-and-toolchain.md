# OpenTelemetry on Android: size and toolchain

Measured 2026-12-23: an empty app, AGP 8.12, minSdk 24, R8 on, unsigned release APK.

| App | APK |
|---|---|
| empty | 14,844 B |
| `opentelemetry-sdk` + `opentelemetry-exporter-otlp` 1.69.1 | 392,392 B |
| `io.opentelemetry.android:android-agent` 1.9.0 | 627,288 B |

- The agent fails `checkAarMetadata` on AGP 8.12: it brings `okhttp-android:5.5.1`, which asks for compileSdk 37 and a newer plugin. The number above had the check off.
- Below minSdk 26 it needs core library desugaring in the app.
- The OTLP exporter of the Java SDK keeps nothing on disk.
- `LogRecordBuilder.setEventName` exists from `opentelemetry-api` 1.50.0.
