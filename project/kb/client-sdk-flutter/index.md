# Flutter client SDK

What we know about building `ouo11y_flutter` ([ADR-0032](../../../docs/adr/0032-flutter-sdk.md), code in [`sdk/flutter`](../../../sdk/flutter/README.md)). Researched and built 2026-12-23.

| Path | What it is |
|---|---|
| [platform/](platform/index.md) | Flutter versions, template defaults, Impeller, merged threads, Swift Package Manager and Gradle rules; the state of OpenTelemetry for Dart; publishing to pub.dev |
| [vendor-sdks/](vendor-sdks/index.md) | How the Sentry, Datadog and PostHog Flutter SDKs do replay, masking, errors, frames and HTTP, and how they have hurt host apps |
| [built/](built/index.md) | What building ours taught: masking from the widget tree, test pitfalls, the mistakes the tests caught |
