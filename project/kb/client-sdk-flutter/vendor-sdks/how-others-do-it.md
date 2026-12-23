# How sentry_flutter, datadog_flutter_plugin and posthog_flutter work inside
Research date 2026-12-23. Method: source reading at the commits below, plus issues, PRs and changelogs. Nothing was built, run or measured.
Labels: **[src]** read in source, **[issue]** reported in a tracker, usually with the reporter's own diagnosis, **[infer]** my conclusion, **[open]** not established.

## 0. Versions
| Repo | Commit | Versions |
|---|---|---|
| getsentry/sentry-dart | `f53d0ec5051790340186d6659e6d24bf7ab881cc` | sentry_flutter 10.10.0 |
| PostHog/posthog-flutter | `8d7de6fa040918d071d094a19c39c0893f36a813` | posthog_flutter 6.7.0 |
| DataDog/dd-sdk-flutter | `b6562cbe109776adf0cd673ef0967b1d782122e7` | datadog_flutter_plugin 4.0.0-preview.2, datadog_session_replay 1.0.0-preview.18, datadog_tracking_http_client 3.4.0-preview.1 (all previews; 3.x is the stable line) |
| dart-lang/sdk | `48af1791cd4299e18830c582685d724eb3fdf92e` | native_stack_traces 0.7.3 |
| flutter/flutter | `master` on the research date (not pinned) | flutter_tools `symbolize.dart`, `build.dart` |

Permalink = `https://github.com/<repo>/blob/<commit>/<path>`. Path prefixes used below:
- `S/` = `packages/flutter/lib/src/` (Sentry)
- `P/` = `posthog_flutter/lib/src/` (PostHog)
- `D/` = `packages/datadog_flutter_plugin/datadog_flutter_plugin/lib/src/`, `DSR/` = `packages/datadog_session_replay/lib/src/` (Datadog)

Issue shorthand: `S#` getsentry/sentry-dart, `P#` PostHog/posthog-flutter, `D#` DataDog/dd-sdk-flutter, `F#` flutter/flutter.

## 1. Session replay
### 1.1 Comparison
| | Sentry | PostHog | Datadog |
|---|---|---|---|
| Model | screenshot to video | screenshot (rrweb image wireframe) | wireframes from the element tree |
| Source | `RenderRepaintBoundary.toImage` | same | element walk, no screen pixels |
| Rate | 1 fps by default | 1 s throttle by default | 100 ms timer, only after a new frame |
| Forces frames? | yes, `ensureVisualUpdate` | only first sample, retry, resume, revealed native views | no |
| `toImage` / readbacks per frame | 2 / 2 | 2 / 2 | 0 (only for bitmaps and hi-fi text) |
| To native | raw RGBA | PNG over a method channel | JSON segment over JNI/FFI |
| Encoding | native | Dart PNG, then Android JPEG q30 | isolate JSON; native hashes and compresses images |
| Unknown widget | visible, unless a rule matches | visible, unless a parser matches | absent or placeholder |

### 1.2 Sentry
**Capture** [src] `S/screen_capture/recorder.dart`, `S/replay/{scheduler,scheduled_recorder,replay_recorder}.dart`

```
scheduler: wait(1/fps after the previous callback ended) -> addPostFrameCallback -> ensureVisualUpdate
capture(): deliberately NOT async
  boundary = key.renderObject; missing or empty size -> skip
  masks = walk(elementTree)            // first
  imageFuture = boundary.toImage(r)    // same synchronous block
later:
  image = await imageFuture
  await image.toByteData()             // result discarded, see below
  yield to the event loop
  draw image + opaque rects -> picture.toImage -> toByteData(rawRgba) -> native
```

