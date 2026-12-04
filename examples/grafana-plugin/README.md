# ouo11y demo app (Grafana plugin)

A Grafana app plugin, `ouo11y-demo-app`, that shows what ouo11y records: sessions, one session's timeline with its replay, traces and vitals, funnels, session health and vitals across sessions. It is the beta demo's UI (the OpenTelemetry Demo shop with `@ouo11y/browser` and `@ouo11y/react-native`) and the example of a client plugin built on the two generic libraries, at the founder's request:

- the Go backend reads with [`ouo-go`](../../libs/ouo-go/README.md) (from the Go module proxy, `v0.3.0`, as a client would);
- the React frontend plays replays with [`@ouo11y/kit`](../../libs/ouo-kit/README.md)'s `ReplayPlayer`.

[ADR-0025](../../docs/adr/0025-generic-libs-clients-own-plugin-and-access.md) says client plugins, the demo "client zero" included, live outside this repository. This one is that client zero's seed, kept under `examples/` until it has a repository of its own. It is not the MVP plugin (`plugins/ouo11y-rum-app`), shares no code with it, and does not use rum-api.

## Pages

| Page | What it shows | Reads |
|---|---|---|
| Sessions | Sessions with records in the time range, newest first: service, project, user (Editors and Admins), duration, events, errors, replay. Filters: project, service | `Loki.ListSessions` |
| Session | Summary; the replay beside the event timeline: a click on an event seeks the replay to it, and the event the replay is at is marked while it plays; errors, pages and taps are marked on the scrubber; the selected event's attributes; the session's traces, each linked to Explore on Tempo; web vitals (from its events) and mobile vitals | `Loki.SessionEvents`, `Loki.SessionVitals`, `Tempo.SessionTraces`, `Muninn.ListReplays`, `Muninn.Manifest`, `Muninn.Chunk` and `ServeChunk` (gzip'd to the browser); kit's `chunkCache` keeps chunks for the page's life |
| Funnels | A steps editor (pages, with `/prefix/*`, and custom events; values seen in the range are suggested), each step's sessions, conversion from step 1 and from the step before, median time, drop-off; the sessions that dropped before a step, linked to their page. Filters: project, service, within | `Loki.Funnel`, `Loki.FunnelSteps`, `Loki.FunnelDropped` |
| Health | Healthy, errored and crashed % of the sessions that started in the range, and the same over 24 slices of the range, in total, by service or by release. Filters: project, service, release | `Loki.Health`, once for the range and once per slice |
| Vitals | Web vitals (LCP, INP, CLS, FCP, TTFB: p50 to max, the SDK's good / needs improvement / poor) in total and by service; mobile vitals: app start by type, time to initial display (in total and by screen), slow and frozen frames, stalls | `Loki.QueryRange` of the vital records, summarised in the backend (ouo-go has no cross-session vitals reader) |

Every page keeps its state in the URL (time range, filters, funnel steps), so a view can be linked.

## Access

Plain Grafana roles ([ADR-0025](../../docs/adr/0025-generic-libs-clients-own-plugin-and-access.md) leaves the model to the client). Every page needs the Viewer role. Who the user behind a session is (`enduser.id`, `user.*`, `client.address`) is shown to Editors and Admins only: for Viewers the backend clears it with `ouo-go/redact` (`redact.Identity`) in session lists, events, replay manifests and dropped funnel sessions. Answers are `Cache-Control: no-store`, so a role change takes effect at once. Store errors are logged in Grafana's log; the browser gets a short message (`BackendError.Public()`).

Replay content is not redacted here: masking happens in the SDKs when they record.

## Settings

Provisioned (`provisioning/ouo11y-demo-app.yaml`); empty values default to the compose stack's service names.

| jsonData | Default | Used by |
|---|---|---|
| `lokiUrl` | `http://loki:3100` | backend |
| `tempoUrl` | `http://tempo:3200` | backend |
| `muninnUrl` | `http://muninn:3400` | backend |
| `muninnTenant` | `anonymous` | backend |
| `tempoDatasourceUid` | `tempo` | the Explore links |

`secureJsonData.muninnReadToken` is Muninn's read token; `secureJsonData.tempoToken`, a bearer for a Tempo behind an authenticating proxy, is optional. `jsonData` is readable by every signed-in user; only the secure fields are not.

If Grafana runs with `content_security_policy` on, add `blob:` to `media-src` for `ouo-video/1` replays (kit README).

## Build, test, run

Node 24 and Go (or Docker: the backend build falls back to the `golang` image).

```bash
cd examples/grafana-plugin
npm ci
npm run typecheck && npm test && go vet ./... && go test ./...
npm run build        # dist/: module.js, plugin.json, gpx_ouo11y-demo-app_linux_{amd64,arm64}
```

With an env up (`deploy/envs/ouo-env up <env> --muninn`), start a Grafana with the plugin on that env's network:

```bash
scripts/run-grafana.sh <env>          # http://localhost:3990/a/ouo11y-demo-app/sessions, admin / testing567
scripts/run-grafana.sh <env> --stop
```

It runs the stack's Grafana image with the env's datasources, this `dist/` mounted read-only, the app provisioned and unsigned loading allowed for `ouo11y-demo-app` only. The env's own Grafana is not touched. `scripts/check-pages.mjs` signs in to that Grafana and checks that each page's backend call answers with data (see the file).

### `@ouo11y/kit` from this repository, until 0.3.0 is on npm

The session page seeks the replay from the timeline (`SeekHandle`), marks the scrubber and follows the playback in epoch ms: that is kit 0.3.0 (`#227`), not released yet (0.2.0 is on npm). Until it is, the plugin compiles kit from `libs/ouo-kit/src`: an alias in `webpack.config.mjs` and `paths` in `tsconfig.json`, and `@rrweb/replay` (kit's dependency) in this package. The page tests compile it the same way (`vitest.config.mjs`). Once 0.3.0 is published: add `"@ouo11y/kit": "^0.3.0"`, drop `@rrweb/replay`, the alias in both configs and the paths.

## Layout

| Path | What |
|---|---|
| `pkg/main.go`, `pkg/app/` | The backend: resource routes (`app.go`), handlers (`handlers.go`), the vitals summary (`vitals.go`), tests over fake Loki, Tempo and Muninn through `CallResource` (`app_test.go`) |
| `src/App.tsx`, `src/pages/` | The root page and its router (the path under `/a/ouo11y-demo-app`), one file per page |
| `src/api.ts` | The backend's answers as types, and the calls |
| `src/format.ts`, `src/funnel.ts`, `src/health.ts`, `src/hooks.ts` | Formatting, funnel steps, health grouping, URL state and loading; the pure ones have tests |
| `webpack.config.mjs`, `scripts/build-backend.mjs` | The AMD bundle Grafana loads, and the backend binaries |
| `provisioning/`, `scripts/run-grafana.sh`, `scripts/check-pages.mjs` | Running it next to an env, and the scripted check |

Licence Apache-2.0.
