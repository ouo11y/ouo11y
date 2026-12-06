# 2026-12-06: the business pages on JSON, with a Grafana-native layout

Branch `claude/demo-grafana-business-62bb89`, no PR (the parent session collects the page branches).

**Done.**

- **Data to JSON.** Flows, Features, Money audit and Business alerts read `fixtures/{flows,features,audit,alerts}.json` through `src/model/<name>.ts`.
  - The generators moved to `scripts/generate/<name>.ts`, and `scripts/fixtures.ts` writes them after the sessions.
  - `src/synthetic/<name>.ts` is now a one-line re-export.
  - Times are epoch ms, so `shiftTimes` moves them. Money audit months are stored as the 15th at noon and turned into `MM_YYYY` at run time. Times inside text are `T.*` tokens.
- **Alert numbers.** The 21 business alerts are renumbered in flow order (F1 first). `nOf()` maps the old numbers, and Flows, Features and the regenerated `overview.json` use the new ones.
- **Layout.** Every page, tab and detail page was compared side by side in Chrome with the reference app the brief named (layout, panels, tables, wording and sizes, measured with getComputedStyle). Only the layout was taken: the names and numbers are Tendlo's.
  - `business.css` is rewritten and scoped to `.tendlo .biz`.
  - `parts.tsx` holds the shared pieces: the Page frame, PageTabs (Grafana TabsBar), plain, top and KPI tiles, Badge and Dot, the routes table and the alert and feature rows.
  - Grafana components are used where the reference uses them: Input with a search icon, RadioButtonGroup, Select, InlineSwitch, TabsBar and Pagination.
- **Links.**
  - Every trace link opens Explore on a trace that exists in `fixtures/telemetry`.
    - Features routes have three example traces each, plus "all traces of the route" (TraceQL on route and method).
    - The audit actions, story timelines and the failed job also link traces.
  - Money audit job queues link to real `jobs/run?queue=` entries: `refresh-helper-pay-view`, `transactional-mail`, `confirm-all-months`, `set-client-budget-hours`. `ranking-points` has no Jobs entry and links to the Jobs list.
  - Flow links are lowercase (`flows/f1`), as in the reference.

**Verified.**

- `npm run fixtures` and `npm run build` (tsc + vite) pass.
- A check confirmed that all 215 trace ids linked from the business fixtures are in `traces.json`.
- In Chrome, a script crawled the 14 page and tab entry points and every link on them that stays inside the app, then compared the story page with the reference by screenshot.
- The Docker image `ouo11y-demo-grafana:business` was built and run on :3301, then stopped.

**Differs from the reference.**

- Its numbers, names and some extra panels backed by its real database (for example extra invoice fields on the story page) are not copied.
- The charts are our own SVG (spark bars, hour stacks, week bars) sized to the reference, not Grafana PanelRenderer panels.

**Shared files.** `src/ui.tsx`, `src/styles.css`, `src/Root.tsx` and `src/router.tsx` are untouched. The shared changes are:

- the regenerated `overview.json` (alert numbers), `sessions.json` and telemetry;
- one README line.