- Not a periodic timer: the next delay starts when the previous frame is finished, so slow devices self-throttle.
- The mask walk and the `toImage` call share one synchronous block, so rects and layer tree belong to the same frame.
- **The same frame was still not enough.** PR S#2553 saw masks from the new screen on pixels from the old one, with no async gap. It added a stabiliser that compared frames; S#2657 replaced it with the discarded `toByteData()`. The source comment says the cause was never understood.
- `toImage` errors get a listener at once. Otherwise they surface as uncaught zone errors, which the SDK itself would report as fatal.
- Captures start only in `resumed`; stop waits up to 2 s for a capture in flight (S#3923, PR S#3935).
- Size: Android uses the native recorder config, rounded to multiples of 16. iOS uses a pixel ratio of 1.0 (0.8 at low quality).

**Mask list** [src] `S/screen_capture/widget_filter.dart`
- Breadth-first element walk with `debugVisitOnstageChildren`; skips `Visibility(false)`, opacity 0 and `Offstage`.
- First matching rule wins: user rules, `SentryMask`/`SentryUnmask`, `Image`, `Text`/`RichText`/`EditableText`, `SensitiveContent`. A match stops the descent.
- Rect = `transformRect(getTransformTo(root), paintBounds)`, an axis-aligned hull. Rotation therefore over-masks.
- Clips count only when the parent is a clipping `RenderStack`.
- Mask colour is forced opaque; it used to inherit semi-transparency (S#2472).
- Debug builds warn on type names such as webview, password, camera (S#2375).
- Not masked by default: asset images, decoration images, `CustomPaint`, icons.

**Route transitions** [src, PR S#4130, 10.4.0]
- `ZoomPageTransitionsBuilder` scales at paint time through a `SnapshotPainter`. `getTransformTo` cannot see that.
- The fix runs the painter against a throwaway `PaintingContext` to recover its transform.
- The zoom also paints a frozen image, so live masks drift. Android skips such frames. iOS cannot skip, so it covers the frozen page with background colour and draws masks on top.
- I found no special handling for `Hero`; it is covered only by the general onstage walk [infer].

**Errors: fail closed** [src]. A failing element retries with its parent, up to the root, which masks the whole screen. A failing capture drops the frame.

**Hand-off** [src]
- Android `S/native/java/android_replay_recorder.dart`: rawRgba -> `TransferableTypedData` -> worker isolate -> JNI `Bitmap.copyPixelsFromBuffer` into a reused bitmap -> sentry-android encodes.
- iOS: Cocoa pulls through a method channel. Dart mallocs, copies RGBA and returns address, size and length. Native wraps it with no copy and frees it.
- iOS trap: if one request got no frame, Cocoa stopped asking for the rest of the session (S#4131, fixed by PR S#4258).
- Android trap: a recorder config that arrived before `replayStarted` was dropped silently, so no frame was ever captured (S#4034).
- S#2473 (open) proposes moving mask drawing to native; S#4301 (open) proposes a raw-pixel native overload.

**Mask-leak and wrong-mask list**

| Issue / PR | Cause | Fixed |
|---|---|---|
| S#2309, #2486, #2576 | offstage routes were walked, masks overlapped | 8.13.0 |
| S#2553, #2657 | pixels and tree out of step during changes | 8.13.0 |
| S#2520 | mask too small under a scaling `Transform` | 8.12.0 |
| S#2472 | translucent mask | 8.12.0 |
| S#2550 | "masking not working" (a `SentryMask` subclass was involved; exact cause unclear) | closed |
| S#2975 | `RichText` not masked by default | 9.0.0 |
| S#3973 | `SensitiveContent` not honoured | 10.0.0 |
| S#4130 | zoom transition transform | 10.4.0 |
| S#4316 | image from an inherited custom bundle treated as a root asset | merged 2026-12-16 |
| S#4241 | network details leaked into replay | 10.8.0 |
| S#3903 | tap positions reveal PINs; pause/resume touch API added | 10.7.0 |
| S#4304 | Android replay reported wrong privacy options | merged 2026-12-14 |

### 1.3 PostHog
**Capture** [src] `P/replay/change_detector.dart`, `P/replay/screenshot/screenshot_capturer.dart`

```
Timer.periodic(throttle) -> one post-frame callback -> guard isCapturing
state = await channel.getSessionReplayState()     // session, FLAG_SECURE, remote flags
await endOfFrame
masks = walk(); null -> drop frame
image = await boundary.toImage(ratio)             // walk and call are adjacent
rgba  = await image.toByteData(rawRgba)           // FNV-1a over all pixels, UI isolate: dedupe
nativeRects = collectPlatformViewRects()          // after the awaits
draw image + black masks -> toImage -> PNG -> method channel
```

- Before 5.36.4 the walk ran before an await, so rects of frame N landed on frame N+k (also P#140, PR P#147).
- **Residual race** [infer]: platform-view rects are still collected after two awaits. A scrolling native view can be masked at a later position than its pixels. I found no report of it.
- Masks use the real transform on the canvas, so rotation is exact. Downscaling rounds outward.
- The dedupe hash is committed only after native confirms delivery.
- `maskEpoch` drops a frame if masking was tightened while it was in flight.
- Android decodes the PNG and re-encodes JPEG q30. This ran on the main thread at 25-75 ms per frame until 5.32.1 (their changelog figure).
- Errors: the frame is dropped. A throwing `textMaskPolicy` masks the whole node.

**Mask rules** [src] `P/replay/mask/`, `P/replay/element_parsers/`
- Masks text, editables, images and decoration images, plus `Ink` and `OverlayPortal` content reached by extra passes.
- Sensitive inputs are always masked, even under unmask: `obscureText`, email/phone/name/address keyboards, about 60 autofill hints.
- `maskCustomPaint` is off by default.
- Parsers are looked up by `runtimeType.toString()`, compared with `T.toString()` in the same build.

**Leak list**

| Version / issue | Cause |
|---|---|
| P#140; 5.36.4 | rects and pixels from different frames |
| 5.33.1 | only two levels of the matched tree walked; nested masks lost |
| 5.21.1; 5.15.3 | mask at the origin; text-field transform ignored |
| P#251, #227, #226, #204; 5.40.1 | `RichText`/hints, `TextFormField`, `obscureText`, later lines of a multi-line field |
| 6.3.1; 6.4.1 (P#767); 6.6.1 | decoration images; `Ink` in a list cache extent; `OverlayPortal` under offstage |
| P#568; P#570 | `CustomPainter` text; tap coordinates reveal a PIN |
| P#569; P#356 | `obscureText` ignored without the mask widget; native replay bypassed the Flutter masks |
| 5.34.2; 5.50.1/5.58.1 | stale config after re-setup; `FLAG_SECURE` not honoured |

### 1.4 Datadog
[src] `DSR/datadog_session_replay.dart`, `DSR/capture/recorder.dart`, `DSR/processor/`

```
every 100 ms, only if a post-frame callback marked a new frame, never overlapping:
  synchronous depth-first walk; the first recorder that accepts the widget wins
  emit {bounds, style, masked text, image ref}
SendPort -> long-lived isolate: build wireframes, diff, jsonEncode, write segment
full snapshot per view change, otherwise incremental mutation; diff error -> full snapshot
```

- No screen pixels leave the app, so there is no mask/pixel race.
- The cost is fidelity: `CustomPaint` is an empty placeholder and custom render objects are missing.
- Privacy is inherited down the tree with separate text/input, image and touch levels. Text becomes `x` per character (whitespace kept) or `***`.
- Bitmaps: the image is cloned before async work; rawRgba goes to native, which hashes and compresses. Budget 640 000 px, with a timeout and a circuit breaker for slow devices.
- Self-protection: 10 errors turn replay off.
- Risk: it recognises Material and Cupertino widgets by type. The split-out `material_ui` package (Flutter 3.50) is not recognised (D#1335 open; Sentry has the same migration, S#4048).
- D#1298 (open): replay uses the device clock, RUM uses server-corrected time.

### 1.5 `toImage` and Impeller
`toImage`, `Canvas` and `PictureRecorder` work only on the root isolate, by design (F#195970). Mask drawing cannot move to a worker isolate in Dart; it can move to native.

| Issue | Effect | State |
|---|---|---|
| F#196627, #196980, #198223 (fix PR #194991) | Vulkan: `toByteData` can return blank, half-drawn or **other textures'** content; 3.50.0 regression | cherry-pick #197810 is on the 3.50 branch; 3.50.2 lacks it |
| F#192097 | each `toImage` keeps native memory (reporter: about 11 KB per call) | closed 2026-12-15 |
| F#191168, #187140, #194930 | GPU objects freed after the engine's Vulkan device is gone: SIGABRT; isolate alive after the engine keeps the context | closed; still reported on 3.50.1 |
| F#195319, #198807 | GLES: SIGSEGV in readback / blit | open; a maintainer suggests 3.50.3 may fix #198807 |
| F#191255 | iOS: `toImageSync` in background gives solid magenta with no error; `toImage` defers | open |
| F#195750, #193941 | `toImageSync`: GPU hang on a 4096x4096 target (Adreno 610); new texture per call | open |
| F#194307 | each snapshot counts as a frame and can evict on-screen `saveLayer` targets (more than 4 snapshots between frames) | open |
| F#165380 | `toImage` about 1 px off under scale transforms (reporter: Windows only) | open |

- F#196627 is a **privacy** problem too: a readback can hold pixels the mask list never described. Sentry's discarded first readback matches the workaround reported there ("a second read is always correct"), though Sentry's comment predates it and names no cause [infer].
- Sentry moved to `toImageSync` in 7.0 (S#1268) and later returned to `toImage`. Prefer `toImage`.

## 2. Platform views, web views, textures
- `toImage` leaves platform views blank (F#163639, #102866; closed without a fix). `Texture` content, such as video or camera, **is** in the image.
- **Sentry** [src]: no geometry handling for platform views. Users add rules; debug builds warn. `sentry_webview_flutter` only propagates traces.
- **PostHog** [src]: platform views and `TextureBox` are masked black by default since 5.29.0, clipped to ancestor clips. Revealing is per view:
  - Android: `PixelCopy` of the Flutter surface and other `SurfaceView`s.
  - iOS: `WKWebView.takeSnapshot` only, and only if the web view is fully inside the crop rect. Others stay black (P#593, Mapbox). It refuses when a native view controller is presented on top.
  - `captureNativeScreens` hands over to native replay when a native screen covers Flutter.
  - `PixelCopy` can throw "Window doesn't have a backing surface" (fixed 6.0.1).
- **Datadog** [src]: a tracked web view becomes a `webview` wireframe with a slot id, and the player overlays the Browser SDK's own replay. Bridge mode and the web page's own session recording exclude each other (D#1010, open).

## 3. Errors
### 3.1 Chaining
| Hook | Behaviour |
|---|---|
| `FlutterError.onError` | all three save the previous handler, record, then call it. Sentry skips `silent` errors by default and restores on close only if its handler is still installed. |
| `PlatformDispatcher.onError` | all three chain and return the previous handler's value, or `false` |
| `runZonedGuarded` | avoided. Datadog moved away after zone mismatch D#416. Sentry uses it only where `onError` is unsupported. |
| Isolates | Sentry adds `Isolate.current.addErrorListener`, where errors arrive as two strings. Spawned isolates need a helper. Datadog has `attachToBackgroundIsolate()`. |

Paths: `S/exception/{flutter_error_integration,on_error_integration}.dart`, `packages/dart/lib/src/isolate/`, `D/datadog_sdk.dart` L179-197.

- An async `onError` in a guarded zone swallowed errors (S#3541, PR S#3697).
- Dedupe (Sentry): bounded queue of throwable `hashCode`s. This catches one object arriving through two hooks.
- `runtimeType` is minified under `--obfuscate`. Sentry has exception type identifiers (S#2170), Datadog v4 `ErrorTypeResolver`. Both use `is T` checks.
- **Never parse a stack with unbounded regexes on the UI isolate.** `package:stack_trace` backtracks exponentially on some input and can block for seconds (S#4188, open).

### 3.2 Obfuscated stack format
[src] `runtime/vm/object.cc`, about L26870-27031

```
*** *** ***
pid: .., tid: .., name ..
os: android arch: arm64 comp: yes sim: no
build_id: '<hex>'
loading_unit: N, build_id: '..', dso_base: X, instructions: Y      (deferred units only)
isolate_dso_base: X, vm_dso_base: 0
isolate_instructions: Y, vm_instructions: 0
    #00 abs <addr> [unit N] virt <addr> _kDartIsolateSnapshotInstructions+0x<off>
```

- `abs` = runtime address. `virt` = address in the DWARF file, printed only when the image is a compiled shared object. Offset = `abs - isolate_instructions`.
- The VM values are literal `0` at this commit. Older engines print real ones, so accept both.
- Addresses are call addresses (`pc - 1`), not return addresses. Do not subtract again.
- `build_id` source (`image_snapshot.cc` L181-198, `os_macos.cc` L321-354): GNU build-id note for ELF, `LC_UUID` for Mach-O.

### 3.3 Turning the trace into debug images
[src] `packages/dart/lib/src/stack_trace/sentry_stack_trace_factory.dart`, `packages/dart/lib/src/debug_images/load_dart_debug_images_integration.dart`

| | Android | iOS |
|---|---|---|
| type | `elf` | `macho` |
| code file | `libapp.so` | `App.Framework/App` |
| code_id | build id | - |
| debug_id | first 16 bytes of the build id, first three UUID fields byte-swapped | build id formatted as a UUID |
| image_addr | `isolate_dso_base` | `isolate_dso_base` |

- Everything comes from the trace header; no native call is needed.
- Always add the app image: the cached Android module list can miss `libapp.so` (S#4194, 10.6.0).
- `PlatformException` also carries Java frames, so attach the ProGuard/R8 uuid (S#4081, #4229).
- PostHog parses the same header and rejects frames from loading units.

### 3.4 Symbol files and tools
- [src] Flutter passes `--save-debugging-info=<dir>/app.<os>-<arch>.symbols` to `gen_snapshot`. On iOS it also runs `dsymutil` to make `App.framework.dSYM`, then strips.
- Since PR F#181539 iOS AOT is a Mach-O dylib written directly by `gen_snapshot`.
- F#138182: iOS `.symbols` files were rejected by symbol tools. A user reports that they carry a GNU build id since 3.44.0. The issue is still open.
- [open] Whether the iOS `.symbols` build id equals the runtime `LC_UUID`. The dSYM is the safer iOS upload until a real build confirms it.
- `flutter symbolize`: `-d` takes a symbols file or dSYM, `-u unit:path` takes deferred units.
- `native_stack_traces` 0.7.3 reads ELF, Mach-O, universal, dSYM and PDB. It maps address -> offset from the instructions start -> DWARF address -> `.debug_info`/`.debug_line`, with inlined frames.
- Version trap: 0.6.1 fails with "Cannot locate isolate instructions section" on newer snapshots (F#191879). The symbolizer must follow the Dart version.

## 4. Native crashes and Crashlytics
- **No cross-SDK dedupe is needed for Dart errors** [infer from src]: an uncaught Dart error does not end the process, so no native handler fires. The two paths are separate.
- Consequence: a Dart error is "unhandled", not "crashed". Sentry changed release health to match in 10.0 (S#4007, #4008).
- Double reports do occur between **two native sources**: Sentry's NDK signal handler and the Android 12+ tombstone reader gave a second event with inconsistent scope data (S#3856, closed). Use one source or merge them by time and pid.
- `enableNativeCrashHandling = false` also disables ANR on Android [src `S/native/java/sentry_native_java_init.dart`].
- Android JVM: Sentry stores the previous default handler and calls it after capture [src, sentry-java `UncaughtExceptionHandlerIntegration`, main branch], so Crashlytics still receives the crash.
- FlutterFire's `recordFlutterFatalError` reports a Dart error with `fatal: true` [src, flutterfire main]. Crash-free rates will differ between Crashlytics and an SDK that says "unhandled".
- [open] iOS signal/Mach handler coexistence with Crashlytics. I found no Flutter issue that settles it; test both init orders.
- A third-party library calling `SentryAndroid.init` replaced the app's native hub (S#4065, open). Global native singletons need an owner rule.
- D#487: the NDK handler took a mutex and deadlocked into an ANR (fixed 2.1.0). D#573 (open): startup crashes are sent only after the next good launch.
- PostHog reads NDK crashes from the OS exit record on Android 12+ (5.37.0).

## 5. App start, frames, hangs
**App start (Sentry)** [src] `S/app_start/app_start_timing.dart`, `S/app_start/standalone/`
- Start: native. iOS from Cocoa's app-start data, prewarm-aware. Android `AppStartMetrics`, foreground launches only.
- End: raster finish of the first real `FrameTiming`, not a post-frame callback (changed in S#2405).
- Rejects negative values and more than 60 s. Skips when the first frame may already be out, and handles deferred first frames.
- Bugs: starts hanging for 30 s (S#2140); see also S#3404, #4079.

**App start (Datadog)**: the native SDKs report it. TTID and a public TTFD call are in the changelog. The Dart side adds first-build-complete per view and interaction-to-next-view [src `D/rum/`].

**Frames**

| SDK | Method | Limit |
|---|---|---|
| Datadog | `addTimingsCallback`; sends build and raster durations | batched delivery |
| Sentry | custom binding times `handleBeginFrame` to `handleDrawFrame`; slow = over the refresh budget, frozen >= 700 ms | build only, raster jank invisible; needs its own binding |

`addTimingsCallback` gives both durations and needs no custom binding, so it is the better default [infer].

**Merged threads**
- Dart runs on the platform thread by default on iOS and Android since 3.32 (F#150525). iOS removed the unmerged topology (PR F#190698).
- [infer] A native main-thread watchdog now also sees Dart hangs. Before the merge it did not. Older Flutter versions still need a Dart-side heartbeat.
- [infer] A Dart heartbeat plus a native watchdog now report one hang twice. Choose by thread mode.
- [infer] Method channels no longer offload anything: handler work on the main thread costs frame time. Use a background task queue, or FFI/JNI from a worker isolate.
- Known cost: jank with a platform view on screen (iOS F#190815 open; Android F#183626 closed).
- Datadog's long-task check (`D/rum/rum_long_task_observer.dart`): a 13 ms `Future.delayed` loop, gap over 100 ms = long task, stopped when not resumed. It wakes the UI isolate constantly.
- Sentry: Android ANR 5 s, on by default since 9.0; iOS app hang 2 s with a pause/resume API.

## 6. HTTP
| | Mechanism |
|---|---|
| Sentry | explicit: `SentryHttpClient`, `dio.addSentry()` (must be the last Dio setup step). No `HttpOverrides`. |
| Datadog | `HttpOverrides.global` wrapper, plus `DatadogClient` and `datadog_dio` |
| PostHog | `PostHogHttpOverrides.install()`, `posthog_http`, `posthog_dio` |

Chaining, both vendors [src]:

```
previous = HttpOverrides.current
HttpOverrides.global = Wrapper(previous)
createHttpClient(ctx) = wrap(previous?.createHttpClient(ctx) ?? super.createHttpClient(ctx))
```

PostHog adds three useful details (`posthog_http/lib/src/posthog_http_overrides.dart`): it reads `current` from the root zone so a zone override does not become global, it does nothing if already installed, and it never wraps a client twice. It also forwards `findProxyFromEnvironment`.

Pitfalls:
- An override set by the app **after** the SDK silently removes tracking. Datadog before 1.3.0 removed the app's override instead (D#424).
- Not covered: `cupertino_http`, `cronet_http`, Dio native and HTTP/2 adapters, gRPC, native code (D#775).
- Clients created before install and other isolates are not covered.
- Override plus Dio/http adapter = double count. Pick one, or mark requests.
- A full `HttpClient` wrapper is easy to get wrong: Datadog's `put` sent POST and `delete` was untracked (D#1361); OPTIONS crashed (fixed 3.4.0-preview.1).
- Tracking failures must never fail the request. Capturing must not delay the response either (S#4247).

## 7. Hot restart, engines, isolates
| Topic | Issues |
|---|---|
| Hot restart leaves native callbacks pointing at dead Dart code | D#932 (deleted callback), S#3358 (JNI), S#2452 (Cocoa re-init) |
| Channel used after engine teardown (iOS) | D#1062, #390, #414, #341, #271; reported again on 3.7.0 |
| Worker isolate outlives or races the engine | S#3987 (GPU memory leak) -> its fix caused S#4092 (SIGABRT) -> S#4186 holds teardown up to 1 s (`WorkerExitGate.kt`) |
| Multi-engine | Datadog: iOS init crash fixed in 2.3.0, no real support. Sentry disabled screenshots in multi-view apps (S#2366) |
| Add-to-app | Sentry replay does not work with `autoInitializeNativeSdk = false` (S#3725, #2466, open) |
| Process restoration | D#552 `MissingPluginException` |
| Background isolates | D#580, #828, #869 -> `attachToBackgroundIsolate` (3.0.0) |

Design rule [infer]: key native state by `PlatformDispatcher.engineId`, make init idempotent, drop native-to-Dart callbacks on engine detach, and keep long-lived isolates few. If one holds the isolate group open, GPU finalizers may run on its thread.

## 8. Harm to host apps
| Kind | Incidents |
|---|---|
| Native crash from replay | S#3923 (Vulkan abort 3 s after Activity destroy), S#4092/#4186, S#2314 (iOS), P#741 (GLES SIGSEGV after leaving foreground, 6.0.2), P#253 (Adreno Vulkan, closed unresolved) |
| Native crash from JNI/FFI | D#942, #1106, #1133 (SIGSEGV; the last with 95+ events, fixed 3.5.1), D#979/#990 (FFI symbols stripped in release) |
| ANR | S#4125 (main thread waits on Dart in a synchronous JNI proxy call), S#3383 (replay resume lock), P#476 (Binder call per touch, even with replay off), D#487 |
| Jank | P#216, #165 (`toImage` on the UI thread), S#4188 (stack parsing) |
| Dart exception in the SDK | S#3944, P#211 (NaN/Infinity from a zero-size boundary) |
| Memory | S#3987, F#192097, Datadog JNI reference leaks (SR preview.18) |
| Build | S#4117 (SwiftPM fetched 3.2 GB unzipped), S#3500 (duplicate protobuf with Firebase), S#4141 (jni needs a JDK/CMake), P#469 (Xcode 26), P#115, D#936 (missing ProGuard rules), D#1103/#1145 (SPM), D#689/#514/#204 |

S#4125 matters most for a JNI design: under merged threads a synchronous native-to-Dart call from the main thread can wait on the thread that must answer it [infer; the report itself is on Flutter 3.27].

## 9. Design implications (my recommendations)
1. Walk masks and call `toImage` in one synchronous block after a frame. Collect platform-view and texture rects in that same walk, unlike PostHog.
2. Treat the readback as untrusted on Android Vulkan with 3.50.0-3.50.2. Options: refuse replay there, or require two matching reads. One plain read is a leak risk.
3. Send rawRgba plus the mask rects, and paint and encode natively off the main thread. This halves the `toImage` and readback count. **Condition:** native must refuse to store or send a frame without its rects.
4. Fail closed everywhere: mask error -> mask the parent, up to the whole screen; capture error -> drop the frame; policy changed in flight -> drop the frame.
5. Mask by render object as well as widget type. That covers `RichText`, `Ink`, decoration images and the `material_ui` split.
6. Default to masked for platform views, textures and `CustomPaint`. Always mask `obscureText` and sensitive autofill hints. Suppress touch positions over masked areas.
7. Handle `SnapshotWidget`: skip the frame while a frozen snapshot shows.
8. Capture only in `resumed`, one at a time, delay measured from completion, with an error circuit breaker. Guard zero-size boundaries.
9. Consider wireframes later: they avoid every pixel leak and `toImage` crash, at the cost of fidelity and constant widget-library upkeep.
10. Errors: chain the two hooks, no zones, identity dedupe, send the raw trace, symbolicate on the server.
11. Report Dart errors as "unhandled", never "crashed".
12. App start ends at raster finish; frames come from `addTimingsCallback`.
13. HTTP: `HttpOverrides` with PostHog's three guards, plus explicit adapters for native clients.
14. No synchronous native-to-Dart calls from the main thread.

## 10. Not established
- iOS crash-handler coexistence with Crashlytics (section 4).
- iOS `.symbols` build id versus `LC_UUID` (section 3.4).
- Real on-device costs. The only figures here are the vendors' or reporters' own.
- Datadog's native launch and vitals code (it lives in dd-sdk-ios/android, not read).
- Which stable release contains each engine fix, except where a maintainer said so.
- `Hero` flights were not tested in any SDK.
