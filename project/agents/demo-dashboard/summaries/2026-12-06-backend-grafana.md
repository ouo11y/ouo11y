# 2026-12-06: Backend pages on JSON fixtures, Grafana components and full routes

Branch `claude/demo-grafana-backend-164535`, on top of the Grafana app plugin commit (e9b59cb0). Pages: Endpoints (list, route, releases), Database (overview, signatures, helpers-by-id, helper_pay_mv, flows), Redis (overview, bull:*), Infrastructure (overview, servers/:host, edge).

## What was done

- **Data to JSON.** The generators moved to `scripts/generate/{endpoints,database,redis,infrastructure}.ts`, and `scripts/fixtures.ts` writes them out. Output:
  - `fixtures/{endpoints,database,redis,infrastructure}.json`
  - `fixtures/endpoints/<route>.json`: one file per route with 100 requests and its charts (80 routes, 2.0 MB). The route page fetches its own file when it opens (`useDetail`).
  
  Pages read `src/model/<name>.ts`, and `src/synthetic/<name>.ts` re-exports the model. Times are epoch ms, moved to the reader's now by `shiftTimes`. Cert expiries are recomputed from `left` days in the model, because they fall outside the shift window. `src/model/endpoint-keys.ts` holds the helpers the generator needs before the JSON exists (`keyOf`, `routeFile`, `foldPath`).
- **Routes.** 20 new tendlo-api routes, so every route the Flows, Features, Jobs and Sessions pages name now has a page. Check: a script finds every `METHOD /path` string in `src/` and the page fixtures and resolves each against `endpoints.json`. Every literal route resolves; the rest are BFF routes in `access.ts` and prose.
- **Telemetry.**
  - Each route's request rows are written as tendlo-api log lines (`buildTelemetry(…, routeRows)`). That replaces the random background traffic.
  - Trace ids from those rows have no stored trace: the datasource builds it from the log line (`fromLog`). A TraceQL `span.http.route="…"` search builds up to 50 traces the same way (`routeTraces`), so traces.json stays at 6.0 MB.
  - New: an nginx JSON access log, with a sample of the API rows plus the status vhost's 503s and the collector's 499s. Edge's Loki link answers from it.
  - Log selectors are now found inside metric queries (`sum(count_over_time({…}[1h]))`).
  - Mimir series are filtered by label matchers, so a `host_name="app-2"` link shows app-2 only.
- **Look.**
  - Grafana components: `TabsBar`/`Tab` with counters, `RadioButtonGroup size="sm"`, `Checkbox`, `Input` with a search `Icon`, `Alert`, `LoadingPlaceholder`.
  - Charts are `PanelRenderer` timeseries/barchart from `@grafana/runtime` (`LineChart`, `BarChart`, `GPanel` in `src/backend/ui.tsx`).
  - Sizes taken from the reference pages at 2560 px:
    - Tiles: 3 px tone top border, 28 px value, 12 px label.
    - Panel: padding 16, radius 6.
    - Endpoints tables: 12 px uppercase header, 41 px rows.
    - Database, Redis and Infrastructure tables: 14 px, 38 px rows.
  - All of it is scoped under `.bk` / `.bk.dash`, because every page group's CSS lands in one global sheet.

## Verified, and how

- `npm run fixtures`, `npm run build` and `npx tsc --noEmit` are clean.
- `docker build -t ouo11y-demo-grafana:backend examples/demo-dashboard`, then run on :3302.
- Every page of mine compared side by side with the reference app in Chrome, detail pages included. Clicked through in Explore:
  - a trace id from a new route's row (built from its log line)
  - a route TraceQL search (50 traces)
  - `system_memory_utilization{host_name="app-2"}` (one series)
  - the nginx status query (869 nginx lines)
- A script ran every literal `exploreHref('mimir', …)` against metrics.json: none came back empty.
- No changed file names the reference company. Container stopped (`docker rm -f ouo11y-demo-backend`).

## What still differs from the reference

- The reference shows "not wired" placeholders for Backend releases, Redis dead keys and key prefixes. Ours show data in the same panel style.
- The reference's signature cells are lighter boxes, and its Tables-by-flow keys column is a larger sans font; ours are monospace.
- Our tables of the money-chain flows are named after Tendlo (helper_pay_mv, not the reference's table).
- The Endpoints list dropped its SQL/req and SQL % columns and the N+1 filter to match. Unused sort keys for them remain in `Endpoints.tsx`.

## Shared files changed

- `src/datasource/module.ts`: `fromLog`, `routeTraces`, the selector found anywhere in the expression, Mimir label matchers.
- `src/datasource/apitrace.ts` (new): `apiTrace`, moved from telemetry.ts so the datasource can build traces.
- `scripts/fixtures.ts` and `scripts/generate/telemetry.ts`: the new writers, route rows as log lines, the nginx log.
- `src/backend/ui.tsx` and `src/backend/backend.css`: only the backend pages import them. `.subtabs` was renamed `.bk-subtabs`, because kit-apps.css styles `.subtabs a`.
- Not changed: `src/ui.tsx`, `src/styles.css`, `src/Root.tsx`, `src/router.tsx`.

## For the next session

- Grafana loads `module.js?_cache=<version>`, and the browser caches fixtures without any version, so a returning visitor keeps old code and data until the plugin version changes. Bump `version` in package.json on every deploy, or add a hash to `fixture()` URLs.
- Regenerating changes every telemetry fixture (shared rng), so merge this branch's fixtures by regenerating, not by hand.
- No env or container left running.
