# Testing a bridge with a tap on each side

Set up on 2026-12-18 in [tests/posthog-bridge](../../../../../tests/posthog-bridge/README.md): SDK, tap A (`posthogtap -forward`), bridge, tap B (`posthogtap -sink`, the fake PostHog). A against B proves that forwarding changes nothing; B against Loki and Muninn proves the translation, since B holds exactly what PostHog took.

- **Work the expectation out from the capture, in other code.** `bridge/verify.mjs` maps events to record names itself, in JavaScript. Goldens written by the receiver only show that it did not change.
- **Match by event uuid.** Every record has `ouo.posthog.event_uuid`, so missing, doubled and unexplained records are three different findings, not one wrong count.
- **Docker reaches a tap on the Mac's loopback** through `host.docker.internal` (Docker Desktop); the tap can stay on 127.0.0.1.
- **The bridge has one upstream**, so scenarios run one at a time, and the second tap keeps one port.
- **Health and funnels of `libs/ouo-go` are about a time range.** Sequential runs make one scenario's range hold only its own sessions. `Loki.Health` reads records up to `To`, so the range must reach the last record, not only the session's start.
- **posthog-js sees an automated browser** and then sends nothing: hide `navigator.webdriver` and the HeadlessChrome brand.
- **Never pipe a test that starts processes into `head`**: the closed pipe ends it before its cleanup, the old collector keeps the ports, and the next run silently tests the old build. `failures.mjs` now refuses ports in use and stops its children on every exit.
