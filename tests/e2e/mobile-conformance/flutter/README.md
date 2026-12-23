# Mobile conformance: Flutter

The golden app of `ouo11y_flutter` and its driver, for the shared contract and checker in the folder above.

- `app/`: the golden app, `lib/` only. `run.mjs --build` makes its platform folders with `flutter create`, so they fit the Flutter in use.
- `ui-tests/`: the touches of the `journey` scenario on iOS (XCUITest). On Android `adb input` makes them.
- `run.mjs`: builds, runs the scenarios, looks for unmasked colours in the recorded pictures, calls the checker.

```bash
deploy/envs/ouo-env up <env>
eval "$(deploy/envs/ouo-env env <env>)"
node tests/e2e/mobile-conformance/flutter/run.mjs --platform ios --device <udid> --build
node tests/e2e/mobile-conformance/flutter/run.mjs --platform android --device emulator-5554 --build
```

Needs Flutter, Node 24, Go 1.26, Xcode with `xcodegen`, or an emulator that allows `adb root` (a `google_apis` image). Use your own simulator and emulator. `--shared <dir>` points at the checker when it is somewhere else.

iOS runs a debug build: Flutter has no other kind for a simulator. Android runs a release build, obfuscated and shrunk by R8.
