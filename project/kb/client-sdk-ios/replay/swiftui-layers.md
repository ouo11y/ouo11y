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
- **Check it with OCR, not with class names.** `project/agents/sdk-ios/measure/masking/run.sh` opens eleven screens of controls whose every word is "secret …", still and in motion, takes the frames the recorder would, and reads them with Vision. It prints how many lines it could read after masking: it must be 0.
- To see what is on a screen, insert a small dylib that prints the layer tree (`SIMCTL_CHILD_DYLD_INSERT_LIBRARIES`).

## The same hole in UIKit

Found by the review of the pull request: three kinds of content that are in no text or image view.

- An image set as `contents`, on a layer of its own or on a plain view's. Masked as an image. One with a `contentsCenter` is stretched decoration and is not: React Native draws every border with a radius that way, and masking it would paint whole cards black.
- `snapshotView(afterScreenUpdates:)` returns a `_UIReplicantView`: a picture of anything, text too. Masked while any rule is on.
- `other.layer` added as a sublayer without `other`. The walk goes by views, so it is reached from the layer and treated by its view's class, subviews included. `subviews` lists such a view too, but its `superview` is nil and `convert(_:to: nil)` gives a place it is not at: the walk skips it there, or the mask lands in the corner of the screen and the text stays readable.

What an app draws itself (`draw(_:)`, `draw(in:)`) is not masked, as in Sentry: nothing says whether it is text. The README tells the app to mask such a view.

## SwiftUI moves layers without saying so

Found by the review, by OCR, and by CI on iOS 26.4, which this Mac does not have. `animationKeys()` is empty in both cases:

| | Model | Presentation | What gives it away |
|---|---|---|---|
| iOS 27.0: `.offset`, `matchedGeometryEffect`, `.transition(.move)` | the end position | where it is on the screen | the two differ (`displaced`) |
| iOS 27.0: `.transition(.opacity)`, fading in | opacity 0.003 until the end | the real opacity | the higher of the two counts, and any opacity above 0 is masked |
| iOS 26.4: `.offset` | changes on every frame | equal to the model | it was elsewhere a moment ago (`LayerMotion`) |

In the last case the mask follows the model, and the render lags it by a frame. A programmatic scroll does the same.

- `LayerMotion` samples the scroll views and the SwiftUI layers a walk met once per run loop pass. A SwiftUI layer that shifted more than 4 points within 0.1 s is moving, and masked content in it drops the frame. The 4 points are for a clock whose digits change width.
- A SwiftUI layer met for the first time may be in the middle of a move: the pacer looks again after 0.25 s.
- Which form SwiftUI picks also depends on the curve and on how the change is made: a linear one-shot fade updated the model on iOS 27 too. Test with the real thing.
- The cost: masked text that never stops moving gives no frames while it is on the screen. In the gallery, text that moves 0.4 s of every 0.5 s loses 21 to 24 of 24 frames.
- CI reads the gallery with OCR on the runner's iOS, so the next iOS is checked when the runner gets it.
