# Recording synthetic replays for a static demo

Learned 2026-12-05 building `examples/demo-dashboard` (`scripts/record.mjs`).

**What works.** Playwright opens a local HTML app, `page.addInitScript` injects rrweb's UMD build (`rrweb/dist/rrweb.umd.cjs`, found from `require.resolve('rrweb')`: the package's `exports` do not list the UMD path) and starts `rrweb.record` on `DOMContentLoaded`. The script drives the app with `page.mouse` (moves with `steps` so the replay shows a cursor trail) and writes Sentry-shaped custom events with `rrweb.record.addCustomEvent`: tag `breadcrumb` with `{ category, message, level, data, timestamp }` (epoch seconds) and tag `performanceSpan` with `{ op: 'resource.fetch', description: url, startTimestamp, endTimestamp, data: { method, statusCode } }`. `@ouo11y/kit`'s `recordedActivity` reads them as from a real Sentry recording: steps, calls, console, and `activityMarks` for the scrubber. Play them with `RrwebPlayer` and `RrwebFeed.of(events)`; no manifest or chunks needed.

**Trap 1: infinite iframes.** rrweb creates a hidden iframe of its own (for untouched prototypes). An init script runs in every frame, so the iframe loads rrweb, records, makes another iframe, and so on: `Maximum call stack size exceeded` and the page never fires `load` (`page.goto` times out). Wrap the injected code in `if (window === window.top) { … }`.

**Trap 2: canvas.** Strokes drawn on a `<canvas>` are not in the replay unless recorded with `recordCanvas` and replayed with the replayer's canvas option, which the kit's player does not set. Draw a signature pad as SVG `<path>` elements instead: they are DOM mutations and replay everywhere.

**Trap 3: `data/` is ignored.** The repository's root `.gitignore` has `data/` (for local stack volumes), which silently drops any source folder named `data`. The demo keeps its generated data in `src/synthetic/`.

**Times.** Recordings carry the wall clock of the recording run. The demo shifts every event (and the seconds inside custom-event payloads) so the recording starts with its session, which is relative to page load; the data always looks fresh.

**Types.** The kit is typed against `@types/react` 19; an app on `@types/react` 18 gets "cannot be used as a JSX component" on the kit's `forwardRef` players. Use 19 types (React 18 runtime is fine).
