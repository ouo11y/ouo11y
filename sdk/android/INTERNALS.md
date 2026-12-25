# Replay and signals internals

How the modules `replay*` and `signals*` work, for whoever changes them. Using the SDK: [README](README.md).

## How a frame is taken

1. The `OnDrawListener`s of the app's windows set a dirty flag. In `session` mode a frame is due at most
   once per `frameInterval` (1 s) and only when a window drew since the last frame: a static
   screen costs no copy, no hash and no bytes. `navigation` mode takes one frame per screen
   (`screenDidChange()`), and `auto` picks it on devices with less than 3.5 GiB of RAM.
2. On the main thread: walk the view tree of every visible window (the activity, and the dialogs,
   sheets, popups and menus over it: `WindowSpy.targets`) into window-pixel boxes and plan the masks,
   then ask `PixelCopy` (Android 8+) to copy each window's surface into an RGB_565 bitmap at the frame size
   (longest side 1000 px). The GPU scales; the main thread only issues the request. Before Android 8,
   or for a root without a `Window`, the tree is drawn in software into the same bitmap.
3. When the copy is done, walk again. **Masking fails closed**: if any mask moved between the two
   walks (a scroll, an animated transform), the frame is dropped and asked for again after the
   settle time. A window that cannot be read or copied is a black rectangle.
4. On the compose thread: paint the masks black, hash the 64 px tiles against the last frame sent,
   then send nothing (unchanged), a full JPEG (first frame of a chunk, a new screen, more than half
   changed) or the changed rectangles as patches (quality 50).
5. The stream closes chunks and the delivery sends them: [below](#replay-over-otlp). At a crash the open
   chunk is closed and stored on the crashing thread, for one second at most.

Masked by default: text (`TextView`, React Native text; one box per laid-out line, so the space
next to a short line stays visible), inputs (`EditText`, whole view, `maskInputs` independent of
`maskText`), images (`ImageView`, React Native images) and web views (`WebView`). A view whose tag
is `"ouo-mask"` (React Native `testID="ouo-mask"`) is masked whole; `"ouo-unmask"` leaves its subtree
alone. Hidden and transparent views are skipped; a subtree deeper than 64 levels is masked whole.

`TextureView` and `SurfaceView` (video, maps, camera previews) are masked whole with the images.

**Compose** draws in one `AndroidComposeView` that a view walk cannot see into. In a native app the
walk goes on through its layout nodes and semantics (`sdk/.../compose/ComposeMasks.kt`): text line by
line, inputs, images, hosted views. What an app draws itself (`Canvas`, `drawBehind`) is covered
whole unless it says `Modifier.ouoDecoration()`, and an element that cannot be read is covered. Without
that integration (React Native) a Compose view is masked whole while `maskText` is on.

Limits: a drawing outside an element's bounds is not covered by its mask; touches on a popup without
a `Window` are not recorded; `FLAG_SECURE` is not looked at; in the `navigation` cadence a dialog
that opens takes no frame.

## Signals

- **Crash** (C2): an uncaught exception on any thread is written to `noBackupFilesDir/ouo/signals/crash.json`
  before the previous handler runs (React Native's, the system's, another SDK's), with the session
  and its start; the next launch hands it to the host. A React Native JS fatal arrives here as
  `com.facebook.react.common.JavascriptException`; the JavaScript already reported it with its JS
  stack and uses only the time.
- **Hang** (C3.1): a watchdog thread posts to the main looper every 200 ms. A post that waits 2 s
  starts a hang (from the main thread's last answer; the main thread's stack is read then); the hang
  is over when the post runs. One report per hang, none for 2 s after one, none under a debugger. In
  the background the watchdog is parked (no wake-ups) until an activity starts; a hang in progress
  when the app leaves the foreground ends then and is reported. Android draws no frames on an idle
  screen, so the iOS frame-delay rules do not apply.
- **Termination** (C3.2): `run.json` holds this run's pid, session, last memory warning and hang in
  progress. The next launch asks `ApplicationExitInfo` (Android 11+) how that pid died; a death at
  foreground or visible importance (not a foreground service, 125) by the low-memory killer, an ANR,
  excessive resource use, a native crash or a `SIGKILL` is a termination (cause `memory`,
  `watchdog`, `cpu` or `unknown`). Force stops, `exit()`, updates and background deaths are not.
- **Native (NDK) crash** (C2): there is no signal handler. Android 12+ keeps the tombstone, and the next
  launch reads it from `ApplicationExitInfo.getTraceInputStream()` (`Tombstone.kt`) into the report iOS
  sends. On Android 11 such a crash is a termination with cause `unknown`.
- **Frames and app start** (C4): `FrameMetrics` of every resumed activity window counts rendered
  frames, slow (past the frame's deadline) and frozen (700 ms or more). The app start is cold from
  the process start only when the process was started to show the app (`ApplicationStartInfo` on
  Android 15, else a process at most 10 s older than the JS runtime); a process started earlier for
  a receiver or a service makes the launch warm.

## Replay over OTLP

The replay leaves as OTLP log records (ADR-0021 decision 5, client SDK spec 11). The Kotlin twins of the
Swift files in `sdk/ios/Sources/OuoReplayCore/OTLP`, with the same names, rules and bytes:

| Where | What |
|---|---|
| `ReplayFormatAdapter`, `PixelFrames` (core), `PixelFormatAdapter` (Android) | The seam between "when to look" and "what is recorded". One format: `ouo-frames/3`, newline-delimited JSON events `frame` (keyframe), `patch`, `touch` |
| `ReplayStream` | Replay id, stream id, segment index, sequence; chunks closed at 256 KiB compressed, 5 s, stream end or background; a body over 1 MiB is split, never truncated; the buffer ring (`buffer: { seconds }`) and `capture(trigger)`; `ouo.replay.ended`, also for a stream a kill left open (`open-stream.json`) |
| `ReplayEnvelope`, `ProtoWriter` | One `ExportLogsServiceRequest` per chunk, written by hand (scope `ouo.replay`, event `ouo.replay.chunk`, bytes body, the attributes of spec 11.3). `ReplayEnvelopeTest` asserts the request equals the iOS bytes |
| `ReplayDelivery` | Its own `DiskQueue` folder (`outbox-otlp`): persisted before the first send, the same bytes on a retry, `partial_success` read, `Retry-After` capped at 300 s, backoff with full jitter, the oldest chunks evicted first and their stream marked partial |
| `ReplayMaskRegistry` | `mask(reactTag)` / `unmask(reactTag)` for every recorder. Masking is strict: a secure input (password types, password transformation, password, card and one-time-code autofill hints) is always masked and a mask inside an unmasked subtree wins |
| `ReplayOTLPOptions` | The options as JavaScript passes them, read without ever throwing |

Every entry point catches what it throws (ERR-1): `ReplayFaultTest` injects an adapter that throws
or returns garbage, a disk and a collector that fail, and malformed options.

