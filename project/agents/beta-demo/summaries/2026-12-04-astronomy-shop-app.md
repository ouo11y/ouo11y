# 2026-12-04: the Astronomy Shop app, and the Loki and ouo-go fixes behind "the demo is not working"

The founder opened the env's Grafana and found the MVP plugin ("ouo11y RUM", through rum-api) failing with a Loki timeout. They asked why it was called that, and to build the demo's plugin the way client plugins are built (one per client, named after the client), on `ouo-go` and `ouo-kit`. They also asked how to see the shop and whether they can sign in.

## Done

- **Root cause 1, Loki** ([#247](https://github.com/ouo11y/ouo11y/pull/247)). Loki's query frontend dropped every result over 4 MiB (gRPC), so a 5000-line page (about 6 MB) hung until a timeout. `grpc_server_max_{recv,send}_msg_size` is now 64 MiB in compose, quickstart and Helm. Review approved, author agreed.
- **Root cause 2, `ouo-go`** ([#248](https://github.com/ouo11y/ouo11y/pull/248)):
  - `Health` and the funnel step suggestions add `| session_id != ""`, so the OTel Demo backends' events (180k records) are not read;
  - `ListSessions`' replay hint asks only about the listed sessions, 100 per query; past 500 replayed sessions it used to fail silently.
  - Review approved for the first commit; the two later commits were sent to the reviewer.
- **`examples/otel-demo/astronomy-shop-app`** (branch `claude/astronomy-shop-app`). This is PR #236's `ouo11y-demo-app`, rebuilt in the client shape:
  - the app `astronomy-shop-app` is frontend only, with a new Overview page;
  - the nested datasource `astronomy-shop-datasource` is the only backend (Go on `ouo-go`, with a health check);
  - a Grafana 13.2.5 image with the plugin built in, provisioned, and the app as the home page;
  - it runs as the shop's `shop-grafana`, which Envoy serves at http://localhost:8080/grafana/.
  - CI, ADR-0025 amendment 2 and the kb links follow the move.
- kb: [running-it-on-ouo.md](../../../kb/demo/otel-demo/running-it-on-ouo.md) has four new traps (Loki gRPC, backend events, Loki `/ready`, the `grafana` name on two networks); [loki-answers.md](../../../kb/plugin/backend/loki-answers.md) is updated in #247.

## Verified, and how

- On env `beta-demo` after the 18-minute load test (1,098 sessions in 24 hours), with #247's Loki config mounted:
  - 6-hour session reads went from a 502 after 60 s to 1.3 s;
  - Health over 24 hours went from 40–90 s to 2.9 s (with #248);
  - the replay hint now marks 229 of 485 listed sessions; before, it marked none.
- `node scripts/check-pages.mjs` against http://localhost:8080/grafana reports "all pages have data": 5 pages served, module.js, the datasource health check, sessions, a session with 49 traces and a replay, an `rrweb/2` replay manifest and chunk, funnels, Health (96.08% healthy) and web and mobile vitals.
- In the browser pane, signing in (admin / testing567) lands on the Overview: 1098 sessions, 96.1% healthy, 30.9% checkout conversion, LCP p75 612 ms, INP p75 64 ms, and the newest errored sessions. A session page plays its replay beside the timeline.
- `npm run typecheck`, Vitest (20 tests), webpack, `go vet` and `go test` pass; the image's build runs them too.

## Dependencies

- `ouo-go` is pinned to the pseudo-version of #248's head (`v0.3.1-0.20261204211241-9ddaa3d27564`), with no `replace`, until #248 is released; then the pin moves to the release.
- No new packages.

## Left

- Sign-in with Keycloak and clearance groups, like the other clients' plugins. The datasource shape is ready for `oauthPassThru`.
- Move the `ouo-go` pin to the release after #248.
- Merge order: #236 and #240 first, then this branch, which contains both; #247 and #248 are independent.
- Web sessions have no `ouo_platform` label: `@ouo11y/browser` 0.4.1 does not set `ouo.platform`, so Health's platform column is empty for web.

## Running now

- ouo env `beta-demo` (http://grafana.beta-demo.ouo.localhost). Its Loki mounts a config with #247's change (an uncommitted edit in this worktree).
- The shop, `otel-shop`, at http://localhost:8080, with its Grafana at http://localhost:8080/grafana/.
- The simulator `ouo-beta-demo`.
- The #236 session's Grafana `ouo-demo-app-grafana-beta-demo` on :3991 is still up (not mine; it can go once #236 is superseded).
