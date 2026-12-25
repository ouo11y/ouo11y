# client-sdk-ios

How `sdk/ios` (`OuoSDK`, `OuoReplay`, `OuoCrash`, `OuoVitals`) is built and tested ([ADR-0034](../../../docs/adr/0034-ios-sdk.md)).

| Folder | What |
|---|---|
| [platform/](platform/index.md) | What iOS and Swift do that the SDK has to work around |
| [replay/](replay/index.md) | Masking SwiftUI, and a replay that survives a crash |
| [testing/](testing/index.md) | Running the suite in parallel, with sanitizers, and on a simulator |
