# 2026-12-06 — People, Access, Settings and Sessions on JSON fixtures, in Grafana's look

Branch `claude/demo-grafana-people-18638e` (base e9b59cb0). No PR (asked for a branch only).

## What was done

- **Data to JSON.** People, Access and Settings now read `fixtures/{people,access,settings}.json`
  like the Overview and Sessions. Generators moved to `scripts/generate/{people,access,settings}.ts`
  (git mv), pages read `src/model/{people,access,settings}.ts`, and `src/synthetic/<name>.ts` is a
  one-line re-export. Times are epoch ms, moved by `shiftTimes`; times in text are `T.*` tokens.
- **Ids picked up front.** `scripts/generate/links.ts` scans every other fixture and every
  `src/synthetic` module for `people/(helper|client|staff|anonymous)/<id>`, `helper 12345`,
  `client:123` and fields named `helper|helperId|client|clientId`; `peopleFixture` writes a record
  for each (169 helpers, 160 clients, 4 staff, 2 anonymous phones). `scripts/fixtures.ts` writes
  People after the other pages and before telemetry.
- **The look.** `src/pages/access/look.tsx` holds the shared style of these pages, built from
  Grafana's theme with `useStyles2` (`<Look>`, `<Sect>`, `<Note>`, `<Ext>`, `usePages` with
  Grafana's `Pagination`, `Bars` with Grafana's own barchart panel). Tiles, tables, plain striped
  tables, code chips, pills and "not wired" lines follow the live reference pages' measurements.
  Controls are `@grafana/ui`: `Badge`, `RadioButtonGroup`, `Input`, `Switch`, `Checkbox`, `Select`,
  `Button`/`LinkButton`, `TabsBar`/`Tab` with counters, `Dropdown`/`Menu`.
- **Pages.** People list, helper, client, staff, anonymous; Access & clearance and Request
  escalation; Settings (Data sources as a plain table with "answers" badges, secrets line, escape
  hatches, privacy list) and Clearance groups; Sessions (8 tiles with the live dot, filter box,
  table, pager) and the replay page (player at 1.62 parts, timeline 1 part; Activity, Network with
  Method/Status/Path/Duration/At grid, Errors, Traces table, Logs with level pills).
- **Links answer.** Sentry links used project names the fixtures do not have and the demo
  datasource ignored Sentry search syntax. Now: links say `tendlo-helper` / `tendlo-admin`;
  `src/datasource/module.ts` has `sentryQuery` (`k:v`, `k:"v"`, `has:replay`, quoted text, `is:`
  ignored); `scripts/generate/telemetry.ts` takes `PersonEvent[]` and writes each person's errors
  and session replays as Sentry events under their user id.

## Shared files changed (keep small, check at merge)

- `src/ui.tsx`: `ClearanceButton` is a Grafana `Dropdown` + `Menu` around a green `Badge`
  ("🔒 Clearance c5 Personal data"); Grafana's Badge imported as `GBadge` (ui.tsx keeps its own `Badge`).
- `src/styles.css`: removed the `.clear` and `.menu*` rules (7 lines). The old `.sess-*`,
  `.player-*`, `.tabs`, `.li` rules are now unused by my pages but left in place.
- `src/router.tsx`: `exploreHref('sentry', …)` opens the last 24 hours (was 1 hour), as the
  Sentry events span a day.
- `scripts/fixtures.ts`, `scripts/generate/telemetry.ts`, `src/datasource/module.ts`: as above.
  The backend branch changes the same three files: merge by hand, then regenerate the fixtures
  (`npm run fixtures -w examples/demo-dashboard`); never merge fixture JSON by hand.

## Verified, and how

- `npx tsc --noEmit` and `npm run build -w examples/demo-dashboard` pass.
- `docker build -t ouo11y-demo-grafana:people examples/demo-dashboard`, run on port 3304, compared
  in Chrome with the reference app page by page.
- Both replays (helper-sign, admin-confirm-all) play; rows highlight and seek.
- A crawl of every link on my ten pages (165 internal) found no not-found page; Explore links
  for Loki, Tempo and Sentry were opened and return rows.
- Container stopped by name afterwards.

## Still different from the reference

- The reference app has no Request escalation page, no client page and no anonymous page; those
  keep Tendlo content in the same look.
- Access, Settings and Clearance groups keep extra sections (audit log, feeds, holders, every
  route) the reference app does not have yet.
- Business-alert affected rows make helper ids at runtime (`src/pages/business/Alert.tsx`); the
  link scanner cannot see them. That page should write its ids into its fixture, then People
  is regenerated.

## Next agent

Regenerate fixtures after every merge into this demo. Bump the plugin version per deploy:
browsers cache `module.js` (a hard reload was needed during the check).
