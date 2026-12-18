# Forwarding a request without changing it (Go `net/http`, confighttp 0.160.0)

Learned building `ouoposthog`, 2026-12-18. The receiver's tests are in `collector/receiver/ouoposthogreceiver/receiver_test.go`.

| `net/http` by itself | What to do |
|---|---|
| `http.ServeMux` answers `//e/` or `/a/../b` with a redirect to the cleaned path | pass the handler to `ToServer` directly, no mux |
| Building the target from `URL.Path` decodes `%2F` | set `RawPath` from `EscapedPath()`, keep `RawQuery` and `ForceQuery` |
| confighttp decompresses the body | `CompressionAlgorithms = []string{}` (non-nil, empty) |
| The client adds `Accept-Encoding` and unpacks the answer | `Transport.DisableCompression = true` |
| The client adds `User-Agent: Go-http-client` when there is none | set the header to `""` |
| The client follows redirects | `CheckRedirect` returns `http.ErrUseLastResponse` |
| The server adds `Date` and a sniffed `Content-Type` when the upstream sent none | set those keys to `nil` in the response header |
| `http.Client.Timeout` also covers the body, so a slow stream is cut | cancel a context from a timer, stop the timer when the headers are in |
| The request context ends when the client hangs up, which a page does right after `sendBeacon` | forward with `context.WithoutCancel` |
| When the upstream breaks off a chunked body, returning from the handler ends the answer cleanly, and the client takes half a script for a whole one | `panic(http.ErrAbortHandler)` |
