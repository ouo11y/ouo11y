# Golden fixtures

What the real PostHog SDKs sent, recorded on 2026-12-18 with [tests/posthog-bridge](../../../../../tests/posthog-bridge/README.md). `golden_test.go` reads every `<sdk>-<version>/<scenario>/` folder. What the captures show is in the kb: [mobile](../../../../../project/kb/vendor-internals/posthog/mobile-sdks/observed-capture.md), [web](../../../../../project/kb/vendor-internals/posthog/web-sdk/observed-capture.md).

One folder per request, numbered in the order they arrived:

- `request.json`: time, method, path, raw query, headers, length and SHA-256 of the body
- `body.bin`: the body as received, still compressed
- `response.json`: what the fake PostHog answered. Script bodies (`/static/*`) are left out: `body_omitted`, with length and hash

`translated.txt` beside the requests is what the receiver makes of them, a line per record and per replay stream. A change in it is a change in what ouo stores: after one that is meant, `go test -run TestGolden -update .` writes the files and the diff is the review.

| Folder | SDK | Platform | Scenario | Requests |
|---|---|---|---|---|
| `web-posthog-js-1.467.0/config-js` | posthog-js 1.467.0 | Chromium 156 | `opt_in_site_apps`: remote config as a script | 12 |
| `web-posthog-js-1.467.0/journey-chromium` | posthog-js 1.467.0 | Chromium 156 | Full journey | 54 |
| `web-posthog-js-1.467.0/journey-firefox` | posthog-js 1.467.0 | Firefox | Full journey | 51 |
| `web-posthog-js-1.467.0/journey-webkit` | posthog-js 1.467.0 | WebKit | Full journey | 52 |
| `web-posthog-js-1.467.0/journey-webkit-json-fallback` | posthog-js 1.467.0 | WebKit | Full journey on a busy machine: the SDK's gzip failed once and it sent plain `application/json`, with a preflight (request 000053). Cannot be produced on demand | 55 |
| `web-posthog-js-1.467.0/no-compression` | posthog-js 1.467.0 | Chromium 156 | `disable_compression`: bare base64 bodies | 14 |
| `web-posthog-js-1.467.0/offline` | posthog-js 1.467.0 | Chromium 156 | The browser is offline for a while | 13 |
| `web-posthog-js-1.467.0/replay-text-masked` | posthog-js 1.467.0 | Chromium 156 | Recording with all text masked | 12 |
| `web-posthog-js-1.467.0/replay-unmasked` | posthog-js 1.467.0 | Chromium 156 | Recording with input masking off | 11 |
| `web-posthog-js-1.467.0/retry-500` | posthog-js 1.467.0 | Chromium 156 | The first answers are 500 | 16 |
| `ios-4.5.11/crash` | posthog-ios 4.5.11 | iOS 27.0 Simulator | A Swift trap, then an `NSException`; each reported by the next launch | 22 |
| `ios-4.5.11/retry-500` | posthog-ios 4.5.11 | iOS 27.0 Simulator | The first four capture requests are answered 500 | 11 |
| `ios-4.5.11/screenshot` | posthog-ios 4.5.11 | iOS 27.0 Simulator | Full journey, screenshot replay | 24 |
| `ios-3.98.2/crash` | posthog-ios 3.98.2 | iOS 27.0 Simulator | A Swift trap, then an `NSException`; each reported by the next launch | 24 |
| `ios-3.98.2/retry-500` | posthog-ios 3.98.2 | iOS 27.0 Simulator | The first four capture requests are answered 500 | 9 |
| `ios-3.98.2/screenshot` | posthog-ios 3.98.2 | iOS 27.0 Simulator | Full journey, screenshot replay | 32 |
| `ios-3.98.2/wireframe` | posthog-ios 3.98.2 | iOS 27.0 Simulator | Full journey, wireframe replay, default masking | 32 |
| `ios-3.98.2/wireframe-unmasked` | posthog-ios 3.98.2 | iOS 27.0 Simulator | The same with masking off | 35 |
| `android-4.3.13/crash` | posthog-android 4.3.13 | Android 15 emulator | An uncaught exception with a cause, reported by the next launch | 13 |
| `android-4.3.13/retry-500` | posthog-android 4.3.13 | Android 15 emulator | The first four capture requests are answered 500 | 10 |
| `android-4.3.13/screenshot` | posthog-android 4.3.13 | Android 15 emulator | Full journey, screenshot replay | 21 |
| `android-3.77.1/crash` | posthog-android 3.77.1 | Android 15 emulator | An uncaught exception with a cause, reported by the next launch | 11 |
| `android-3.77.1/retry-500` | posthog-android 3.77.1 | Android 15 emulator | The first four capture requests are answered 500 | 9 |
| `android-3.77.1/screenshot` | posthog-android 3.77.1 | Android 15 emulator | Full journey, screenshot replay | 19 |
| `android-3.77.1/wireframe` | posthog-android 3.77.1 | Android 15 emulator | Full journey, wireframe replay, default masking | 20 |
| `android-3.77.1/wireframe-unmasked` | posthog-android 3.77.1 | Android 15 emulator | The same with masking off | 19 |

The numbers include what an app sends besides the SDK: `GET /stock` is the app's own call, there for network replay.

**Edited bodies.** In the iOS fixtures, the bodies of handled errors and crashes name the app's path on the Mac that ran the simulator. There the macOS user name was replaced by `runner`, and the body compressed again with its length and hash updated. Every other byte is the SDK's. The token is a made-up one, set in the apps from the start; names and ids in the data are invented.

**Update.** `npm run fixtures` in `tests/posthog-bridge` replaces these folders from new captures; then write `translated.txt` again (above) and update this table.
