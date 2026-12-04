# Tempo and Grafana API pitfalls

These lessons were learned reading traces for rum-api and the Phase 6 e2e suite (Tempo 3.0.3, Grafana 13.2, 2026-10), and carried over when GC9 deleted `tempo-session-search.md` and `e2e-scenario.md` from kb-archive. They matter to any reader of Tempo (`libs/ouo-go`, the example verifiers, a client plugin). They were not re-measured on later versions.

- **Search needs a time range.** Always pass `start` and `end` (unix seconds) to `/api/search`. Without them Tempo searches only the last few minutes, and returned 0 traces for data 30 s old.
- **Leading zeros are stripped.** Tempo search returns trace ids without leading zeros (`0a09...` comes back as `a09...`). Normalise before comparing: left-pad to 32 hex characters, as `examples/tools/tracecheck.py` does. `/api/traces/<id>` and Grafana accept both forms.
- **A bare trace id needs `queryType: "traceId"`.** Grafana's Tempo datasource (`POST /api/ds/query`) answers "invalid TraceQL query" for a bare id sent with `queryType: "traceql"`. Explore's UI detects a bare id by itself; the API does not.
