# posthog-bridge tracker

- [x] 2026-12-18 Design: ADR-0030 and the draft spec, from the Sentry bridge and the PostHog kb (`project/kb/vendor-internals/posthog/`).
- [x] 2026-12-18 Receiver `ouoposthog` with unit tests (session `receiver`, [summary](summaries/2026-12-18-receiver.md)).
- [x] 2026-12-18 Real SDK captures as golden fixtures: posthog-js 1.467.0, posthog-ios 4.5.11 and 3.98.2, posthog-android 4.3.13 and 3.77.1; React Native not captured (session `capture`, [summary](summaries/2026-12-18-capture.md)).
- [ ] Wiring in compose, `ouo-env` and Helm; end-to-end run on an env; spec **(verify)** marks settled (session `validate`).
- [ ] Review by a second session, pull request.
- [ ] Player for `posthog-mobile/1` in `@ouo11y/kit` (not in this change).

Commands: `cd collector/receiver/ouoposthogreceiver && go vet ./... && go test ./...`; `cd collector && builder --config builder.yaml`.
