# 2026-11-30 `@ouo11y/kit`: seekable players with one control bar, rrweb read as it arrives

Branch `feat/kit-seek-players`, cut from `origin/main` at `8ec567d`.

## Why

A client plugin built on the kit had to write its own players around it: `VideoPlayer` could not be seeked from outside, so a timeline beside it (errors, taps, network calls) could not move it, and `rrweb-player` waited for every chunk before the first frame, sized by width only and has a white controller that cannot be dragged. Those players are generic; they move into the kit so the next client does not rewrite them.

## What was done

- **`Controls`** (new, exported): play, 10 s back and forward, a scrubber that can be clicked or dragged (preview while dragging, seek on release, stops at what has loaded), marks on it by kind, the time, speeds 1/2/4/8, optional skip idle and full screen; keys on the window (Space/K, arrows 5 s, Shift 30 s, J/L 10 s), not while typing.
- **`loadRrweb` and `RrwebFeed`** (new, `rrweb.ts`): an `rrweb/2` stream's playable runs read 8 chunks at a time, handed to a feed in order as they arrive (a line cut across chunks is carried over; an event that goes back in time is held to the end); recorded form fields defused against autofill and password managers; root-relative asset URLs pointed at the recorded origin.
- **`RrwebPlayer`** (replaced): rrweb's `Replayer` from `@rrweb/replay` with `Controls`, fed by an `RrwebFeed`, starts on the first full snapshot and adds the rest as it arrives; scaled to fit its box in width and height. `rrweb-player` (Svelte) is no longer a dependency. Breaking: the prop is `feed` (`RrwebFeed.of(events)` for a whole recording), not `events`.
- **`VideoPlayer`**: its own controls replaced by `Controls`, a ref that seeks to an epoch ms, `marks`, fit to its box; the clock, prefetch, skip and CSP logic is unchanged. `timelineOffset` exported.
- **`ReplayPlayer`**: forwards the ref (`SeekHandle.seek(epochMs)`) to whichever player it mounts; new props `marks` and `onEvents` (the rrweb events as they arrive, for an activity list beside it); a progress bar until the first page is in. `onTime` gets a second argument, the epoch ms.
- **Styles**: one stylesheet added to the page once; every colour a `--ouo-player-*` custom property with a fallback from `currentColor`, so it reads in light and dark pages unthemed.
- README rewritten for the new surface; ADR-0025's `@ouo11y/kit` row names `@rrweb/replay` instead of `rrweb-player`. `CHANGELOG.md` untouched: release-please writes it from the `feat(kit)!` commit.

## Verified, and how

- `npm test -w libs/ouo-kit`: 7 files, 49 tests (new: `Controls` 5, `RrwebPlayer` 4 with a stand-in `Replayer`, `rrweb.ts` 6, `VideoPlayer` 3 more, `ReplayPlayer` 2 more; the existing `VideoPlayer` tests now drive the shared scrubber).
- `npm run typecheck -w libs/ouo-kit`, `npm run build -w libs/ouo-kit`, `npm pack --dry-run -w libs/ouo-kit`: clean; the bundle imports only `react` and `@rrweb/replay`.
- In a browser (Chromium, the desktop app's pane): a synthetic 40 s `rrweb/2` recording in three chunks, the last held back 4 s, in a light and a dark host page: play started on the first page with the scrubber at full length and "loading 25 %", the rest arrived, the replayed fields were read-only `text` with `rr-` names, the image pointed at the recorded origin, a click on the scrubber moved to 0:20 and `onTime` reported the epoch. Two Sentry iOS fixture segments wrapped as `ouo-video/1` with a sequence gap: 0:11 total, `seek(epoch)` landed in the second segment at 2 s, play and the touch overlay worked.
- A client Grafana plugin built against this package (packed tarball): its own players removed, typecheck, lint, 126 Jest tests and the webpack build pass.
- Not verified: WebKit and Firefox for the new rrweb player (the video clock logic is unchanged from the reviewed version).

## Dependencies

`@rrweb/replay` `^2.1.7` replaces `rrweb-player` `2.1.7` (it was already installed under it). A caret, so a host that has its own `@rrweb/replay` 2.x shares one copy.

## Next

- Review by a second session, then merge; release as `kit` 0.3.0 (breaking under 0.x: `RrwebPlayer`'s prop).
