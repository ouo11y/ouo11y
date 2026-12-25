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
- **Check it with OCR, not with class names.** `project/agents/sdk-ios/measure/masking/run.sh` opens eleven screens of controls whose every word is "secret …", still and in motion, takes the frames the recorder would, and reads them with Vision. 2026-12-25: 36 masked frames, 0 readable lines; the raw ones have 266. Run it on every new major iOS SDK.
- To see what is on a screen, insert a small dylib that prints the layer tree (`SIMCTL_CHILD_DYLD_INSERT_LIBRARIES`).

## The same hole in UIKit

Found by the review of the pull request: three kinds of content that are in no text or image view.

- An image set as `contents`, on a layer of its own or on a plain view's. Masked as an image. One with a `contentsCenter` is stretched decoration and is not: React Native draws every border with a radius that way, and masking it would paint whole cards black.
- `snapshotView(afterScreenUpdates:)` returns a `_UIReplicantView`: a picture of anything, text too. Masked while any rule is on.
- `other.layer` added as a sublayer without `other`. The walk goes by views, so it is reached from the layer and treated by its view's class, subviews included. `subviews` lists such a view too, but its `superview` is nil and `convert(_:to: nil)` gives a place it is not at: the walk skips it there, or the mask lands in the corner of the screen and the text stays readable.

What an app draws itself (`draw(_:)`, `draw(in:)`) is not masked, as in Sentry: nothing says whether it is text. The README tells the app to mask such a view.

## SwiftUI animates in the render tree only

Found by the review and by OCR, iOS 27.0. For some animations SwiftUI leaves the model layer alone and changes the presentation: `animationKeys()` is empty, and only `layer.presentation()` knows what the screen shows. Which ones depends on the curve and on how the change is made, so test with the real thing: a linear one-shot fade updated the model, a timer-driven ease did not.

| What moves | Model | Before the fix |
|---|---|---|
| `.offset(y:)` with `.animation`, `matchedGeometryEffect`, `.transition(.move)` | the end position | mask painted at the end position, text readable on its way |
| `.transition(.opacity)`, fading in | opacity 0.003 until the end | taken for invisible: no mask up to full opacity |

- `ViewTreeBuilder.displaced`: a layer whose presentation is elsewhere (0.5 point, or another transform) is moving, and a masked one drops the frame. Painting at the presentation's place instead still left frames readable.
- A SwiftUI drawing with any opacity above 0, in the model or on the screen, is masked.
- The cost: masked text that never stops moving gives no frames while it is on the screen. In the gallery 20 to 22 of 24 frames are dropped for text that moves 0.4 s of every 0.5 s.
