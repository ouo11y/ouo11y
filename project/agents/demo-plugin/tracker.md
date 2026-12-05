# demo-plugin tracker

| Date | Event |
|---|---|
| 2026-12-04 | `examples/grafana-plugin` built and checked on env `beta-grafana-plugin-6b4d15` with `ouo-web` traffic and seeded mobile sessions: every page shows real data ([summary](summaries/2026-12-04-demo-app.md)). PR open, the founder merges |
| 2026-12-05 | Moved and renamed to `examples/otel-demo/astronomy-shop-app` (`astronomy-shop-app`, app + nested datasource, own Grafana image) and rebuilt around the shop's business: order chain, flows, SLOs, business alerts; work continued by the beta-demo agent ([summary](../beta-demo/summaries/2026-12-04-astronomy-shop-app.md)) |

## Open

- Move to its own repository (client zero) when the founder decides; ADR-0025 says client plugins live outside this repository.
- `ouo-go` gaps met here: no cross-session vitals reader (summarised from `QueryRange` records, with copies of ouo-go's selector checks), `QueryVector` returns labels without values (the shop's business numbers query Loki and Mimir directly, `pkg/plugin/shop.go`), `ListSessions` has no service filter (the Sessions page filters the newest 500 by service), `Health` has no per-slice answer (the page makes 1 + 24 reads, each with its own lookback).
