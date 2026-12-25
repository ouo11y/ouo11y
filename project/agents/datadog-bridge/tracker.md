# datadog-bridge tracker

- [x] 2026-12-23 Research: real SDK traffic captured with a recording tap, SDK sources read ([kb](../../kb/vendor-internals/datadog/bridge/index.md)).
- [x] 2026-12-23 [ADR-0031](../../../docs/adr/0031-datadog-sdk-bridge.md) and the [spec](../../../docs/specs/datadog-bridge.md).
- [x] 2026-12-23 Receiver `ouodatadog` with unit, golden, fuzz and failure tests; wiring in compose, `ouo-env`, Helm and CI.
- [x] 2026-12-25 Golden fixtures from the browser SDK 7.22.0, dd-sdk-ios 3.24.0 and dd-sdk-android 3.18.0.
- [x] 2026-12-25 End to end on an env ([summary](summaries/2026-12-25-bridge.md), [report](reports/2026-12-25-validation.html)).
- [ ] Players for `datadog-browser/1` and `datadog-mobile/1` in `@ouo11y/kit`.
- [ ] A place in Muninn for the images of mobile replays (dropped and counted as `replay_image`).
- [ ] Capture React Native and Flutter: what the spec says about them is from their source.
- [ ] Run against a real Datadog intake and compare counts.
- [ ] Android: retrace R8 stacks and symbolicate NDK stacks of bridged crashes. iOS frames and images are already in the form `libs/ouo-go` symbolicates.
- [ ] One package for the forwarding code of the three bridges.
- [ ] At the first collector release with the receiver: fold `compose.datadog.yaml` into `compose.yaml` and `collector/datadog.yaml` into `config.yaml`, regenerate the quickstart, give the VM install a hostname for it.

Commands: `cd collector/receiver/ouodatadogreceiver && go vet ./... && go test ./...`; `cd collector && builder --config builder.yaml`; end to end and failure cases: [tests/datadog-bridge](../../../tests/datadog-bridge/README.md).
