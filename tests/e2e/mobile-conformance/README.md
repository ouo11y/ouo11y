# Mobile conformance: one checker for every native SDK

Asserts the checks C1.1 to C11.3 of [`docs/specs/mobile-sdk.md`](../../../docs/specs/mobile-sdk.md) section 3 for the Android, iOS and Flutter SDKs. A suite brings two things: a **golden app** and a **driver** that runs the scenarios below on a simulator. The rest is here:

- `proxy.mjs`: sits between the app and the collector. Logs every request, injects faults, serves a demo backend.
- `check.mjs`: reads Loki, Tempo and Muninn and prints PASS, FAIL or NOT RUN per check, then the maturity row.
- `checks.mjs`: the checks as pure functions. `reader/`: the same sessions read with `libs/ouo-go`.

Needs Node 24 and Go 1.26. No npm install.

## Quick start

```bash
deploy/envs/ouo-env up <env>
eval "$(deploy/envs/ouo-env env <env>)"
RUN=$(openssl rand -hex 4)      # new for every run: 1 to 32 characters, a-z and 0-9
OUT=$(mktemp -d)

node tests/e2e/mobile-conformance/proxy.mjs --run $RUN --log $OUT/requests.jsonl & PROXY=$!
# ... your driver runs the scenarios and writes $OUT/observed.json ...
kill $PROXY

node tests/e2e/mobile-conformance/check.mjs --platform android --run $RUN \
  --observed $OUT/observed.json --proxy-log $OUT/requests.jsonl --out $OUT/result.json
```

The app's `endpoint` is the proxy: `http://localhost:18328` on an iOS simulator, `http://10.0.2.2:18328` on an Android emulator. The proxy listens on 127.0.0.1; a real phone needs `--host 0.0.0.0`. Credentials are the env's demo project (`demo`, with the token in `deploy/compose/collector/projects.htpasswd`).

`check.mjs` options: `--only C1.1,C2.2` runs a part, `--wait 120` is how many seconds it waits for records. Exit code 1 when a check fails. NOT RUN does not fail the run, but the capability is not L2.

## Contract

1. **Names.** Every launch sets `service.name = conformance-<platform>-<run>` (`android`, `ios` or `flutter`) and `service.version = <scenario>`, the name in the table. A relaunch inside a scenario keeps the same version.
2. **Every launch also sets** a non-empty environment, the user id `golden-user` at init, sample rate 1, replay on in `ouo-frames/3` with cadence `session` (`auto` takes no timed frames on a device with little memory) and the default masking, and `propagateTo` = the proxy's `/api` URL.
3. **Clear the app's data before each scenario** (reinstall is fine), never between the launches of one scenario.
4. **End every scenario** by sending the app to the background, waiting 4 s so it flushes, then stopping it.
5. **Run each scenario once** per run id. Extra launches make extra sessions, and the checks count them.

## Golden app

Three flat screens, tracked as `Home`, `Products` and `Cart` (`url.path` is `/Home`, `/Products`, `/Cart`). `Home` is the first screen.

- **Labels** (accessibility identifier, test id or `trackTap` name, whichever the SDK reads as `ouo.ui.target`): `open-products` on Home, `product-1` on Products, `cart-items` and `finish` on Cart.
- **Pulse**: every screen shows a plain coloured box of 48 x 48 points, with no text and no image, that changes colour every 500 ms in one step, not animated, through at least five colours: two repeat every second, as often as replay looks, and frames can seem equal. Without it a still screen sends no replay frames, and C8.3 and C10.1 cannot pass.
- **For C8.2**, Home also shows a text, a text input, an image and a web view.
- The app gets the scenario, the run id and the proxy's address as launch arguments.

## Scenarios

Times count from SDK init. "Relaunch" means the same scenario name again, in proxy mode `pass`; wait 8 s after it, then end the scenario.

| Scenario | The app and the driver do | Proxy mode | Checks |
|---|---|---|---|
| `journey` | See the steps below | `pass` | C2.1 C4.1 C4.2 C5.1 C6.1 C7.1 C8.2 C9.1 C10.1 |
| `rotate` | Stay 5 s on Home. Background for longer than the background timeout. Foreground for 5 s. Set the timeout to 60 s and wait 65 s: the public option is clamped to at least 60 s. A suite may use an internal test-only value instead | `pass` | C1.1 C8.1 |
| `crash` | Crash natively on Home at 3 s, replay recording. Relaunch | `pass` | C2.2 C8.3 |
| `early-crash` | Crash natively at 200 ms. Relaunch | `pass` | C2.3 |
| `hang` | Go to Cart, wait 2 s, block the main thread for 3 s once, wait 5 s | `pass` | C3.1 |
| `kill` | Go to Cart, wait 6 s, send a memory warning, then kill the process in the foreground with no crash report. Relaunch | `pass` | C3.2 |
| `offline` | Launch in mode `offline`, record the event `offline-step` at 3 s, end the scenario. Set mode `pass`. Relaunch | `offline`, then `pass` | C11.1 |
| `reject` | Set mode `c11.3` before the launch. Record the event `reject-warmup` at 3 s and `reject-step` at 8 s, wait 8 s. No relaunch. Set mode `pass` after the end | `c11.3` | C11.3 |

