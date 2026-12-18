# ADR-0030 PostHog SDK bridge

Status: **accepted** (2026-12-18). Follows [ADR-0008](../adr-archive/0008-sentry-sdk-bridge.md) and [ADR-0028](0028-sentry-bridge-mirrors-and-passthrough.md) (the Sentry bridge). Spec: [posthog-bridge.md](../specs/posthog-bridge.md).

## 1. Context

Apps that already ship the PostHog SDKs (posthog-js, posthog-ios, posthog-android, and the React Native and Flutter SDKs built on them) should get ouo sessions, errors, timelines and replays without a second SDK and without a release beyond one configuration value. The Sentry bridge does this for Sentry SDKs: the app points its DSN host at ouo, the bridge forwards every request to Sentry unchanged and translates a copy. The same is wanted for PostHog.

PostHog differs from Sentry in ways that shape the design:

- The project token travels in the body (or the path, or the query), not in a header.
- Browsers are the main client, so CORS and `sendBeacon` matter from day one.
- The SDK depends on more than ingestion: remote config, feature flags, surveys and lazily loaded scripts all come from the same host.
- Every event carries `$session_id`. No session has to be inferred.
- PostHog has events and replay, no traces.

## 2. Decision

1. **A new receiver, `ouoposthog`, in `ouo-collector`** (`collector/receiver/ouoposthogreceiver`, its own Go module, port 4321). The Collector stays the only edge.
2. **The app changes one value**: `api_host` (web; `ui_host` keeps pointing at PostHog) or `host` (mobile). The token stays.
3. **The bridge is PostHog's documented reverse proxy, plus a translator.** Every request is forwarded to the project's upstream with the original bytes, and the upstream's answer is what the SDK sees (status, body, CORS headers, `quota_limited`). `/static/*` and `/array/*` go to the assets host, everything else to the ingestion host. An unreachable upstream aborts the connection so the SDK retries, as in the Sentry bridge.
4. **Project table keyed by token.** A request whose token is unknown, or that carries none (scripts, flags of another project), goes to `passthrough_upstream` unchanged, so the bridge is never the reason PostHog loses an event (posthog-js does not retry a `4xx`).
5. **Translate after the upstream accepted** (`2xx`), from a bounded queue, never on the request path. What PostHog reports as dropped for quota (`quota_limited`) is not translated.
6. **`session.id` is `$session_id`.** The bridge synthesises `session.start` on the first record of a session; it keeps a small LRU for that, for replay sequence numbers and for de-duplicating retries. There is no session resolution.
7. **Records look like the ouo SDK's of the same platform** (`$lib` decides web or mobile), so `libs/ouo-go` and `@ouo11y/kit` read a bridged session without a PostHog branch. PostHog-only facts get the `ouo.posthog.` prefix.
8. **Replay goes to Muninn on the replay contract.** Web `$snapshot` becomes `rrweb/2`. Mobile `$snapshot` (PostHog's mobile rrweb, wireframes or screenshots) is stored as its own format, `posthog-mobile/1`, with the events as sent; a player for it is a separate piece of work in `@ouo11y/kit`.
9. **`upstream: none`** answers the SDK locally (capture, an empty flags answer, a configured remote config), for tests and for apps that leave PostHog.
10. **No mirrors and no shared proxy package yet.** The forwarding code is written for this receiver; `ouosentry` is not touched.

## 3. Why

- A reverse proxy is the one integration PostHog documents and every PostHog SDK supports with a single option; nothing in the app's code or release train changes.
- Forwarding the original bytes first keeps PostHog exactly as it was. ouo's copy can fail, lag or be switched off without PostHog noticing.
- Translating only what the upstream accepted keeps the two systems comparable on the same data, which is what a client checks first.
- `$session_id` on every event removes the Sentry bridge's hardest part (section 8 of its spec); the state that remains is small and loses little on a restart.
- Storing mobile replay as sent keeps every byte PostHog has. Converting wireframes to DOM at ingest would copy PostHog's player transformer into the Collector and freeze its version there.
- Mirrors exist in the Sentry bridge for one deployment's need. Nothing asks for them here; `ouosentry` runs in front of a production Sentry, so refactoring it to share code is not worth the risk in the same change.

## 4. Consequences

- The bridge adds one upstream round trip to every PostHog request, including flags and remote config, which the SDK waits on at start.
- The bridge must decode a body to find its project. A body it cannot decode is forwarded and not translated, to `passthrough_upstream` or else to the upstream all projects share. Projects with different upstreams therefore need a `passthrough_upstream`; the bridge does not start without one.
- A bridged app has no traces. Network calls stay inside the recording (`rrweb/network@1`).
- Bridged mobile replays are stored and listed but do not play until `@ouo11y/kit` has a `posthog-mobile/1` decoder.
- The receiver holds state in memory: one replica, as for the Sentry bridge. After a restart a session can get a second `session.start` and its replay continues on new sequence numbers.
- Forwarding logic now exists twice in `collector/receiver/`. A shared package is a follow-up once both bridges have run in production.

## 5. Rejected

- **A mode of `ouosentry`**: the two wire formats share nothing but HTTP forwarding.
- **Reading PostHog's APIs or a batch export instead of bridging**: needs a personal API key per client, lags, and has no replay bytes on PostHog Cloud's export path.
- **A second SDK next to PostHog's**: doubles the app's capture cost and needs a release.
- **Translating before forwarding, or instead of it**: makes ouo a dependency of PostHog's data.
- **Converting mobile wireframes to rrweb DOM at ingest**: see section 3.
