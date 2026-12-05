# 2026-12-05 · Backend pages (Endpoints, Database, Redis, Infrastructure)

Branch `claude/demo-dashboard-backend-b05510`, cut from `claude/demo-dashboard-static-25da10` (6d974cff). Not merged, no PR.

## What was done

Built the four Backend page groups of the Tendlo demo, replacing their gear, page by page after the layout of the reference app (structure only; every name, number, host, path and domain is new):

| Route | Page |
|---|---|
| `#/endpoints` | KPI tiles, filters (search, app, flow, 5xx, p95 ≥ 1 s, 4xx > 10 %, N+1), sortable table of 44 routes, 7-day sparklines |
| `#/endpoints/route?r=<METHOD path>` | tiles, traffic and latency, requests per day, where the time goes, callers, Requests / Traces / Status codes tabs |
| `#/endpoints/releases` | versions with per-version p95 / 5xx / 4xx, busiest routes against the previous version |
| `#/database` (+ `signatures`, `queries/helpers-by-id`, `tables/helper_pay_mv`, `flows`) | the reference's five tabs |
| `#/redis`, `#/redis/prefixes/bull` | overview (stats, dead keys, prefixes, memory, commands, clients) and the dead-prefix page |
| `#/infrastructure`, `#/infrastructure/servers/:host`, `#/infrastructure/edge` | fleet, five server pages (`app-1`, `app-2`, `ops-1`, `ci-1`, `staging-1`), nginx edge |

Panels the reference marks "not wired" are drawn wired here with synthetic numbers (it is a demo of what the app shows when the data exists).

Files: `src/backend/` (shared `ui.tsx` with sub-tabs, wide tiles, stats, seg/check filters, SVG line/bar charts sized to their container, sparkline; `format.ts`; `links.tsx`; `backend.css`, imported by `ui.tsx` so `styles.css` is untouched), `src/synthetic/{endpoints,database,redis,infrastructure}.ts`, `src/pages/{endpoints,database,redis,infrastructure}/`. No shared file edited.

Consistency: routes are the `/v2/...` paths of `src/synthetic/sessions.ts`; a route page's request rows start with the Sessions page's own requests of that route (folded `/123` → `/{id}`, only sessions of the route's app) and link to those sessions; api.tendlo.example's edge counts equal the Endpoints totals; slowest routes on the edge open the endpoint pages.

## Verified, and how

- `npm run typecheck -w examples/demo-dashboard` and `npm run build -w examples/demo-dashboard`: pass.
- `npx vite --port 5183 --strictPort`, each page opened in Chrome next to the reference page; a script walked all 15 Backend pages, collected 218 distinct in-app links and opened each: every one opens a built page or Explore, except `#/jobs` and `#/flows/F1..F9` (gear, owned by other sessions). Unknown route / host show the gear with a sentence. No console errors.
- Grep of the new files for the reference's names: none.

## Left / next agent

- README's route table does not list the Backend pages (left alone: the other three sessions edit it too; add the rows when merging).
- `#/jobs` and `#/flows/F*` links wait for those pages.
- Charts are plain SVG without hover crosshair; bars have native tooltips.
- Dev server stopped (own PID); no env left running.
