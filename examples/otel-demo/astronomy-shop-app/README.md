# Astronomy Shop app (Grafana plugin)

The Astronomy Shop's own Grafana app, `astronomy-shop-app`: the beta demo's client (the OpenTelemetry Demo shop with `@ouo11y/browser` and `@ouo11y/react-native`, [../README.md](../README.md)) gets its plugin the way every ouo11y client does, named after the client and built on the two generic libraries ([ADR-0025](../../../docs/adr/0025-generic-libs-clients-own-plugin-and-access.md)):

- an **app plugin** that is frontend only: the nav and the pages (Overview, Sessions, Funnels, Health, Vitals); replays play with [`@ouo11y/kit`](../../../libs/ouo-kit/README.md)'s `ReplayPlayer` (from npm, `^0.3.0`);
- a **nested datasource**, `astronomy-shop-datasource`, which is the only backend: Go on [`ouo-go`](../../../libs/ouo-go/README.md) (from the Go module proxy, as a client would). The pages call `/api/datasources/uid/astronomy-shop/resources/*`. It is a datasource and not an app backend because Grafana forwards the signed-in user's identity-provider tokens only to a datasource with `jsonData.oauthPassThru` ([kb](../../../project/kb/plugin/idp-tokens/index.md)): a sign-in with clearance later changes `pkg/plugin`, not the plugin's shape;
- an **image**: Grafana 13.2.5 with the plugin built in, provisioned, and the app as the home page (`Dockerfile`). `../scripts/shop.sh up` builds it and runs it as the shop's `shop-grafana`, served by the shop's Envoy at **http://localhost:8080/grafana/** (admin / testing567).

[ADR-0025](../../../docs/adr/0025-generic-libs-clients-own-plugin-and-access.md) says client plugins live outside this repository; this one is the demo client's, kept with the demo at the founder's request (amendment 2).

