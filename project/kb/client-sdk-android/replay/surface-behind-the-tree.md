# The surface can be behind the view tree

Found on 2026-12-25 by the review of PR 254: text removed from a screen with a spinner was readable in replay.

- `OnDrawListener` having run, and `isDirty` and `isLayoutRequested` being false, say that the main thread is done. They do not say that the frame is on the surface, and `PixelCopy` reads the surface.
- Likely cause (from the platform's behaviour, not traced in its source): an animation that runs on the RenderThread (an indeterminate `ProgressBar`) is drawn without the app. When that happened for a vsync already, the app's frame of the same vsync is skipped and drawn at a later one.
- A walk of the tree before the copy and one after it cannot notice: both see the new tree.
- `ViewTreeObserver.registerFrameCommitCallback` (Android 10) tells when a frame is on the surface. It is for the **next** draw: register it before `invalidate()`, not in the draw listener. It runs on another thread.
- Do not count frames instead: a copy 3 frames after the draw was still old once in 43. The callback was right in 160 of 160, and came 192 of 192 times, median 51 to 96 ms, up to 525 ms on a loaded Mac. When it does not come in time, drop the frame.
- Android 8 and 9 have no callback. `Window.OnFrameMetricsAvailableListener` reports drawn frames: one whose `INTENDED_VSYNC_TIMESTAMP` is after the end of our draw has our tree. Reports of older frames still arrive after it, so compare the time.
- Before Android 8 we draw the tree into the bitmap in software, so there is no surface to be behind.
- Each window has a surface and a commit of its own.
- To provoke it: a `ProgressBar`, a change made 0 to 24 ms late in a frame callback, and a copy right after the draw (`LeavingTextTest`).
