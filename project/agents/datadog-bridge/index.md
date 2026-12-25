# datadog-bridge

Builds the Datadog SDK bridge: apps on the Datadog SDKs point their endpoints at `ouo-collector`, which forwards to Datadog and translates a copy into ouo records, spans and replays ([ADR-0031](../../../docs/adr/0031-datadog-sdk-bridge.md), [spec](../../../docs/specs/datadog-bridge.md)).

- Owns: `collector/receiver/ouodatadogreceiver/`, `collector/tools/datadogtap/`, the receiver's wiring in `collector/builder.yaml` and `deploy/`, `tests/datadog-bridge/`, the spec, this folder.
- Does not change the other receivers, `sdk/`, `services/`, `libs/` (gaps found there are recorded, not patched).

| File | Content |
|---|---|
| [tracker.md](tracker.md) | What was done and what is open |
| [summaries/](summaries/index.md) | Dated run summaries |
| [reports/](reports/index.md) | HTML reports |
