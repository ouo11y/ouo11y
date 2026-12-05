# 2026-12-05 · Availability, Jobs, Helper app, Admin web

Branch `claude/demo-dashboard-apps-f1b0f9`, cut from `claude/demo-dashboard-static-25da10` (6d974cff). Not merged, no PR.

## Done

Four page groups of the demo, each its own folder under `examples/demo-dashboard/src/pages/`, laid out like the reference app's pages, with fresh Tendlo data:

- `availability/`: SLO list (Platform tiles, this week's decision, SLO table with filters, budget bars, top consumer), `availability/slo/:id` for the 13 SLOs of the overview (budget burn-down, bad units per day, hourly burn rate on a log scale, endpoints eating the budget; the platform SLO `admin-api` adds the backtest and its incidents), `availability/incidents` (quarter tiles, minutes per quarter vs budget, daily timeline, incident table with filters, backups), `availability/policy` (decision cards, backtest, rule, triggers, owners, planned work).
- `jobs/`: the Jobs table (design's ten, failing, no result, no run, all) and Queues table; `jobs/run?queue=…&job=…` (job tiles, run tiles with processed / expected for batches, timeline, trace and logs, errors, runs table). Confirm-All's run links to the recorded admin replay.
- `helper-app/`: health tiles, crash-free and adoption charts, releases, top issues (platform filter, fatal only, noise folded), screens, recent sessions; `helper-app/releases/:release` (6 releases incl. `ios-2.14.3+412`, `android-2.14.3+188`); `helper-app/errors/:group` (9 groups incl. `sig-layout`, `calendar-ds`). `AppError` and the error / session tables are shared with Admin web.
- `admin-web/`: tiles, routes table, issues, staff sessions; `admin-web/route?path=…`, `admin-web/releases`, `admin-web/releases/:build`, `admin-web/errors/:group` (`failed-fetch`, `chunk-load`).

Data: `src/synthetic/availability.ts` (derived from the overview's 13 SLOs, so budgets agree), `jobs.ts`, `apps.ts` (both apps). Shared UI for these pages: `src/pages/kit-apps.tsx` + `kit-apps.css` (stat tiles, sub tabs, radio group, SVG time / category / spark charts measured to their real width). No dependency added. Shared files touched: only `src/synthetic/overview.ts`, Android crash-free 99.96 → 99.91 and users 99.94 → 99.89, so it agrees with the Helper app's tiles (1 crash in 1,094 sessions).

Session links: the helper replay session is listed on the Helper app's recent sessions and in the `sign-timeout` error group; the admin replay session in Admin web's staff sessions, the `/admin/month-close` route, the `failed-fetch` group and the Confirm-All job run.

## Verified, and how

- `npm run typecheck -w examples/demo-dashboard` and `npm run build -w examples/demo-dashboard` pass (the build prints Vite's > 500 kB chunk warning for the main bundle, 503 kB).
- `npx vite --port 5184 --strictPort` (own PID, stopped by PID); every page opened in Chrome and compared with the reference pages.
- A crawler in the page followed every `#/` link on the new pages (305 links): each opens a built page, Explore, a session, or the gear of an unbuilt page (`endpoints/route`, `people`). Links from the Overview and Sessions into these pages (13 SLOs, both releases, both errors) all open built pages.

## Left / next agent

- `endpoints/route?r=…`, `endpoints`, `people` links land on the gear until those pages are built (other sessions); the link formats match the ones Sessions already uses.
- Times on these pages are Berlin; incident times say "(Berlin)" where the reference says UTC.
