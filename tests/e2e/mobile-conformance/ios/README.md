# Mobile conformance on iOS

Two golden apps on [`sdk/ios`](../../../../sdk/ios/README.md), `GoldenUIKit` and `GoldenSwiftUI`, built in Release with dead code stripped, and the driver that takes them through every scenario on a simulator. The scenarios, the proxy and the checks are the shared ones of the folder above.

```bash
eval "$(deploy/envs/ouo-env env <env>)"
UDID=$(xcrun simctl create ouo-conformance "iPhone 18 Pro") && xcrun simctl boot "$UDID"
node tests/e2e/mobile-conformance/ios/run.mjs --udid "$UDID" --build --ui uikit
node tests/e2e/mobile-conformance/ios/run.mjs --udid "$UDID" --ui swiftui
```

`--build` needs `xcodegen`. A run takes about five minutes. `--only journey,crash` runs some scenarios, `--check C2.1` some checks.

- The journey's touches are real: an XCUITest runner makes them (`UITests/`). The rest is `simctl`; the kill is a `SIGKILL`.
- C8.2 is measured, not claimed: `masks.swift` draws the first frames Muninn stored and looks at the pixels where the app says it showed the text, the input, the image and the web view.
