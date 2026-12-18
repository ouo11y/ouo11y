# What a bridge has to survive that no SDK sends

Found on 2026-12-18 by the review of the receiver and by measuring. The token of an ingest endpoint is public, and it is looked up before anything is known about the sender, so these inputs need no credential. Tests: `collector/receiver/ouoposthogreceiver/hardening_test.go`.

| Trap | Measured | Rule now |
|---|---|---|
| `confighttp`'s default `write_timeout` (30 s) counts from the end of the request's headers, so it covers the upload and the upstream | a 33 s upload reached PostHog and the client got no answer: the SDK sends it again | `WriteTimeout = 0` in the default config |
| `encoding/json` matches struct fields without regard to case | the app's own property `Token` replaced `token`; the request was refused | walk the keys and compare them exactly |
| "No token found" was read as "unknown token" | `lz64`, `zstd`, cut or very large bodies got 401, which posthog-js does not retry | a body that could not be read to its token is forwarded, to a place the operator named: with several upstreams "the first one" is a guess that loses it or leaks it |
| A bridge on a host under the app's domain gets the app's cookies | a session cookie went to the upstream | drop `Cookie` |
| Small elements become large values: `{},` is 3 bytes and an event of 12 fields is hundreds | 1 MiB of `{},` allocated 233 MiB, as frames 293 MiB | find elements without building them, cap their number, parse one at a time |
| `json.Decoder` still builds every string and number it passes | the search for the token cost as much as the decoded body | a scanner that skips values without allocating (`scan.go`) |
| A regular expression tried at each position of a string | 64 KB of `:attr_` took 14 s of the only worker | one pass that remembers where the last look ended |
| A budget charged only on success | 20 recordings of 64 MiB that each failed allocated 3.1 GiB | charge the work before looking at its result |
| Ids as map keys | 20 sessions with long ids held 100 MiB of a cache that is bounded by count | keep hashes of ids |
| A time taken from an id the client made | one UUIDv7 50 years ahead made every later recording look resumed, until a restart | a time after the receipt is no time |

`runtime.MemStats.TotalAlloc` around a call is a steady bound to test against; peak heap is not. Under `-race` a byte loop is many times slower, so keep such tests at 1 MiB.
