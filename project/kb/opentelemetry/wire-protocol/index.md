# OpenTelemetry wire protocol

| File | Question it answers |
|---|---|
| [otlp.md](otlp.md) | How does telemetry travel: HTTP and JSON rules, partial success, retries, compression, size limits, and where real servers differ from the spec? |
| [ingest-edge-pitfalls.md](ingest-edge-pitfalls.md) | What goes wrong at an OTLP ingest edge: hex ids read as base64, gzip bombs, check order, CORS preflights in Playwright, X-Forwarded-For behind Traefik |
