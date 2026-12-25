# Client SDK: Android

What building the native Android SDK ([ADR-0033](../../../docs/adr/0033-android-sdk.md)) taught us.

| Folder | What it covers |
|---|---|
| [packaging/](packaging/index.md) | OpenTelemetry on Android measured, optional libraries without dependencies, one AAR from several modules |
| [platform/](platform/index.md) | Native crashes from `ApplicationExitInfo` tombstones, starting without disk access |
| [testing/](testing/index.md) | Running a library's instrumented tests: dialogs, StrictMode, load |
| [replay/](replay/index.md) | Masking Compose without its internals' help, replay bytes as frames and as video |
