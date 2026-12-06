# 2026-12-06: Availability, Jobs, Helper app and Admin web in Grafana, from JSON fixtures

Branch `claude/demo-grafana-apps-d421dd` (from e9b59cb0). No PR (the brief asked for none).

## Done

- **Data in JSON.** `src/synthetic/{availability,jobs,apps}.ts` moved to `scripts/generate/` and now write `fixtures/{availability,jobs,apps}.json` from `scripts/fixtures.ts`. Pages read `src/model/{availability,jobs,apps}.ts`. These hold the types, load the JSON through `shiftTimes`, and derive the rest: SLO status, quarter minutes, outage lists, lookups. `src/synthetic/<name>.ts` only re-exports the model. Times are epoch ms; text uses `T.*` tokens.
- **The reference app's look.** I compared each page with the reference app in Chrome and measured the computed sizes:
  - Text is 14 px. Panels are #181b1f with radius 6 and padding 16. Panel titles are 16 px/400.
  - KPI boxes: label 12 px, value 22 px/500. Helper tiles: 3 px coloured top border, label 12 px uppercase, value 28 px.
  - App tables: 12 px uppercase heads, padding 8px 12px, row borders. Jobs tables are striped.
  - The rules sit in `src/pages/kit-apps.css` under `.tendlo .ka`. `src/styles.css` is unchanged.
  - Charts are real Grafana panels: timeseries and barchart through `PanelRenderer`, with dashed thresholds, Grafana colours and a log scale where the reference has one.
  - Tabs are `TabsBar`/`Tab`; filters are `RadioButtonGroup`. A Jobs run shows its panels in the reference's order.
- **Every link answers.**
  - Each job run has a trace (worker span and queries) and its log lines in telemetry. The run and queue log links carry a time range that holds them.
  - Each SLO route has a failed and a slow trace for the SLO page's searches.
  - Each helper error group writes its Sentry events in its own release counts. A release with no Sentry event in 24 h shows no Sentry link.
  - Routes that did not exist on the Endpoints page now point at existing ones: `POST /v2/auth/helper/refresh`, `POST /v2/admin/matching/offers`, `PATCH /v2/visits/{id}/report`, `GET /v2/admin/payroll/export`, `POST /v2/admin/invoices/calculate-all`. The invoice batch job lost its endpoint.
- **Bug fixes.**
  - The jobs seed hashed the queue name with float math, so many queues got seed 0 and shared run ids and trace ids. It now uses `Math.imul`: 348 runs, 0 duplicate traces.
  - Fixtures were served from the browser cache after a redeploy, so Explore showed old telemetry. `fixture()` now fetches with `cache: 'no-cache'`, which revalidates with an ETag.

## Shared files changed

- `src/router.tsx`: `exploreHref(ds, query, extra, range?)`. The default range is now-24h for Mimir and Sentry, now-1h otherwise.
- `src/datasource/module.ts`: `sentryQuery()` for Sentry search syntax. It handles `key:value` and `key:"v"`, matches a project by prefix, ignores `is:`/`has:`, and treats words and phrases as text. **The People branch added its own `sentryQuery` and the same 24h range: keep one at merge.**
- `src/constants.ts`: `fixture()` fetches with `cache: 'no-cache'`.
- `scripts/fixtures.ts` writes the three new fixtures before telemetry and passes `jobs` to `buildTelemetry`.
- `scripts/generate/telemetry.ts` adds job-run traces and logs, SLO route traces, Sentry events by release count, and metrics for every queue. The backend and People branches change it too: merge by hand, then run `npm run fixtures`.
- `src/pages/kit-apps.{tsx,css}` are used only by my pages. `src/ui.tsx` and `src/styles.css` are unchanged.

## Verified

- `npm run fixtures`, `npx tsc --noEmit` and `npm run build` pass.
- `docker build -t ouo11y-demo-grafana:apps examples/demo-dashboard` and `docker run … -p 3303:3000` succeed.
- A script in Chrome crawled every page reachable from my four sections: 222 pages, including every job run. None shows the gear. All 88 links into other sections open a real page.
- In the same page load, every Explore link on those pages (381 with a query) went through the Tendlo datasource with the link's own range. 381 of 381 return rows. Earlier passes found 260 empty, which led to the fixes above (cache, seed, routes, releases, run-log range).
- The run-log links now span an hour on each side of the run. A page's times move to "now" when it loads, so a 5-minute window went stale while a page stayed open.
- `vite.config.ts` now stamps the datasource plugin version as well (`0.1.0+<build>`); before, browsers kept the old datasource module after a deploy.
- The container `ouo11y-demo-apps` is stopped.
- I compared the pages screen by screen with the reference app in a second tab.

## Still differs from the reference

- The breadcrumb (the reference has "More apps › <name>") and the demo note above the tabs belong to the shared Root.
- SLO row order: ours sorts by budget left, the reference lists the platform SLO first.
- The quarter record has 2 quarters; the reference has 6.
- The reference's Screens and Recent sessions panels are "not wired"; ours show data. Its internal wiring notes were not copied.
- Our runs table has a trace column.
- The SLO detail route is `availability/slo/:id`, not `?id=`.

## Next session should know

- `module.js` is 1.54 MB (it was 1.18 MB) because page fixtures are bundled; `jobs.json` alone is 252 kB, mostly run details. Lazy-load or fetch it if size matters.
- Regenerate fixtures after any merge (`npm run fixtures`); never merge JSON by hand.
