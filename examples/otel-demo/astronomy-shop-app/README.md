# Astronomy Shop app (Grafana plugin)

The Astronomy Shop's own Grafana app, `astronomy-shop-app`: the beta demo's client (the OpenTelemetry Demo shop with `@ouo11y/browser` and `@ouo11y/react-native`, [../README.md](../README.md)) gets its plugin the way every ouo11y client does, named after the client and built on the two generic libraries ([ADR-0025](../../../docs/adr/0025-generic-libs-clients-own-plugin-and-access.md)):

- an **app plugin** that is frontend only: the nav and the pages (Overview, Flows, Sessions, Funnels, Health, Vitals); replays play with [`@ouo11y/kit`](../../../libs/ouo-kit/README.md)'s `ReplayPlayer` (from npm, `^0.3.0`);
- a **nested datasource**, `astronomy-shop-datasource`, which is the only backend: Go on [`ouo-go`](../../../libs/ouo-go/README.md) (from the Go module proxy, as a client would). The pages call `/api/datasources/uid/astronomy-shop/resources/*`. It is a datasource and not an app backend because Grafana forwards the signed-in user's identity-provider tokens only to a datasource with `jsonData.oauthPassThru` ([kb](../../../project/kb/plugin/idp-tokens/index.md)): a sign-in with clearance later changes `pkg/plugin`, not the plugin's shape;
- an **image**: Grafana 13.2.5 with the plugin built in, provisioned, and the app as the home page (`Dockerfile`). `../scripts/shop.sh up` builds it and runs it as the shop's `shop-grafana`, served by the shop's Envoy at **http://localhost:8080/grafana/** (admin / testing567).

[ADR-0025](../../../docs/adr/0025-generic-libs-clients-own-plugin-and-access.md) says client plugins live outside this repository; this one is the demo client's, kept with the demo at the founder's request (amendment 2).

