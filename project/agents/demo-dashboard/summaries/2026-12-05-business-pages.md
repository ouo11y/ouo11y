# 2026-12-05: the Business pages of the demo

Branch `claude/demo-dashboard-business-80368a`, cut from `claude/demo-dashboard-static-25da10` (6d974cff).

## What was done

The four Business pages of the Tendlo demo replace their gear, laid out page by page like the reference client app, with every name, number, id, route and person written fresh for Tendlo.

- **Flows** (`src/pages/business/Flows.tsx`, `Flow.tsx`): the list (five stat tiles, one row per flow with path, the business number now, features and alerts, calls, per day, six months) and `flows/F1`…`F9` (status strip with previous and next, KPI tiles that link their alert, six-month trend, funnel with each step's route, features, alerts, backend routes that open to example traces). Ids match in any case, so the Overview's `flows/F1` and `flows/f1` both work.
- **Features** (`Features.tsx`, `Feature.tsx`): by flow and by persona (stat tiles, search, health filter, grouped rows that expand to their routes), and a page for each of the 32 features (health and why, API tiles, KPI tiles, funnel or trend, alerts, routes, who is affected, the other features of the flow). Health comes from the data: an alert firing or success under 90 % is broken, 90–97 % or 4xx over 5 % is watch.
- **Business alerts** (`Alerts.tsx`, `Alert.tsx`): the 21 rules (stat tiles, search, state, owner and sort filters, 26-week sparkline) and `business-alerts/1`…`21` (now, threshold, owner, since; why it fires; 26-week chart with the threshold line; the affected rows, paged, c2; the rule with its SQL; its routes).
- **Money audit** (`src/pages/invoice-audit/`): Changes (stat tiles, changes per hour by cause, recalculated most often, the feed with cause, record type, helper id, month and late filters), Export & payroll, Jobs & recalculations, Visits, Admins, and `invoice-audit/helper/<id>/<MM_YYYY>`, the invoice story (live vs exported, the two invoices, monthly visits, timeline). The reference's payroll provider is called "payroll" here; office staff are four fictional names.
- **Data**: `src/synthetic/alerts.ts` (the one list of 21 rules), `features.ts` (features and 44 `/v2/...` routes), `flows.ts`, `audit.ts`, all from `rng(seed)` and `NOW`. `overview.ts` now maps its `bizAlerts` from `alerts.ts`, so the Overview's alerts are the Business alerts by construction; the Overview's money-chain numbers (18,342 signed, 96.4 %, 6,904 invoices, €671 k, 187 pending, 7,215 rows, and each alert count) are the flows' numbers.
- Page-local CSS in `src/pages/business/business.css` (imported by the pages), so `styles.css` is untouched.

Clearance: rows need c2 (alert rows, the feed, export tables), admin names c3, amounts c4 (shown as `•••` below).

## Verified, and how

- `npm run typecheck -w examples/demo-dashboard` and `npm run build -w examples/demo-dashboard` pass (the build prints Vite's 500 kB chunk-size warning).
- `npx vite --port 5182 --strictPort`, every page opened in Chrome next to the reference page: Flows, F1, Features, by persona, a feature page, Business alerts, alert 6, the five Money audit tabs, an invoice story, the Overview.
- A script in the page opened every page above plus F1–F9 and alerts 1–21, expanded route rows, collected every `#/` link (705) and opened each: all land on a built page or Explore, except links into pages other sessions build, which show the gear: `endpoints/route?r=…`, `people/helper/<id>`, `jobs`, `database/flows`.
- Clearance c1 hides alert rows and the feed; c5 shows them.

## What is left

- The gear targets above turn into pages when the Backend, People and Apps groups land; the link shapes are in the shared note for those sessions.
- Feed rows link "▶ watch it happen" only when the session has a recording (helper 23376 and the admin session); other rows link the session page.
