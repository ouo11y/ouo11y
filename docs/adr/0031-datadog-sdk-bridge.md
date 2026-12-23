# ADR-0031 Datadog SDK bridge

Status: **proposed** (2026-12-23). Follows [ADR-0008](../adr-archive/0008-sentry-sdk-bridge.md) and [ADR-0028](0028-sentry-bridge-mirrors-and-passthrough.md) (the Sentry bridge) and takes over what the PostHog bridge (ADR-0030, an open pull request) learned. Spec: [datadog-bridge.md](../specs/datadog-bridge.md).

## 1. Context

Apps that already ship a Datadog SDK (browser RUM and Logs, iOS, Android, and the React Native and Flutter SDKs built on them) should get ouo sessions, errors, traces and replays by changing configuration only, while Datadog keeps receiving exactly what it receives today.

What shapes the design:

- Every SDK can send to another URL, each in its own way: the browser SDK puts the real path into a query parameter (`ddforward`), the mobile SDKs take a full URL per feature.
- The client token is in the query or in a header, never only in the body.
- A session id is on every RUM event. No session has to be inferred.
- A view is sent again whenever it changes, often dozens of times. Only its last state counts.
- A request in RUM carries the ids of the trace its backend continues.
- Replay is recorded in Datadog's own formats, on the web too.

## 2. Decision

1. **A new receiver, `ouodatadog`, in `ouo-collector`** (`collector/receiver/ouodatadogreceiver`, its own Go module, port 4322), in the logs and the traces pipeline.
2. **Forward first, unchanged.** The raw body, the query and every end-to-end header but `Cookie` go to the project's intake; its answer goes back as it is.
3. **The host comes from the configuration, never from the request.** `ddforward` is read as a path below `/api/v<n>/`; one with a host, dot segments or anything else is refused, and so is `ddforwardSubdomain`. The bridge cannot be used as an open proxy.
4. **An unreachable Datadog is a `503`**, not a dropped connection: browser RUM gives a batch up after a connection error while the browser is online, and every SDK retries a `503`.
5. **Project table keyed by client token.** Unknown tokens go to `passthrough_upstream`, else they are answered `403`.
6. **Translate after Datadog accepted** (`2xx`), from a bounded queue with one worker, never on the request path.
7. **`session.id` is Datadog's session id.** The session starts with its first view.
8. **One record per view, when it is over.** The bridge keeps the state with the highest `_dd.document_version`, merges partial updates into it, and writes it as `datadog.view` when the view ends or has been quiet for `view_idle`. A page's web vitals come out once, when the page is first hidden.
9. **Records look like the ouo SDK's of the same platform**; what only Datadog has gets the prefix `ouo.datadog.`. Requests become CLIENT spans with Datadog's own ids, so they join the backend's trace.
10. **Replay is stored as sent**, in formats of its own (`datadog-browser/1`, `datadog-mobile/1`), one segment per chunk. A decoder in `@ouo11y/kit` is separate work.
11. **`upstream: none`** answers the SDK locally. No mirrors.

## 3. Why

- Redirecting is a documented option of every Datadog SDK; nothing in the app's code changes.
- Forwarding the original bytes first keeps Datadog as it was, whatever happens to ouo's copy.
- Loki cannot overwrite a record. Writing every state of a view would multiply its counts by the number of updates, so the bridge waits for the last one.
- Converting browser segments to `rrweb/2` at ingest would put a decoder of a format Datadog keeps changing into the collector, and lose what that decoder does not know. Stored as sent, nothing is lost and the decoder can improve later.

## 4. Consequences

- State is in memory: exactly one replica. After a restart a running session gets a second `session.start`, and mobile replays go on in a new stream.
- Bridged replays are stored and listed but **do not play** until `@ouo11y/kit` has the two decoders.
- A view that ends without telling (a closed tab, a killed app) is reported `view_idle` later.
- Remote configuration and the profiling quota check do not go through the bridge; the SDKs work without it ([spec section 2](../specs/datadog-bridge.md#2-what-the-app-changes)).
- No Datadog account was available. Forwarding is proven byte for byte against a fake intake, not against Datadog.
- Forwarding logic now exists in several receivers. A shared package is a follow-up once the bridges have run in production.

## 5. Rejected

- **A mode of `ouosentry` or `ouoposthog`**: only the HTTP forwarding is shared.
- **Reading Datadog's API or an archive instead**: needs an application key per client, lags, and has no replay.
- **Aborting the connection when Datadog is down**, as the other bridges do: browser RUM would lose the batch.
- **A record per view update**: see section 3.
