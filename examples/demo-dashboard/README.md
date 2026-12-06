# Demo dashboard

The public demo for the website: Grafana with **Tendlo**, a fictional client's ouo11y app, as a Docker image. Tendlo is a home-help company (helpers visit clients, each visit is signed, the month is closed, clients are invoiced and helpers paid). Every number, person, session, log, trace and replay is synthetic and stored as JSON in `fixtures/`.

```bash
npm run build -w examples/demo-dashboard        # dist/: the app plugin, its datasource, the fixtures
docker build -t ouo11y-demo-grafana:local examples/demo-dashboard
docker run --rm -p 3300:3000 ouo11y-demo-grafana:local      # http://localhost:3300
```

The image is Grafana 13.2.5 with the plugins baked in. Visitors are anonymous Viewers: they can use every page and Explore, nothing can be saved, and there is no login form. The home page is the app's Overview.

## How it is built

- **The app** (`ouo11y-tendlo-app`, `src/`): a Grafana app plugin. Grafana draws the navigation, breadcrumb and page header; `src/Root.tsx` picks the page for the URL. A page is a folder `src/pages/<path>/` with a `routes.tsx` that exports `routes: RouteDef[]` (`src/router.tsx`); adding a page touches no shared file. Until a path has a route, it shows the gear placeholder.
- **The datasource** (`ouo11y-tendlo-datasource`, `src/datasource/`): nested in the app and provisioned as `Tendlo demo`. Every log, trace and metric link of the app opens Grafana's own Explore on it (`exploreHref()`). It answers from `fixtures/telemetry/`, and it understands as much LogQL, TraceQL, PromQL and Sentry search as the app's links use.
- **The data** (`fixtures/`): JSON, written by `npm run fixtures -w examples/demo-dashboard` from the generators in `scripts/generate/`. A page reads its fixture through `src/model/<page>.ts`. Every time is written as a real epoch time next to `generatedAt`, and `src/shift.ts` moves it to the reader's "now", so the demo always shows the last hours. A time inside text is a `{{day:<ms>}}` token (`T` in `src/model/core.ts`). Large fixtures (replays, telemetry) are fetched at run time; the rest is bundled.
- **Pages not on JSON yet** still generate their data in the browser from seeds in `src/synthetic/`. Moving a page group means moving its generator to `scripts/generate/<name>.ts`, adding its writer to `scripts/fixtures.ts`, and reading it in `src/model/<name>.ts`, as Overview, Sessions and the business pages (Flows, Features, Money audit, Business alerts) do.
- **The build** (`vite.config.ts`) makes two AMD modules (`dist/module.js`, `dist/datasource/module.js`) with React and `@grafana/*` left to Grafana, puts the CSS into the module, and copies `fixtures/` into `dist/`.

## Replays

The two replays are real rrweb recordings of two synthetic Tendlo apps (`scripts/app/helper.html`, a phone-sized helper app; `scripts/app/admin.html`, the office's admin web), driven by Playwright. `npm run record -w examples/demo-dashboard` records them again (about a minute) into `fixtures/replays/`. Breadcrumbs and calls are written into the recording as Sentry's browser SDK writes them (rrweb custom events `breadcrumb` and `performanceSpan`), so `@ouo11y/kit`'s `recordedActivity` reads them as it would from a real one. The session page moves each recording in time to start with its session.

The player is `@ouo11y/kit` from `libs/ouo-kit/src` (a Vite alias), the same player a client's plugin uses.
