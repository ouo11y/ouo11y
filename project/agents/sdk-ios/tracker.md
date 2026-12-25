# Tracker: sdk-ios

| Step | State | Verified by |
|---|---|---|
| ADR-0034 | written | measurements in the ADR |
| Core: sessions, sampling, consent, pipeline, outbox | done | `OuoSDKTests` |
| Hooks: errors, crashes, hangs, vitals, screens, taps, `URLSession` | done | `OuoSDKTests`, `OuoCrashTests`, `OuoVitalsTests`; C1 to C11 |
| Replay: OTLP only, survives a crash, SwiftUI layers masked | done | `OuoReplayCoreTests`, `OuoReplayUIKitTests`, C8, OCR |
| Host safety: faults, sanitizers, coexistence, leaks | done | [report](reports/ios-sdk.html) |
| Conformance against an env | done, by hand | UIKit and SwiftUI, 21 of 21 each, iOS 27.0 simulator; CI is open (N101) |
| Overhead against a build without the SDK, soak | done on a simulator | [report](reports/ios-sdk.html); no phone (N51) |
| Release 0.4.0 | open | the founder's (N107) |

## Commands

```bash
cd sdk/ios
sh test.sh                                   # macOS, every bundle but the UIKit one
sh test.sh --uikit "$UDID"                   # masking tests on a simulator
sh test.sh --swift6                          # an app in Swift 6 language mode compiles against it
swift build --build-tests --sanitize=thread --scratch-path .build/san-thread
# Its quarantine holds freed memory and its handlers take SIGSEGV, which two tests are about: hence the options.
ASAN_OPTIONS=quarantine_size_mb=1:handle_segv=0:handle_sigbus=0 swift test --sanitize=address --scratch-path .build/san-address
M=../../project/agents/sdk-ios/measure
$M/masking/run.sh "$PWD/.build/masking" build && $M/masking/run.sh "$PWD/.build/masking" "$UDID" /tmp/masking
$M/coexist/run.sh "$PWD/.build/coexist" build && $M/coexist/run.sh "$PWD/.build/coexist" "$UDID"
$M/build.sh "$PWD/.build/bench" && python3 $M/run.py "$UDID" "$PWD/.build/bench" overhead.json && python3 $M/soak.py "$UDID" "$PWD/.build/bench" soak.json
node ../../tests/e2e/mobile-conformance/ios/run.mjs --udid "$UDID" --build --ui uikit   # needs an ouo-env
```
