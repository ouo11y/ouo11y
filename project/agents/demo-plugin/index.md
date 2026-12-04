# demo-plugin

Builds the beta demo's Grafana app plugin, `ouo11y-demo-app` in [`examples/grafana-plugin`](../../../examples/grafana-plugin/README.md), on the generic libraries of [ADR-0025](../../../docs/adr/0025-generic-libs-clients-own-plugin-and-access.md): a Go backend on `libs/ouo-go`, a React frontend on `@ouo11y/kit`. It is the seed of the demo "client zero", kept under `examples/` at the founder's request until it has a repository of its own.

- Owns: `examples/grafana-plugin/`, its CI job, `project/kb/plugin/demo-app/`.
- Does not change `libs/ouo-go` or `libs/ouo-kit`; uses their released versions as a client would.

| File | Content |
|---|---|
| [tracker.md](tracker.md) | What was done and what is open |
| [summaries/](summaries/index.md) | Dated run summaries |
| [kb entries](../../kb/plugin/demo-app/index.md) | What building and running it taught |
