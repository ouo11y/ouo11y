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
- **Check it with OCR, not with class names.** `project/agents/sdk-ios/measure/masking/run.sh` opens screens of controls whose every word is "secret …", still and in motion, takes the frames the recorder would, and reads them with Vision. It prints how many lines it could read after masking: it must be 0.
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
| iOS 26.4: `.offset` | changes on every frame | equal to the model | nothing on the layer: only a second look |

In the last case the mask follows the model, and the render lags it by a frame. A programmatic scroll does the same, and so does content that leaves: see the next section.

- Which form SwiftUI picks also depends on the curve and on how the change is made: a linear one-shot fade updated the model on iOS 27 too. Test with the real thing.
- The cost: masked text that never stops moving gives no frames while it is on the screen.
- CI reads the gallery with OCR on the runner's iOS, so the next iOS is checked when the runner gets it.

## The picture is one pass behind the tree

The recorder looks in a `beforeWaiting` observer after Core Animation's commit, and `drawHierarchy(afterScreenUpdates: false)` still draws what was on the screen before that commit. A label removed or hidden, or a root view controller replaced, in the same pass is **in the picture and not in the tree**: nothing masks it. The review read such text 6 times of 6. A look 17 ms later is already right.

- `MaskAgreement`: a frame is drawn once every pass for 50 ms (three display frames) saw the same views and layers to mask, in the same places. One rule covers removal, hiding, a replaced root, a programmatic scroll and SwiftUI on iOS 26, and it replaced the code that watched scroll views and SwiftUI layers for motion. Android asks the same of its two walks.
- **Compare which layer it is, not only where.** A list scrolled by exactly one row has the same rectangles, of other rows.
- Every pass counts, not only the first and the last: text shown for one pass in between would be missed.
- To test it, a gallery has to take its frames from a run loop observer and make them due in the pass that removes the text. Frames at random moments showed no leak with the rule switched off; timed ones showed 38 readable lines in 360 frames, and 0 with it on.

## A mask layer draws text too

iOS 26 draws `Text(...).foregroundStyle(LinearGradient)` as a gradient layer with the text as its `mask`, and UIKit apps do the same with a label as `view.mask`. Neither is a sublayer, so a walk of sublayers misses it (CI read "secret gradient" on iOS 26.4). A layer whose `mask` holds text or an image is now masked as that kind. A plain shape as a mask is a clip and says nothing.

## A cross-dissolve shows what is gone

`UIView.transition(with:options:.transitionCrossDissolve)` and a bare `CATransition` draw the **old** content of the layer for as long as they run, 0.35 s as a rule. The tree has the new content from the first moment and does not change again, so two looks agree and the text that was hidden is readable (the review: 47 of 84 frames). A visible layer with a `CATransition` gives no frame, whatever is inside it, whatever the rules and overrides are (what was there may have been a password), and also when the layer itself is what gets hidden.

## Text that leaves is already gone

An animated view has its **end** place in the tree from the first moment. A toast, a side menu or a marquee that ends outside the window has no rectangle on the screen, and one whose bounds shrink to nothing has no size (a scale of 0 is not animated), so "what is visible and moves" does not see them, and the text was readable on its way out (the review: 7 of 12 frames). For a masked node with no visible place the walk asks the presentation layers, up to the window, where it is shown. In the window, or within 64 pt of it (the picture is a frame older), drops the frame. Content that moves off the screen far away does not. Only at or below an animated layer: reading the presentation layers of 700 rows outside the window took so long that the time bank left 1 frame of 7 on a scrolling screen (the review). Scrolling moves the model, so the 50 ms at rest cover it.

## The render server is ahead of the main thread

A screen at rest when the look decides can begin to move before `drawHierarchy` has its picture (the review: 2 of 20 frames of a text that goes back and forth, 17 pt beside its mask). A walk right after the render does not see it by itself: the look before the render opened an implicit transaction, and inside one `presentation()` stays as it was at the start, while the picture shows a move 40 ms old (the review: 33 of 998 pictures of a text that leaps three times a second, none caught). `CATransaction.flush()` between the render and the second look ends that transaction: 60 such pictures caught of 1,999, none kept. Core Animation has committed just before our observer, so the flush commits nothing of the app's. Waiting for the next run loop pass, or for 50 ms, catches the same pictures but throws away more. The gallery's page 25 leaps.

## SwiftUI's image view is not always an image

Up to iOS 18, and in an app built with an older SDK, `SwiftUI._UIGraphicsView` also shows a plain `Color`, a gradient or a filled shape. In an app of the iOS 27 SDK its subclass `_UIInheritedView` holds a whole `NavigationStack` with a bottom toolbar. Masked by class name, such a screen is black: 93 to 100 % of it. The layer decides: no contents and a class that only shows a colour, a gradient or glass (`CALayer`, `…GradientLayer`, `…SDFLayer`) is not a picture. An unknown class still is, so masking fails closed. Ordinary screens with all text and images masked are at 7 to 21 % black; the gallery fails above 25 %.

## Which SDK an app is of

iOS picks SwiftUI's drawing by the SDK version **in the binary**, not by the iOS version. SwiftPM of Xcode 27 writes the deployment target there for an executable (`vtool -show-build App/Bench`: `sdk 16.0`), so a harness built with it runs as an old app and never shows the layers without a view. SwiftPM of Xcode 26 writes the real one (`26.5` in CI). Set it, do not assume it: `measure/stamp.sh`. The gallery runs in both forms, on the same iOS. An app target of Xcode and the UIKit tests have the right number by themselves.

## Edges

A fill that ends inside a pixel lets it shine through, so both recorders fill out to whole pixels, and each axis has its own scale (each side of a frame is rounded). Found on Android first.
