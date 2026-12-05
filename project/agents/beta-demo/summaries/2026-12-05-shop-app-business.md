# 2026-12-05 The Astronomy Shop app answers the shop's questions

## Why

The founder compared the app (PR #251) with another client's plugin and found it a developer view: a description of its own internals, three tiles, a raw table and five pages. A client's app answers the business first: is the money chain healthy, are we within the error budget, then reliability, then the platforms. The founder asked for the rebuild.

## What was done

- **Rebased #251 on `main`** after #240 merged (one commit; conflicts in `ci.yml`, the demo README, `shop.sh`, `compose.ouo.yaml`, indexes, kb). The review of #251 (changes needed) is answered in the same push: a client's name removed from a public file and from history, the datasource logo copied to `datasource/img` with a test, stale kb paths fixed, `scripts/build-backend.mjs` dropped (the Dockerfile builds the backend), tests out of the Dockerfile (CI runs them), `MUNINN_READ_TOKEN` defaulted in compose only, ADR-0025 amendment 2 says pseudo-version.
- **Backend `GET /shop`** (`pkg/plugin/shop.go`): the shop's business numbers in one answer, read in parallel from Loki metric queries, Mimir span metrics (3 queries in flight at most) and flagd; each part that fails is named in `errors`, the rest still answers. `GET /paths`: each session's pages or screens in order. "Save & test" also asks Mimir.
- **Meaning in `src/shop.ts`** (tested): the order chain (shoppers → cart → checkout → payment → confirmation → shipping), six flows, seven SLOs over 7 days with budget left and a verdict (no verdict under 50 events), ten business alerts (outcomes that should exist but do not), the three platforms.
- **Pages**: a new Overview in the client shape (banner, order chain, error budget, business alerts, platforms, needs attention), a new Flows page, Sessions with tiles, filters (app; with an error, ordered, left without ordering, with a replay) and each session's path, a session page titled by app and session, every page opening with its question, a shop logo.

## Verified

- `npm run typecheck`, `npm test` (40 tests), `go vet ./pkg/...`, `go test ./pkg/...` (fake Loki, Mimir, flagd; `/shop`, `/paths`, part failures, Mimir concurrency, "Save & test"), `npm run build`, `docker build`.
- Env `beta-demo`, the shop's Grafana at http://localhost:8080/grafana/: `node scripts/check-pages.mjs` passes every check (1296 orders of 1552 checkouts, USD 3,270,214 and CAD 702,135, 254 declined, 844 sessions with pages). In Chrome: the Overview shows the chain broken at checkout (83.6 %) and payment (254 declined), confirmation and shipping healthy, payment and checkout SLOs over budget, 5 of 10 alerts firing, the 42 shoppers who saw "Your payment could not be processed"; Sessions filtered "With an error" lists them with their path; a session page plays the replay.
- `lychee --offline` clean.

## Left

- The load test is not running: "live now" is 0 until someone browses the shop or `scripts/loadtest.py` runs. Flags were all off when checked; turn `paymentFailure` on (`scripts/shop.sh flag paymentFailure 50%`) to show the banner and new red.
- Sign-in with Keycloak and clearance; the `ouo-go` pin moves to the release after #248.
- Docker Hub timed out on `golang:1.26.5-alpine` several times; `shop.sh up` then stops before `compose up`. Retrying worked.

## Running

Env `beta-demo` and the shop (`otel-shop`) are up, with `shop-grafana` at http://localhost:8080/grafana/ (admin / testing567).

## Second review of #251 (answered the same day)

- Shoppers on the Overview now come from the health totals (the same 1,096 web sessions as the Platforms card and the Health page); the separate `session.start` count is gone.
- Live sessions are queried at now; the email and tracking alerts compare with the orders settled a minute before the range's end (`orders_settled`); revenue adds the nanos; both unwraps drop parse errors (`| __error__=""`); payments declined come from the payment service's span errors; error logs leave out the load generator and the collector; flags() uses the App's own HTTP client; shop and paths share one range helper (`window`). The product-page SLO is named "within 1.024 s", the bucket it reads.
- Verified: `go vet`, `go test ./...`, typecheck and 42 vitest tests pass; rebuilt as 0.2.4 and `node scripts/check-pages.mjs` passes on env `beta-demo` (1296 orders, USD 3,271,108 and CAD 702,194 with cents, 255 declined); in Chrome the Overview shows 1,098 shoppers (web 1,096 · app 2), matching the Platforms card.
- Left running, not mine: the container `ouo-demo-app-grafana-beta-demo` (port 3991) from the earlier plugin session of #236, which #251 supersedes. Remove it with `docker rm -f ouo-demo-app-grafana-beta-demo` once #236 is closed.