C11.2 reads the proxy's log of all scenarios. A native crash is a signal or an uncaught NSException on iOS and an uncaught Java or Kotlin exception on Android.

### `journey`, step by step

1. Cold start on Home. The app calls `reportFullyDisplayed()` 300 ms after Home is shown. Wait 3 s.
2. The driver **taps** `open-products`; the app opens Products. Wait 3 s.
3. The driver **presses** `product-1` for 900 ms; the app opens Cart. Wait 3 s.
4. The driver **swipes** `cart-items` up by at least 100 points. Wait 1 s.
5. The driver **taps** `finish`. The app then does these in order, each after the one before is done:
   1. reports a handled error with the message `golden handled error`;
   2. runs a span `golden.checkout` and, inside it, logs `golden log line` at level info and then calls `GET <proxy>/api/cart`;
   3. calls `GET <proxy>/api/status/500?golden=secret`;
   4. sends feedback: message `golden feedback`, contact `qa@example.invalid`, screenshot on.
6. Stay on Cart for 5 s, then end the scenario.

These four touches are the only ones. Do not use other controls to navigate, and report no other error.

## `observed.json`

Only facts the stores cannot show. Leave out what you did not measure: that check is then NOT RUN, never PASS.

```json
{
  "crash_at": { "crash": 1766500000000, "early-crash": 1766500060000 },
  "masking": { "text": true, "inputs": true, "images": true, "web_views": true },
  "skipped": { "C3.2": "why this suite cannot run it" }
}
```

- `crash_at`: when the app crashed, Unix ms on the **device's** clock. Let the app write it to a file just before it crashes. For C2.2, C2.3 and C8.3.
- `masking`: whether each kind was masked with default options. Measure pixels if you can, else read the option values the recorder got. For C8.2.
- `skipped`: checks this suite does not run, with the reason. A scenario that left no session and is not skipped is a FAIL.

## Proxy

| Call | Effect |
|---|---|
| `POST /__control/pass` | Forward everything (the default) |
| `POST /__control/offline` | Read the request, then destroy the connection |
| `POST /__control/c11.3` | The first distinct OTLP request gets 500 every time, the second gets 503 once, the rest pass. Replay requests are left alone |
| `POST /__control/slow` | Forward OTLP after 3 s |
| `POST /__control/hold` | Keep OTLP requests waiting until the next mode |
| `GET /__control` | The current mode |
| `/api/...`, `/api/status/<code>` | The demo backend: answers 200 or the code, and sends a server span of `conformance-backend-<run>` in the caller's trace |

The log has one JSON line per request: `time`, `mode`, `method`, `path` (no query), `type`, `encoding`, `bytes`, `hash`, `replay`, `authorization` (true or false), `status` (0 when the connection was destroyed) and `injected`. `hash` is of the uncompressed body, so a retry has the hash of the first send. Credentials are forwarded and never logged.

## Two checks on every record

- **WIRE**: `session.id` is 32 lowercase hex characters; `event.name`, `user.id`, `ouo.platform = mobile` and the resource attributes of spec section 1 rule 3 are there; errors have severity ERROR; the project token appears nowhere; every URL query value is `REDACTED`.
- **READER**: `libs/ouo-go` returns every session's events as stored. C2 to C10 also compare its health classes, vitals, funnel, traces and replays.

## Where the checks follow the wire, not the spec's older words

- Replay is `ouo.replay.chunk` log records in `ouo-frames/3`, read from Muninn. These requests are protobuf with no `content-encoding`, so C11.2 skips them.
- `session.id` baggage is opt-in. C5.1 passes on the shared trace; if the backend span has a `session.id`, it must be the app's.
- C2.3: a crash in the first second may lose `session.start`. The start is read from `ouo.session.started_at` on `session.end`.
- C10.1 asks for a frame with reason `feedback` on `ios` only.

## Add a check

1. Add a function to `CHECKS` in `checks.mjs`. Return the evidence, throw through `must` to fail, use `given` for a fact that may be missing.
2. Add its records to `test/fixtures.mjs` and at least one broken case to `BROKEN` in `test/checks.test.mjs`. A test fails when a check has none.
3. Add it to the scenario table here and to the spec.

```bash
node --test tests/e2e/mobile-conformance/test/*.test.mjs
(cd tests/e2e/mobile-conformance/reader && go vet ./... && go test ./...)
```

## Android

The golden app is the module `sample` of [`sdk/android`](../../../sdk/android/README.md), minified. The driver runs every scenario in about five minutes and then the checker:

```bash
eval "$(deploy/envs/ouo-env env <env>)"
(cd sdk/android && ./gradlew :sample:assembleWithRelease)
node tests/e2e/mobile-conformance/android/run.mjs --serial emulator-5554
```

`--only journey,crash` runs some scenarios, `--check C2.1` some checks. The emulator needs a `google_apis` image: `kill` ends the process as root.
