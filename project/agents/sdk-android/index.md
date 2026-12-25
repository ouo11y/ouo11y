# sdk-android

The native Android SDK (Kotlin and Java) in `sdk/android`, and the shared mobile conformance checker in `tests/e2e/mobile-conformance`.

- Owns: `sdk/android/`, `tests/e2e/mobile-conformance/` (not the `ios/` and `flutter/` drivers), `docs/adr/0033-android-sdk.md`, `.github/workflows/release-android.yml`, `project/kb/client-sdk-android/`.
- `@ouo11y/react-native` and Flutter compile the `replay*` and `signals*` modules: a change there is a change to them.

| File | Content |
|---|---|
| [tracker.md](tracker.md) | Phases, what is verified and how, what is open |
| [findings/gap-list.md](findings/gap-list.md) | Every Must for Android, where it is implemented, and what proves it |
| [reports/android-sdk.html](reports/android-sdk.html) | Feature by feature, conformance, safety and overhead |
| [summaries/](summaries/index.md) | Dated run summaries |
