# PostHog SDK captures

Drives the real PostHog SDKs through one scripted journey per platform and records every request they send. The recordings are the golden fixtures of the PostHog bridge ([spec](../../docs/specs/posthog-bridge.md), [fixtures](../../collector/receiver/ouoposthogreceiver/testdata/golden/README.md)); what they showed is in the kb ([web](../../project/kb/vendor-internals/posthog/web-sdk/observed-capture.md), [mobile](../../project/kb/vendor-internals/posthog/mobile-sdks/observed-capture.md)).

Nothing talks to PostHog, except that the fake one fetches PostHog's public scripts (`/static/*`) once. Each app's host is [posthogtap](../../collector/tools/posthogtap/main.go) in `-sink` mode, a fake PostHog that answers as the real one does and writes `<NNNNNN>/{request.json,body.bin,response.json}` per request.

## Run

```bash
npm ci                 # once
npm run web            # Chromium, Firefox, WebKit: about 1 minute
npm run ios            # one simulator per SDK version, in turn: about 8 minutes
npm run android        # one emulator: about 8 minutes
```

`ONLY=crash npm run android` (or `ios`) captures one scenario. Each command is unattended and writes `captures/<sdk>-<version>/<scenario>/` (not committed). Run one at a time: on a loaded machine the recorders drop frames, and a capture then misses requests.

| Platform | Needs | SDKs |
|---|---|---|
| Web | `npx playwright install chromium firefox webkit` | posthog-js 1.467.0 (pinned in `package.json`) |
| iOS | Xcode with an "iPhone 18 Pro" simulator type, `xcodegen` | posthog-ios 4.5.11 and 3.98.2; others: `bash ios/run.sh <version>` |
| Android | JDK 17, an SDK in `ANDROID_HOME` with the emulator and `system-images;android-35;google_apis;arm64-v8a` (or `ANDROID_IMAGE`) | posthog-android 4.3.13 and 3.77.1; others: `bash android/run.sh <version>` |

Mobile runs two versions because the SDKs changed their analytics endpoint and dropped wireframe replay in 4.0. The simulators and the emulator are created by the script and deleted when it ends; nothing else on the machine is touched.

## Scenarios

| Scenario | What it shows |
|---|---|
| `journey-<browser>` (web) | page views, clicks, rage and dead clicks, typed text, web vitals, console, three errors, custom events, identify, unload beacons, replay |
| `retry-500`, `offline` (web) | the first answers are 500; the browser is offline for a while |
| `upstream-down` (web, only through a bridge) | PostHog cannot be reached for a while |
| `no-compression`, `config-js` (web) | `disable_compression` (base64 bodies); `opt_in_site_apps` (remote config as a script) |
| `replay-unmasked`, `replay-text-masked` (web) | the recorder's masking options, as the recording reports them |
| `screenshot` (mobile) | screens, taps, text, identify, a handled error, custom events, a log, background and foreground, screenshot replay |
| `wireframe`, `wireframe-unmasked` (mobile, 3.x only) | the same journey in wireframe replay, with default masking and with masking off |
| `crash` (mobile) | a crash and the next launch, which reports it. iOS: a Swift trap, then an `NSException` |
| `retry-500` (mobile) | the first four capture requests are answered 500 |

## Look at a capture, compare two

```bash
node scripts/shapes.mjs captures/ios-4.5.11/crash
```

```bash
CAPTURE_DIR=$PWD/captures/run2 npm run ios
```

```bash
node scripts/shapes.mjs captures/ios-4.5.11/crash captures/run2/ios-4.5.11/crash
```

With two folders it compares request shapes (endpoints, headers, encodings, body keys, property names per event) and exits 1 on a difference.

A few differences between good captures are timing and are expected now and then:

- posthog-android 4.x sends `options` only before `$identify`, and a `$dead_click`, which comes 3 s late, can fall on either side.
- On Android, `Application Installed` and the first `$screen` lack the `$network_*` properties when the SDK does not know the connection yet.
- In the short iOS scenarios the SDK's own `/flags` call is in the replay (`rrweb/network@1`) only when the recorder started before it ended.

## Update the fixtures

`npm run fixtures` copies `captures/` over the golden fixtures, replaces the macOS user name in iOS crash paths, and fails if the user name, host name or time zone of this machine is left anywhere, compressed parts included.

`translated.txt` in each fixture folder is what the receiver makes of it, and goes with the fixtures: write it with `go test -run TestGolden -update .` in the receiver's folder and read its diff.

## Through a bridge

The same journeys end to end: SDK, tap, bridge, tap (the fake PostHog). The first tap records what the SDK sent, the second what PostHog got; `verify` then compares the two, and the second with Loki, Muninn and `libs/ouo-go`. Start the bridge on an [env](../../deploy/envs/README.md) with the second tap as its upstream:

```bash
OUO_POSTHOG_UPSTREAM=http://host.docker.internal:4500 OUO_POSTHOG_TOKEN=phc_goldenfixturetoken000000000000000000000000000 OUO_POSTHOG_SERVICE_NAME=tea-shop ../../deploy/envs/ouo-env up
```

```bash
eval "$(../../deploy/envs/ouo-env env)" && export BRIDGE_URL=$OUO_POSTHOG_URL TAP_PORT=4500
```

```bash
npm run web       # about 5 minutes: one upstream, so one scenario at a time
```

```bash
npm run ios       # and npm run android: one after the other
```

```bash
npm run verify    # prints a line per check, exits 1 when one fails, writes captures/verify.json
```

```bash
npm run play -- web-posthog-js-1.467.0/journey-chromium    # the replay in the @ouo11y/kit player, with a screenshot
```

`npm run verify -- captures web-posthog-js-1.467.0` checks one platform, or one scenario of it. What it checks:

| Check | Passes when |
|---|---|
| bytes | every request reached PostHog with the same body and headers, and the SDK got PostHog's answer; requests the bridge dropped because PostHog was down are counted apart |
| flags and config | every `/flags`, `/array` and `/static` request got PostHog's answer |
| records | every event PostHog took has exactly the records the spec gives it, found by its uuid, with its session; no record belongs to no event. The expectation is worked out from the capture, not by the receiver |
| logs, session.start, privacy | the log records are all there; one start per session; no typed text in any record |
| replay | Muninn holds every recorded event, equal and in order, in sequences without a gap |
| readers | `libs/ouo-go` lists the sessions with the right health, pages and replay, and a funnel over them counts the sessions that added a product and ordered |
| metrics | `ouo_posthog_*` is in Mimir and counts at least the captured events (only when everything is checked) |

The harness apps name the bridge by `127.0.0.1`, so a tap runs on this machine, not in the env.

## Failure cases

```bash
(cd ../../collector && builder --config builder.yaml) && npm run failures
```

About 40 seconds, no stack: it starts the collector binary with [failures.yaml](bridge/failures.yaml), a tap, and Chromium for the cases a browser decides. It covers `upstream: none` (CORS, remote config as JSON and as a script, replay), unknown tokens with and without `passthrough_upstream`, bodies over the limits and a gzip bomb, `quota_limited` recordings, and an upstream that answers 500, hangs or is gone.
