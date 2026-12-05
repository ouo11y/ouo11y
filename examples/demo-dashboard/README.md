# Demo dashboard

The public demo for the website: a client's own ouo11y Grafana app, built as a static site with synthetic data. The client is **Tendlo**, a fictional home-help company (helpers visit clients, each visit is signed, the month is closed, clients are invoiced and helpers paid). Every number, person, session, trace and replay is generated. It shows what a client's own plugin on `libs/ouo-go` and `@ouo11y/kit` looks like, without a stack behind it.

```bash
npm run dev -w examples/demo-dashboard        # http://127.0.0.1:5181
npm run build -w examples/demo-dashboard      # dist/: static files, any path, any host
npm run typecheck -w examples/demo-dashboard
```

`dist/` uses relative asset paths and hash routes (`#/sessions/replay/<id>`), so it can be served from any folder of the website without rewrite rules.

## What is in it

| Route | State |
|---|---|
| `#/overview` | Built: money chain, error budget, business alerts, platforms, needs attention |
| `#/sessions` | Built: tiles, filters (app, person, helper id, recording, 4xx/5xx, search), 113 sessions |
| `#/sessions/replay/<id>` | Built: the replay in `@ouo11y/kit`'s player with Activity, Network, Errors, Traces, Logs |
| `#/flows`, `#/flows/F1`…`F9` | Built: the nine flows, each with KPI tiles, six-month trend, funnel, features, alerts and backend routes |
| `#/features`, `#/features/by-persona`, `#/features/<id>` | Built: 32 features with health, adoption, outcome, silent failures and routes; a page per feature |
| `#/invoice-audit` (`/export`, `/jobs`, `/visits`, `/admins`), `#/invoice-audit/helper/<id>/<MM_YYYY>` | Built: the change feed of the last 24 hours, the pay-month export, jobs, visits, admin writes, and one helper-month's invoice story |
| `#/business-alerts`, `#/business-alerts/1`…`21` | Built: the 21 rules (`src/synthetic/alerts.ts`, which the Overview reads too), each with its history and affected rows |
| `#/explore?ds=…&q=…` | Built: every log, trace and metric link of the app opens here; the answer is generated from the query |
| every other page | The gear placeholder until its folder exists |

The clearance switch in the header (c1 to c5) hides rows below c2 and helper ids below c3, as the real app does.

## Adding a page

A page is a folder `src/pages/<path>/` with a `routes.tsx` that exports `routes: RouteDef[]` (see `src/router.tsx`). `App.tsx` picks every folder up on its own (`import.meta.glob`), so adding a page touches no shared file. The page's exact path turns it from the gear into the page; any link under it that no pattern matches keeps the gear. Synthetic data goes in `src/synthetic/<page>.ts`, built from `rng(seed)` in `src/synthetic/core.ts` so it is the same on every load, with times relative to `NOW` so it always looks fresh. Shared pieces (`PageHeader`, `Section`, `Panel`, `Badge`, `Dot`, `usePager`, `Building`) are in `src/ui.tsx`. Telemetry links go through `exploreHref()`.

## Replays

The two replays are real rrweb recordings of two synthetic Tendlo apps (`scripts/app/helper.html`, a phone-sized helper app; `scripts/app/admin.html`, the office's admin web), driven by Playwright. `npm run record -w examples/demo-dashboard` records them again (about a minute) into `src/replays/`. Breadcrumbs and calls are written into the recording as Sentry's browser SDK writes them (rrweb custom events `breadcrumb` and `performanceSpan`), so the kit's `recordedActivity` reads them as it would from a real one. The page moves each recording in time to start with its session.

The player is `@ouo11y/kit` from `libs/ouo-kit/src` (a Vite alias), the same player a client's plugin uses.
