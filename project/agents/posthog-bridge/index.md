# posthog-bridge

Builds the PostHog SDK bridge: apps on the PostHog SDKs point their host at `ouo-collector`, which forwards to PostHog and translates a copy into ouo records and replays ([ADR-0030](../../../docs/adr/0030-posthog-sdk-bridge.md), [spec](../../../docs/specs/posthog-bridge.md)).

- Owns: `collector/receiver/ouoposthogreceiver/`, `collector/tools/posthogtap/`, the receiver's wiring in `collector/builder.yaml` and `deploy/`, `tests/posthog-bridge/`, the spec, this folder.
- Does not change `collector/receiver/ouosentryreceiver/`, `sdk/`, `services/`, `libs/` (gaps found there are recorded, not patched).

| File | Content |
|---|---|
| [tracker.md](tracker.md) | What was done and what is open |
| [summaries/](summaries/index.md) | Dated run summaries, one per session |
| [reports/](reports/index.md) | HTML reports |
