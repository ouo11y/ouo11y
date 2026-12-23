# Masking a Flutter replay from the widget tree

Code: `sdk/flutter/lib/src/replay/`. Tests: `test/replay_masks_test.dart` paints everything secret pure red and counts reddish pixels after masking.

**Picture and masks are one step.** `SchedulerBinding.addPersistentFrameCallback`, added after the binding's own, runs after paint and before every post-frame callback. Walking the elements and calling `RenderRepaintBoundary.toImage` there, with no `await` between, reads one layer tree. A persistent callback cannot be removed, so there is one for the process.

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
