# sdk-flutter

Owns `sdk/flutter` (`ouo11y_flutter`), its conformance driver `tests/e2e/mobile-conformance/flutter/`, and [ADR-0032](../../../docs/adr/0032-flutter-sdk.md). Knowledge: [`project/kb/client-sdk-flutter/`](../../kb/client-sdk-flutter/index.md).

| Path | What it is |
|---|---|
| [tracker.md](tracker.md) | Work items and the commands that check the package |
| [summaries/](summaries/index.md) | One entry per run |
| [reports/](reports/index.md) | HTML: result per feature, overhead |
| `measure/` | `bench.mjs`: the same app without and with the SDK (start, frames, memory, bytes, size). `coexist.mjs`: ouo, `sentry_flutter` and `firebase_crashlytics` in one release build |
