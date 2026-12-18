# posthog-bridge tracker

- [x] 2026-12-18 Design: ADR-0030 and the draft spec, from the Sentry bridge and the PostHog kb (`project/kb/vendor-internals/posthog/`).
- [x] 2026-12-18 Receiver `ouoposthog` with unit tests (session `receiver`, [summary](summaries/2026-12-18-receiver.md)).
- [x] 2026-12-18 Real SDK captures as golden fixtures: posthog-js 1.467.0, posthog-ios 4.5.11 and 3.98.2, posthog-android 4.3.13 and 3.77.1; React Native not captured (session `capture`, [summary](summaries/2026-12-18-capture.md)).
- [x] 2026-12-18 Wiring in compose, `ouo-env` and Helm; spec settled; end to end on an env with all five SDK versions, 209/209 checks, failure cases 14/14 (session `validate`, [summary](summaries/2026-12-18-validate.md), [report](reports/2026-12-18-validation.html)).
- [x] 2026-12-18 Review by a second session ([comment](https://github.com/ouo11y/ouo11y/pull/252#issuecomment-7850965251)): five must-fix and six smaller findings, all fixed; [second round](https://github.com/ouo11y/ouo11y/pull/252#issuecomment-7853248994): one must-fix and two smaller ones fixed, one left with its reason ([summary](summaries/2026-12-18-review-fixes.md)).
- [ ] The founder merges [ouo11y/ouo11y#253](https://github.com/ouo11y/ouo11y/pull/253) (collector 0.165), then the receiver's `go.mod` moves to the same version and [ouo11y/ouo11y#252](https://github.com/ouo11y/ouo11y/pull/252) can merge.
- [ ] `ouosentry`: the same `write_timeout` default, and a shared package for the forwarding code of both bridges.
- [ ] At the first collector release with the receiver (0.8): fold `compose.posthog.yaml` into `compose.yaml` and `collector/posthog.yaml` into `config.yaml`, add port 4321 and `OUO_POSTHOG_*` to `gen-quickstart.sh`, regenerate the quickstart, give the VM install a hostname for it.
- [ ] Player for `posthog-mobile/1` in `@ouo11y/kit`.
- [ ] Symbolicate bridged native iOS crashes in `libs/ouo-go` (the bridge keeps the debug images).
- [ ] Run against a real PostHog and compare counts; capture React Native and Flutter.

Commands: `cd collector/receiver/ouoposthogreceiver && go vet ./... && go test ./...`; `cd collector && builder --config builder.yaml`; end to end: [tests/posthog-bridge](../../../tests/posthog-bridge/README.md).
