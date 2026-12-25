# SwiftUI draws in layers without a view

Measured 2026-12-25, iOS 27.0 simulator, Xcode with the iOS 27 SDK.

Up to iOS 18 SwiftUI put a text in a view (`SwiftUI.CGDrawingView`) and an image in another (`SwiftUI._UIGraphicsView`). An app **built with** the SDK of iOS 26 or later gets bare `CALayer`s in the hosting view's layer instead. A masker that walks `UIView.subviews` does not see them, and the replay shows them in clear. The golden SwiftUI app did (check C8.2): "Card ending 4242" was readable in the stored frame. `UITextField` and `WKWebView` were still masked, because those are views.

| Content | Layer class | Delegate |
|---|---|---|
| Text | `_TtC7SwiftUIP33_…CGDrawingLayer` | `_SwiftUILayerDelegate` |
| Image, SF Symbol | `SwiftUI.ImageLayer` | `_SwiftUILayerDelegate` |
| A colour, a button's capsule | `CALayer` without `contents` | `_SwiftUILayerDelegate` |

- `ViewTreeBuilder.drawing` walks the layers no view owns. `CGDrawingLayer` is text; any other SwiftUI layer with contents, or of a class of its own, is an image. An unknown drawing is masked, a plain colour is not.
- `@ouo11y/react-native` compiles the same file: SwiftUI inside a React Native app (Expo UI, a native module) had the same leak in 0.4.0.
- **Check it with OCR, not with class names.** `project/agents/sdk-ios/measure/masking/run.sh` opens six screens of controls whose every word is "secret …", still and in motion, takes the frames the recorder would, and reads them with Vision. 2026-12-25: 36 masked frames, 0 readable lines; the raw ones have 266. Run it on every new major iOS SDK.
- To see what is on a screen, insert a small dylib that prints the layer tree (`SIMCTL_CHILD_DYLD_INSERT_LIBRARIES`).