`ouo-go` is pinned to a pseudo-version of [#248](https://github.com/ouo11y/ouo11y/pull/248) (Health and the session list on a busy project) until that change is released; then it moves to the release.

## Pages

| Page | What it shows | Reads |
|---|---|---|
| Overview | Sessions started, healthy %, checkout conversion (the default funnel: `/`, a product, `/cart`, an order), LCP and INP p75, and the newest sessions with an error, each linked to its page | `Loki.Health`, `Loki.Funnel`, the vitals summary, `Loki.ListSessions` |
| Sessions | The newest 500 sessions with records in the time range: service, project, user (Editors and Admins), duration, events, errors, replay. Filters: project, service | `Loki.ListSessions` |
| Session | Summary; the replay beside the event timeline: a click on an event seeks the replay to it, and the event the replay is at is marked while it plays; errors, pages and taps are marked on the scrubber; the selected event's attributes; the session's traces, each linked to Explore on Tempo; web vitals (from its events) and mobile vitals | `Loki.SessionEvents`, `Loki.SessionVitals`, `Tempo.SessionTraces`, `Muninn.ListReplays`, `Muninn.Manifest`, `Muninn.Chunk` and `ServeChunk` (gzip'd to the browser); kit's `chunkCache` keeps chunks for the page's life |
| Funnels | A steps editor (pages, with `/prefix/*`, and custom events; values seen in the range are suggested), each step's sessions, conversion from step 1 and from the step before, median time, drop-off; the sessions that dropped before a step, linked to their page. Filters: project, service, within | `Loki.Funnel`, `Loki.FunnelSteps`, `Loki.FunnelDropped` |
| Health | Healthy, errored and crashed % of the sessions that started in the range, and the same over 24 slices of the range, in total, by service or by release. Filters: project, service, release | `Loki.Health`, once for the range and once per slice |
| Vitals | Web vitals (LCP, INP, CLS, FCP, TTFB: p50 to max, the SDK's good / needs improvement / poor) in total and by service; mobile vitals: app start by type, time to initial display (in total and by screen), slow and frozen frames, stalls | `Loki.QueryRange` of the vital records, summarised in the backend (ouo-go has no cross-session vitals reader) |

Every page keeps its state in the URL (time range, filters, funnel steps), so a view can be linked.

## Access

Plain Grafana roles ([ADR-0025](../../../docs/adr/0025-generic-libs-clients-own-plugin-and-access.md) leaves the model to the client). Every page needs the Viewer role. Who the user behind a session is (`enduser.id`, `user.*`, `client.address`) is shown to Editors and Admins only: for Viewers the backend clears it with `ouo-go/redact` (`redact.Identity`) in session lists, events, replay manifests and dropped funnel sessions. Answers are `Cache-Control: no-store`, so a role change takes effect at once.

Identity is hidden in this app only. A Viewer who can query the Loki or Tempo datasource (every Viewer, in Grafana OSS) reads `enduser.id` and `user.id` there, in Explore or through `/api/ds/query`. To hide it for real, Viewers must not have those datasources: datasource permissions (Grafana Enterprise or Cloud), or an org for Viewers where they are not provisioned. Store errors are logged in Grafana's log; the browser gets a short message (`BackendError.Public()`).

Replay content is not redacted here: masking happens in the SDKs when they record.

## Settings

Provisioned (`provisioning/datasources.yaml`, `provisioning/apps.yaml`, copied into the image). The datasource's `jsonData` holds the stores; empty values default to the ouo stack's service names, which the shop's Grafana reaches on the ouo env's network.

| Datasource jsonData | Default |
|---|---|
| `lokiUrl` | `http://loki:3100` |
| `tempoUrl` | `http://tempo:3200` |
| `muninnUrl` | `http://muninn:3400` |
| `muninnTenant` | `anonymous` |

`secureJsonData.muninnReadToken` is Muninn's read token (from `MUNINN_READ_TOKEN`; the image's default is the stack's public development token); `secureJsonData.tempoToken`, a bearer for a Tempo behind an authenticating proxy, is optional. The app's own `jsonData.tempoDatasourceUid` (`tempo`) is the datasource the session page's trace links open in Explore. The image also provisions Loki, Tempo and Mimir datasources for Explore.

"Save & test" on the datasource asks Loki, Tempo and Muninn. For Loki it reads `/loki/api/v1/labels`, not `/ready`: a single-binary Loki 3.7 can say "Pattern Ingester not ready" for hours while it answers queries.

If Grafana runs with `content_security_policy` on, add `blob:` to `media-src` for `ouo-video/1` replays (kit README).

## Build, test, run

Node 24 and Go (or Docker: the backend build falls back to the `golang` image).

```bash
cd examples/otel-demo/astronomy-shop-app
npm ci
npm run typecheck && npm test && go vet ./pkg/... && go test ./pkg/...
npm run build        # dist/: the app, dist/datasource/: the datasource and gpx_astronomy-shop-datasource_linux_{amd64,arm64}
docker build -t astronomy-shop-grafana:local .
```

With the shop up (`../scripts/shop.sh up --env <env>`), `node scripts/check-pages.mjs` signs in to http://localhost:8080/grafana and checks that each page's backend call answers with data (see the file).

## Layout

| Path | What |
|---|---|
| `pkg/main.go`, `pkg/plugin/` | The datasource backend: settings, routes and health check (`datasource.go`), handlers (`handlers.go`), the vitals summary (`vitals.go`), tests over fake Loki, Tempo and Muninn through `CallResource` (`datasource_test.go`) |
| `src/App.tsx`, `src/pages/` | The root page and its router (the path under `/a/astronomy-shop-app`), one file per page |
| `src/datasource/` | The nested datasource's `plugin.json` and module (no queries of its own) |
| `src/api.ts` | The backend's answers as types, and the calls |
| `src/format.ts`, `src/funnel.ts`, `src/health.ts`, `src/hooks.ts` | Formatting, funnel steps, health grouping, URL state and loading; the pure ones have tests |
| `webpack.config.mjs`, `scripts/build-backend.mjs`, `Dockerfile` | The AMD bundles Grafana loads, the backend binaries, and the image |
| `provisioning/`, `scripts/check-pages.mjs`, `scripts/seed-mobile-session.mjs` | The image's provisioning, the scripted check, a seeded mobile session |

Licence Apache-2.0.
