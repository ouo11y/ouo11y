# 2026-12-18 review fixes

Fixed the [review](https://github.com/ouo11y/ouo11y/pull/252#issuecomment-7850965251) of [ouo11y/ouo11y#252](https://github.com/ouo11y/ouo11y/pull/252). Every must-fix item has a test in `hardening_test.go` with the reviewer's input; each failed on the code before the fix.

| # | Finding | Now |
|---|---|---|
| 1 | a 33 s upload got no answer | no write timeout by default |
| 2 | unreadable bodies were refused; `Token` replaced `token` | forwarded to the passthrough upstream, else the one all rows share, and counted `encoding`; keys compared exactly |
| 3 | the app's cookies went to PostHog | `Cookie` dropped from the forwarded request |
| 4 | `$elements_chain` took quadratic time | one pass, at most 500 elements; 4 MiB of the worst input takes well under a second |
| 5 | small bodies became hundreds of MiB | `scan.go` finds tokens and events without building what it skips; the 20x rule holds for the token search; events are translated one at a time, at most 5,000 |
| 6 | long ids stayed in memory | 32 hex characters per id, screen names cut |
| 7 | one id from the future broke later sequences | a time a minute or more after the receipt is ignored |
| 8 | Helm: no passthrough, replicas not checked, body size | `passthroughUpstream`, `copyProperties`, a `fail` for `replicas > 1`, `25m` documented; the same two settings in compose |
| 9 | stale text | corrected |
| 10 | `OUO_POSTHOG_*` defaults written twice | only in `collector/posthog.yaml` |
| 11 | pipeline names differed | Helm has `logs/sentry` and `logs/posthog`, as compose |

Found on the way and bounded too: lists inside one event (frames, debug images, recorded events), log exports, URLs and selectors; and the 64 MiB of inflated recording, which counted per event and now counts per request.

## Second review

The [second review](https://github.com/ouo11y/ouo11y/pull/252#issuecomment-7853248994) confirmed the fixes and found:

| # | Finding | Now |
|---|---|---|
| 1 | with several projects, an unreadable body went to the first row: lost when that row is `upstream: none`, else at another project's PostHog | `passthrough_upstream` is required when the rows' upstreams differ; the config is refused without it. Tests: five two-project tables |
| 2 | recordings that fail to inflate did not count toward the 64 MiB | they count, and inflating stops once it is used up |
| 3 | braces in log text counted as objects and dropped the export | only braces outside strings count |
| 4 | an id 2 minutes to 5 hours ahead, evicted and back after its time, starts at 0 | left, and written in the spec: remembering such times would bring back finding 7 for everybody else's sessions, to fix a rare sort order that loses no chunk |

## Verified, and how

These are from after the second review, except the fuzzing of the scanner and the chain, which did not change.

- `go vet`, `go test -race -cover` of the receiver: pass, 95.7 %. The golden captures of all five SDK versions translate as before.
- Fuzzing, 25 s each: body, scanner (against `encoding/json`), chain. The new chain parser gave the old one's result on 860,000 fuzzed chains (a temporary test).
- `npm run web` and `npm run verify` on a fresh env: 81/81, 10 scenarios in three browsers, 253/253 requests identical. `npm run failures`: 14/14. `smoke.sh` passes.
- `helm lint`; templates with the bridge off, on, and with three replicas (refused); the three example values files. `gen-quickstart.sh --check`. `lychee --offline`.
- Not run again: the iOS and Android end-to-end scenarios. Their captures are in the golden test.

## Left

- `ouosentry` has the same write timeout, and shares code with this receiver: follow-ups, not touched here.
- `govulncheck` is red until [ouo11y/ouo11y#253](https://github.com/ouo11y/ouo11y/pull/253) is merged; then this module moves to collector 0.165.

No new dependency. The env `posthog-bridge-ca1b49` is down, its volumes kept.
