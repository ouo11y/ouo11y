# Masking a Flutter replay from the widget tree

Code: `sdk/flutter/lib/src/replay/`. Tests: `test/replay_masks_test.dart` paints everything secret pure red and counts reddish pixels after masking.

**Masks are found while the painted layers go into the frame; the picture follows from the same layers.** Doing both in one step after the frame (a persistent frame callback) is not enough: a `dispose` and older persistent callbacks run after the paint and before it. A `FadeTransition` set to 0 or a `jumpTo` there changes what the element tree says, while the layers still show the old screen; the masked text was readable for one picture. What works:

- A `RenderRepaintBoundary` whose layer (`updateCompositedLayer`) has `alwaysNeedsAddToScene`: its `addToScene` runs right after the paint, in every frame, and the layers below stay retained. Override `markNeedsAddToScene` with nothing: moving such a layer calls it, and it asserts (debug only).
- `addToScene` also runs for a screenshot of any layer above (`toImage`, other SDKs). Outside of `SchedulerPhase.persistentCallbacks` ignore it; inside, add its masks to the first ones.
- Do not flush layout and paint before the walk instead: it closes the leak but changes what the app draws. `debugNeedsPaint` is always false in release builds, so it cannot be used to skip such a frame.

The picture is taken in `SchedulerBinding.addPersistentFrameCallback`. Such a callback cannot be removed, so there is one for the process.

**Walk elements, judge render objects.** `RenderParagraph`, `RenderEditable`, `RenderImage` and `TextureBox` cover every widget library. Widgets matter only for `OuoMask`, `SnapshotWidget`, `ImageFiltered` and `Ink`.

**In doubt, black.** A leaf render object of an unknown class is masked. A `CustomPainter` is run once on a canvas that draws nothing and notes text, images and unknown calls.

**No picture** when a mask cannot be placed: a cached snapshot (the zoom transition of Android before 3.35 and of Fuchsia still), a filter that moves pixels, perspective behind the eye.

What made the whole screen black although nothing leaked. A masking test must also check that something is left:

| Cause | Fix |
|---|---|
| The "DEBUG" banner is a full-screen `CustomPaint` that draws text | exempt exactly `BannerPainter` with the message `DEBUG` |
| The edge shadow of the iOS page transition is a `Decoration` that throws without a text direction, so the probe called it unknown | probe with the render object's own `ImageConfiguration` |
| Lines of text behind a dialog | cut the part under an opaque `RenderPhysicalShape` of a later overlay entry out of the mask |

**Overlay entries** paint in order, so a cover hides only what is in an earlier entry. The children of an `OverlayPortal` paint in the overlay, not where their element is: never treat them as covered.

**Limit.** A render object with children that also draws text by itself looks like any layout widget.
