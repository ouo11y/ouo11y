# sdk-flutter tracker

Checklist rows: N111 (this SDK), N94 (user and session attributes), N101 (conformance checker, owned by the Kotlin work).

## Commands

```bash
cd sdk/flutter
dart run tool/sync_native.dart          # copies sdk/ios and sdk/android; --check in CI
flutter analyze && flutter test
swift test --package-path ios/unit_tests
# compiles where the SDK does nothing, in a copy of example/:
flutter create --platforms web . && flutter build web
```

Device runs need an own simulator or emulator and an `ouo-env`:

```bash
eval "$(deploy/envs/ouo-env env <env>)"
node tests/e2e/mobile-conformance/flutter/run.mjs --platform ios|android --device <id> --build
W=$(mktemp -d); B=project/agents/sdk-flutter/measure
node $B/bench.mjs --build --work $W && node $B/bench.mjs --device emulator-5554 --work $W
node $B/coexist.mjs --build --work $W && node $B/coexist.mjs --device emulator-5554 --work $W
```