`ouo-go` is pinned to a pseudo-version of [#248](https://github.com/ouo11y/ouo11y/pull/248) (Health and the session list on a busy project) until that change is released; then it moves to the release.

## Pages

Every page opens with the question it answers, like the other clients' apps. The business pages read the shop's own telemetry: its services' records in Loki (`order placed`, `Transaction complete`, `cart.add_item`, `email.confirmation_sent`, `shipping.tracking_id.created`), their span metrics and counters in Mimir, and its feature flags in flagd (`GET /shop`, `pkg/plugin/shop.go`); what the numbers mean (chain steps, flows, SLOs, verdicts, alerts) is decided in `src/shop.ts`, with tests.

| Page | Question | What it shows |
|---|---|---|
| Overview | Is the shop selling, and is it within its error budget? | A banner (feature flags on, else the top business alert); the order chain (shoppers → cart → checkout → payment → confirmation → shipping, each with its number, what was lost and a tone); the SLOs closest to the line with budget left and a verdict (Feature freeze, Reliability first, Ship features) over 7 days; business alerts (outcomes that should exist but do not: declined payments, failed checkouts, paid orders without an email or a tracking id, …); the web shop, the app and the backend; what shoppers saw and which services logged errors |
| Flows | Is each flow turning shoppers into paid, confirmed, shipped orders, and where is it losing them? | Six flows (browse, cart, checkout & payment, confirmation & shipping, recommendations & ads, currency) with their question, path, number now, alerts, SLOs, calls per day and error rate; every SLO; every business alert |
| Sessions | Which shoppers had a bad time, and what did they see? | Tiles (live now, web and app sessions, with an error, ordered, with a replay); filters (app; with an error, ordered, left without ordering, with a replay); each session's pages (`GET /paths`) |
| Session | (one session) | Summary; the replay beside the event timeline (a click seeks, the current event is marked, errors, pages and taps on the scrubber); attributes; traces linked to Explore on Tempo; web and mobile vitals |
| Funnels | Does the checkout funnel convert, and where do shoppers drop out? | Steps editor, each step's sessions, conversion, median time, drop-off and the sessions that dropped |
| Health | How many sessions end healthy, with an error, or in a crash? | Healthy, errored, crashed % for the range and over 24 slices, by service or release |
| Vitals | Is the shop fast for shoppers? | Web vitals p50 to max with the SDK's ratings, by service; app start, time to initial display, slow and frozen frames |

The SLOs and their targets: checkout succeeds 99 %, payment is charged 99.5 %, add to cart succeeds 99.9 %, product page answers under 1 s 99 %, good LCP 90 %, web sessions without an error 99 %, app sessions crash-free 99.8 %. Budget left is the share of allowed failures still unspent; below 0 the verdict is Feature freeze, below 25 % Reliability first.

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
| `mimirUrl` | `http://mimir:9009/prometheus` (span metrics; at most 3 queries at once, a single-binary Mimir answers 429 to more) |
| `flagdUrl` | `http://flagd:8016` (the shop's flagd, OFREP; on the shop's network) |
| `project` | `demo` (the shop's ouo project) |

`secureJsonData.muninnReadToken` is Muninn's read token (from `MUNINN_READ_TOKEN`; the image's default is the stack's public development token); `secureJsonData.tempoToken`, a bearer for a Tempo behind an authenticating proxy, is optional. The app's own `jsonData.tempoDatasourceUid` (`tempo`) is the datasource the session page's trace links open in Explore. The image also provisions Loki, Tempo and Mimir datasources for Explore.

"Save & test" on the datasource asks Loki, Tempo and Muninn. For Loki it reads `/loki/api/v1/labels`, not `/ready`: a single-binary Loki 3.7 can say "Pattern Ingester not ready" for hours while it answers queries.

If Grafana runs with `content_security_policy` on, add `blob:` to `media-src` for `ouo-video/1` replays (kit README).

## Build, test, run

Node 24 and Go, or Docker only. While iterating on a running Grafana, bump `version` in `package.json`: Grafana caches `module.js` per plugin version for an hour.

```bash
cd examples/otel-demo/astronomy-shop-app
npm ci
npm run typecheck && npm test && go vet ./pkg/... && go test ./pkg/...
npm run build        # dist/: the app; dist/datasource/: the datasource's plugin.json, module and logo
docker build -t astronomy-shop-grafana:local .   # adds the Go binary; CI runs the tests, the image only builds
```

With the shop up (`../scripts/shop.sh up --env <env>`), `node scripts/check-pages.mjs` signs in to http://localhost:8080/grafana and checks that each page's backend call answers with data (see the file).

## Layout

| Path | What |
|---|---|
| `pkg/main.go`, `pkg/plugin/` | The datasource backend: settings, routes and health check (`datasource.go`), handlers (`handlers.go`), the shop's business numbers and session paths (`shop.go`), the vitals summary (`vitals.go`), tests over fake stores through `CallResource` |
| `src/App.tsx`, `src/pages/` | The root page and its router (the path under `/a/astronomy-shop-app`), one file per page |
| `src/datasource/` | The nested datasource's `plugin.json` and module (no queries of its own) |
| `src/api.ts` | The backend's answers as types, and the calls |
| `src/shop.ts`, `src/sessions.ts` | What the business numbers mean (chain, flows, SLOs, alerts, platforms) and the Sessions page's filters and tiles; tested |
| `src/format.ts`, `src/funnel.ts`, `src/health.ts`, `src/hooks.ts` | Formatting, funnel steps, health grouping, URL state and loading; the pure ones have tests |
| `webpack.config.mjs`, `Dockerfile` | The AMD bundles Grafana loads; the image with the backend binary |
| `provisioning/`, `scripts/check-pages.mjs`, `scripts/seed-mobile-session.mjs` | The image's provisioning, the scripted check, a seeded mobile session |

Licence Apache-2.0.
