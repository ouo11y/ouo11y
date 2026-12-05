# 2026-12-05: shell, Overview, Sessions, replay, Explore

**Done.** `examples/demo-dashboard`, a Vite + React static site (new npm workspace; no new dependency: react, react-dom, vite, typescript, playwright and rrweb were already in the lockfile, `@types/react` 19 matches the kit). Grafana-looking shell with the app's 17 pages in the sidebar; pages register themselves from `src/pages/<path>/routes.tsx`, so parallel sessions can add pages without touching a shared file. Built: Overview, Sessions (filters work on the static rows), the session page with `@ouo11y/kit`'s `RrwebPlayer` and Activity / Network / Errors / Traces / Logs, Explore (every telemetry link opens it with a query; logs, trace waterfall or graph generated from the query). Every other page and any unbuilt detail link shows a spinning gear. Two real rrweb recordings of synthetic Tendlo apps (`scripts/record.mjs`): a helper signing a visit (400, then 201) and office staff hitting a Confirm-All failure.

**Verified.** `tsc --noEmit` clean, `vite build` (index 404 kB, 130 kB gzip; each replay its own 26–34 kB chunk). In the browser at 1560×880: Overview, Sessions, both replays play, clicking an activity row seeks, the Errors and Traces tabs, a trace opening in Explore, the gear on `#/flows/F2` and `#/people/helper/23376`. Chrome (the founder's) was used to read the reference layout.

**Left.** The 15 gear pages (tracker). Where the site is hosted (N112 / N99). No CI job builds the demo yet.

**Next agent.** Read the README's "Adding a page". Keep every name synthetic and every helper id pseudonymous; no client name anywhere.
