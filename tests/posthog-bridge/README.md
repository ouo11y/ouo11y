# PostHog SDK captures

Drives the real PostHog SDKs through one scripted journey per platform and records every request they send. The recordings are the golden fixtures of the PostHog bridge ([spec](../../docs/specs/posthog-bridge.md), [fixtures](../../collector/receiver/ouoposthogreceiver/testdata/golden/README.md)); what they showed is in the kb ([web](../../project/kb/vendor-internals/posthog/web-sdk/observed-capture.md), [mobile](../../project/kb/vendor-internals/posthog/mobile-sdks/observed-capture.md)).

Nothing talks to PostHog. Each app's host is [posthogtap](../../collector/tools/posthogtap/main.go) in `-sink` mode, a fake PostHog that answers as the real one does and writes `<NNNNNN>/{request.json,body.bin,response.json}` per request.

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

## Through a bridge

Start the bridge and a tap behind it, then set `PH_HOST=http://127.0.0.1:<bridge port>` for any of the three commands: the apps use it as their host and the scripts start no tap of their own.
