# 2026-12-06: the four page branches merged, every link crawled

**Done.** Merged the Business, Backend, Reliability and apps, and People branches into `claude/demo-dashboard-static-25da10`. The only conflicts were in this folder's tracker and summaries index. Fixes found while merging and crawling:

- `sessions.ts`: anonymous sessions now show the app config, then failed logins (401). Before, they showed helper paths and a successful login. The rewrite happens after the rng draws, so no other session changes.
- `Session.tsx`: the person link opens `people/staff/<id>` and `people/anonymous/<replay>`, not the People list.
- `people.ts`: `helperById` builds a helper for any 4–5 digit id. Money audit, Business alerts and sessions link 286 helper ids that had no session in the newest hour, and those links opened a gear. Idle helpers draw from a second seed, so existing helpers are unchanged.
- `endpoints.ts`: added the 16 routes that Flows, Availability and Admin web link to. They had opened a gear. The new rows come last, so the per-row seeds stay the same.
- README route table now lists every section.

**Verified.** `npm run build` (tsc + vite) and `lychee --offline` are clean. I crawled the built site (`vite preview`) in Chrome with a script that follows every `#/` link from the Overview, with Explore capped at 80 queries. It reached 1,259 links: 1,252 app pages render, 0 crashes, 0 page errors. Only Grafana's own 7 sections show the gear. I spot-checked an idle helper, a new endpoint and Availability by screenshot.

**Left.** PR and reviewer session (AGENTS.md); hosting (N99/N112). The bundle is 825 kB (250 kB gzip): pages could be lazy-loaded if it matters for the website.
