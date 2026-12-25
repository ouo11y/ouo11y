# opentelemetry-swift next to ouo

Checked 2026-12-23 with `opentelemetry-swift-core` 2.6.1 and `opentelemetry-swift` 3.0.0.

- Both packages declare targets named `OpenTelemetryApi`, `OpenTelemetrySdk` and `OpenTelemetryConcurrency`; a graph with both does not resolve (`multiple similar targets`). An SDK depending on either blocks apps on the other.
- `URLSessionInstrumentation` and ouo both hook `URLSessionTask.resume` and inject `traceparent`. ouo never replaces one that is set, so whichever starts first decides the header; both record their own span.
- Its initializer searches every loaded class for session delegates unless `delegateClassesToInstrument` is given: measured by its own README in hundreds of milliseconds in large apps. That is the host's cost, not ouo's.
- The check that runs both, with Sentry and Firebase Performance, is [`project/agents/sdk-ios/measure/coexist`](../../../agents/sdk-ios/measure/coexist/).
