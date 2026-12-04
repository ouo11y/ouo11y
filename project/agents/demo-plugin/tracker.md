# demo-plugin tracker

| Date | Event |
|---|---|
| 2026-12-04 | `examples/grafana-plugin` built and checked on env `beta-grafana-plugin-6b4d15` with `ouo-web` traffic and seeded mobile sessions: every page shows real data ([summary](summaries/2026-12-04-demo-app.md)). PR open, the founder merges |

## Open

- When `@ouo11y/kit` 0.3.0 is on npm (release PR #228): depend on `^0.3.0`, drop `@rrweb/replay`, the webpack alias and the tsconfig `paths` (README, "`@ouo11y/kit` from this repository").
- Run it on env `beta-demo` with the OTel Demo shop (web and Expo app): `scripts/run-grafana.sh beta-demo`, then `scripts/check-pages.mjs` (with `OUO_CHECK_MOBILE=1` once the Expo app sends vitals). The default funnel steps follow the shop's paths (`/`, `/product/*`, `/cart`, `/cart/checkout/*`): check them against the real paths.
- Move to its own repository (client zero) when the founder decides; ADR-0025 says client plugins live outside this repository.
- `ouo-go` gaps met here: no cross-session vitals reader (summarised from `QueryRange` records), `QueryVector` returns labels without values, `ListSessions` has no service filter.
