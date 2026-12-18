# posthog-bridge tracker

- [x] 2026-12-18 Design: ADR-0030 and the draft spec, from the Sentry bridge and the PostHog kb (`project/kb/vendor-internals/posthog/`).
- [x] 2026-12-18 Receiver `ouoposthog` with unit tests (session `receiver`, [summary](summaries/2026-12-18-receiver.md)).
- [ ] Real SDK captures as golden fixtures: posthog-js, posthog-ios, posthog-android where an emulator exists (session `capture`).
- [ ] Wiring in compose, `ouo-env` and Helm; end-to-end run on an env; spec **(verify)** marks settled (session `validate`).
- [ ] Review by a second session, pull request.
- [ ] Player for `posthog-mobile/1` in `@ouo11y/kit` (not in this change).

Commands: `cd collector/receiver/ouoposthogreceiver && go vet ./... && go test ./...`; `cd collector && builder --config builder.yaml`.
