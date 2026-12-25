# Datadog SDK captures and bridge tests

Drives the real Datadog SDKs through one scripted journey per platform and records every request they send. The recordings are the golden fixtures of the Datadog bridge ([spec](../../docs/specs/datadog-bridge.md), [fixtures](../../collector/receiver/ouodatadogreceiver/testdata/golden/README.md)); what they showed is in the [kb](../../project/kb/vendor-internals/datadog/bridge/index.md). The same journeys run through a bridge, end to end.

Nothing is sent to Datadog's intake: each app's endpoint is [datadogtap](../../collector/tools/datadogtap/main.go) in `-sink` mode, a fake intake that answers `202` and writes `<NNNNNN>/{request.json,body.bin,response.json}` per request. The mobile SDKs still ask Datadog's NTP pool for the time. **No real Datadog was tested.**

## Run

```bash
npm ci                 # once
npm run web            # Chromium, Firefox, WebKit: about 2 minutes
npm run ios            # one simulator
npm run android        # one emulator
```

`ONLY=crash npm run android` (or `ios`) captures one scenario. Each command is unattended and writes `captures/<sdk>-<version>/<scenario>/` (not committed).

| Platform | Needs | SDKs |
|---|---|---|
| Web | `npx playwright install chromium firefox webkit` | browser-rum and browser-logs 7.22.0 (pinned in `package.json`) |
| iOS | Xcode, `xcodegen` | dd-sdk-ios 3.24.0 |
| Android | JDK 17, an SDK in `ANDROID_HOME` with the emulator, the NDK and `system-images;android-35;google_apis;arm64-v8a` (or `ANDROID_IMAGE`) | dd-sdk-android 3.18.0 |

The simulator and the emulator are created by the script and deleted when it ends; nothing else on the machine is touched.

## Scenarios

| Scenario | What it shows |
|---|---|
| `journey-<browser>` (web) | page views, a route change, clicks, rage and dead clicks, typed text, web vitals, console, errors, requests with trace headers, custom actions, a user, the end of a session and the next one, exit beacons, replay |
| `retry-500`, `offline` (web) | the intake answers 500, or the browser is offline, for a while |
| `upstream-down` (web, only through a bridge) | the intake cannot be reached for a while |
| `compressed` (web) | deflated bodies, partial view updates, and `proxy` as a function |
| `replay-unmasked` (web), `journey-unmasked` (mobile) | recordings without masking |
| `journey` (mobile) | screens, taps, scrolling, typed text, a user, errors, requests, spans, logs, custom actions, a hang, background and foreground, replay |
| `crash` (mobile) | a crash and the next launch, which reports it. iOS: a Swift trap, then an `NSException` |
| `hang-fatal` (iOS), `anr`, `crash-ndk` (Android) | the app is killed while it hangs; a crash in native code |
| `retry-500`, `stop-session` (mobile) | the first answers are 500; `stopSession()` |

`node scripts/decode.mjs captures/ios-3.24.0/crash` prints a capture, one line per event.

## Update the fixtures

`npm run fixtures` copies `captures/` over the golden fixtures, replaces the macOS user name in iOS crash paths, and fails if the user name, host name or time zone of this machine is left anywhere, compressed parts included. `translated.txt` in each folder goes with them: `go test -run TestGolden -update .` in the receiver's folder, and read its diff.

## Through a bridge

SDK, tap, bridge, tap (the fake intake). The first tap records what the SDK sent, the second what Datadog got; `verify` compares the two, and the second with Loki, Tempo, Muninn and `libs/ouo-go`. Start the bridge on an [env](../../deploy/envs/README.md) with the second tap as its upstream:

```bash
OUO_DATADOG_UPSTREAM=http://host.docker.internal:4600 ../../deploy/envs/ouo-env up
```

```bash
eval "$(../../deploy/envs/ouo-env env "$(../../deploy/envs/ouo-env slug)")" && export BRIDGE_URL=$OUO_DATADOG_URL TAP_PORT=4600
```

```bash
npm run web       # about 8 minutes: one upstream, so one scenario at a time
```

```bash
npm run ios       # and npm run android: one after the other
```

```bash
npm run verify    # prints a line per check, exits 1 when one fails, writes captures/verify.json
```

`npm run verify -- captures ios-3.24.0` checks one platform, or one scenario of it. A view that never said it ended is reported after `view_idle` (10 minutes); until then `verify` lists it as waiting. What is checked, and how, is at the top of [verify.mjs](bridge/verify.mjs): the expected records are worked out from the captures, not by the receiver.

## Failure cases

```bash
(cd ../../collector && builder --config builder.yaml) && npm run failures
```

About 45 seconds, no stack: it starts the collector binary with [failures.yaml](bridge/failures.yaml), a tap, and Chromium for what a browser decides. It covers `upstream: none`, unknown tokens with and without `passthrough_upstream`, attempts to use the bridge as an open proxy, two projects, bodies over the limits, a gzip bomb, garbage, and an intake that answers 429 or 500, hangs, or is gone.
