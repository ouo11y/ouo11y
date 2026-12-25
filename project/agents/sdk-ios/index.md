# sdk-ios

The native iOS SDK (Swift, with Objective-C access) in `sdk/ios`, and the iOS driver of the shared conformance suite.

- Owns: `sdk/ios/`, `tests/e2e/mobile-conformance/ios/`, `docs/adr/0034-ios-sdk.md`, `project/kb/client-sdk-ios/`. The published mirror `ouo11y-ios` is written by `release-ios.yml` only.
- `@ouo11y/react-native` compiles everything in `sdk/ios/Sources` but `OuoSDK`, and Flutter uses `OuoCrash`, `OuoVitals` and `OuoReplay`: a change there is a change to them.

| File | Content |
|---|---|
| [tracker.md](tracker.md) | What is verified and how, what is open, the commands |
| [reports/ios-sdk.html](reports/ios-sdk.html) | Feature by feature, conformance, overhead, soak, safety |
| [measure/](measure/index.md) | The harnesses: overhead, soak, coexistence, masking read by OCR |
| [summaries/](summaries/index.md) | Dated run summaries |
