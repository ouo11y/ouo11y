# Views Android draws where the layout does not have them

A mask follows a view's box. These are drawn somewhere else, or drawn although they left the tree (`ViewWalker`, `MovedViewsTest`):

| What | How to see it | What we do |
|---|---|---|
| A running `View.animation` (a fragment's `slide_in`), also on a view that is already `GONE` | `view.animation != null`, not only alpha. Do not call `getTransformation`: it moves the animation on | cover the area its parent can draw in, if anything in it is masked |
| A removed child that animates out (`mDisappearingChildren`, `startViewTransition`) | seen in an earlier walk, still `isAttachedToWindow`, in no parent's list, and has an animation or still names its parent | the same |
| A view moved into a `ViewOverlay` | seen in an earlier walk, attached, its parent chain ends in no `ViewRootImpl`. One that was there before the first walk cannot be found: `View.mOverlay` and `ViewOverlay.mOverlayViewGroup` are `max-target-o`, denied since Android 9 | the same |
| Stretch overscroll (Android 12) | a scroll container at one end, a finger on the window, or one in the last 5 s (a finger that holds still sends no events) | widen the masks by 3.5 % of the container; `EdgeEffect` moves a point by 3.2 % at most |
| Items a lazy list fades out (`animateItem`) | `LazyLayoutItemAnimator.disappearingItems` by reflection; unreadable counts as yes | cover the list while there are any |
| A transition's bitmap or drawable of a view | not visible from outside | documented; `hideScreen()` |

- A `ListView`'s recycled rows have no parent and stay attached to the window. They are not drawn: "attached and in no parent" alone covers the list for good after a scroll.
- `NumberPicker`, the calendar and clock pickers, `KeyboardView` and `GestureOverlayView` draw text or strokes without a `TextView`. A Material `Chip` is a `TextView` whose text a drawable lays out: its line boxes are wrong.
- Whether a class draws by itself: `declaredMethods` up to the first Android library class. The names of `androidx` views must survive R8 for that (`consumer-rules.pro`).
