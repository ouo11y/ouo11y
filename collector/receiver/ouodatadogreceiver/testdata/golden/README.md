# Golden fixtures

What the real Datadog SDKs sent, recorded on 2026-12-23 (web) and 2026-12-25 (iOS, Android) with [tests/datadog-bridge](../../../../../tests/datadog-bridge/README.md). `golden_test.go` reads every `<sdk>-<version>/<scenario>/` folder; the scenarios are described in that README.

One folder per request, numbered in the order they arrived:

- `request.json`: time, method, path, raw query, headers, length and SHA-256 of the body
- `body.bin`: the body as received, still compressed
- `response.json`: what the fake intake answered

`translated.txt` beside the requests is what the receiver makes of them, a line per resource, record and span. A change in it is a change in what ouo stores: after one that is meant, `go test -run TestGolden -update .` writes the files and the diff is the review.

**Edited bodies.** In the iOS crash fixtures the error names the app's path on the Mac that ran the simulator. There the macOS user name was replaced by `runner`, and the body deflated again with its length and hashes updated. Every other byte is the SDK's. The client token and the application id are made up; names and ids in the data are invented.

**Update.** `npm run fixtures` in `tests/datadog-bridge` replaces these folders from new captures; then write `translated.txt` again.
