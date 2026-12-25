# ADR-0032 Flutter SDK: Dart owns the session and the queue, native owns crashes and the replay queue, masks come from the Flutter tree

Status: proposed (2026-12-23, Flutter SDK session). Checklist N111; the founder decided on 2026-12-23 that a Flutter SDK is built.

## Context

Flutter draws its own surface. A native recorder sees one opaque view, so nothing it knows about labels or inputs helps; a native tap or navigation hook sees nothing either. At the same time crashes, hangs, terminations and the process start can only be seen by native code. The SDK has to feel like the other ouo SDKs, emit what `@ouo11y/react-native` 0.4 emits (that is what `libs/ouo-go` and `@ouo11y/kit` read), and never disturb the host app.

Research is in the kb: [Flutter platform facts](../../project/kb/client-sdk-flutter/index.md).

## Decision

1. **Package.** `sdk/flutter`, package `ouo11y_flutter` (free on pub.dev on 2026-12-23), one plugin for iOS and Android. On web and desktop the same import compiles and every call is a no-op.
2. **One owner: Dart.** The root isolate of one engine owns the session, sampling, consent, the telemetry queue and the exporter, as JavaScript does in React Native (ADR-0021 decision 2). Native code reads the session id from Dart and never creates one.
   - A process can hold several Flutter engines (add-to-app, `firebase_messaging` background handlers). The plugin hands ownership to the first engine that has a screen, keeps it until that engine is destroyed, then offers it to the next. An engine that does not own is inert: its calls are no-ops. A hot restart is the same engine and takes ownership again, continuing the session.
   - Child isolates do not initialise the SDK. `Ouo.isolateErrorPort` reports their uncaught errors to the owner.
3. **Native code is reused, not rewritten.** `tool/sync_native.dart` copies `sdk/ios` (crash, vitals, replay core) and `sdk/android` (signals, replay core, replay) from this repository into the package at build and publish time, as `sync-ios.mjs` and `sync-android.mjs` do; the copies are not committed. From them: crash reports, hangs, terminations, the process start, memory and network context, and for replay the frame format, chunking, buffer ring, disk queue and OTLP upload. New native code is one thin bridge per platform.
4. **No OpenTelemetry SDK dependency; a small OTLP/JSON writer.** On 2026-12-23 the official `opentelemetry-dart` repository has released nothing. The community SDK (`dartastic_opentelemetry`) brings grpc, protobuf and fixnum, throws after shutdown (its issues 137, 177, 231), ignores `Retry-After` (227), and is written mostly by one vendor. The SDK needs two message shapes (log record, span), the names of the semantic conventions and W3C trace context; those are a few hundred lines. No third-party telemetry type appears in the public API, so an adapter to the official API can be added when it is stable.
5. **No runtime dependency at all** beyond the Flutter SDK. `package:http` and Dio both send through `dart:io`, so one chained `HttpOverrides` covers them; clients that do not (`cronet_http`, `cupertino_http`) are covered by `Ouo.startRequest`, which any wrapper can call. go_router and Navigator 2 are covered by one `NavigatorObserver` with a name callback.
6. **Replay is captured in Dart, encoded and queued in native.** Format `ouo-frames/3` (`pixel/frames`), the default of the other mobile SDKs. `pixel/video` is not offered: it would add a second encoder for the same picture.
   - `OuoRoot` puts one repaint boundary around the app. The boundary's own layer tells when it is put into the frame: right after the paint, before a `dispose` or a frame callback of the app can run. The SDK reads the masks from the element and render tree there. The picture is taken a moment later in the same frame, from the same layers, which do not change until the next paint. A frame that is put together twice gets the masks of both times; one without the boundary gets no picture.
   - The masks are painted into the pixel bytes in Dart. Only masked bytes cross to native code, and native code never sees the unmasked picture.
   - **Fail closed.** Text, inputs, images, textures, web views and platform views are masked by default. A leaf render object of a class the SDK does not know is masked. A `CustomPaint` is masked when its painter draws text, images or anything a probe canvas cannot account for. When a mask cannot be placed (a cached snapshot during a route transition, a filter that moves pixels, a transform without a finite result, an exception in the walk) the frame is dropped, never sent. Known limit: a third-party render object that has children and also draws text by itself cannot be recognised; the README tells apps to put `OuoMask` around it.
   - Android on Flutter 3.50.0 to 3.50.2 records no replay: on Vulkan a readback there can hold another texture's pixels (flutter/flutter 196627, 198223), which no mask describes. On other Android versions each picture is read back twice and dropped when the two differ.
   - Overrides: `OuoMask` and `OuoUnmask` widgets. Passwords (`obscureText`) and `OuoMask` stay masked inside `OuoUnmask`.
7. **Errors are chained, never owned.** `FlutterError.onError` and `PlatformDispatcher.onError` call the handler that was there, keep its return value, and report once. The SDK does not create a zone: `Ouo.runZonedGuarded` is there for apps that want one. An obfuscated stack is sent as it is, with the Dart build id, the load address and the module on the record (`ouo.dart.*`), which is what `flutter symbolize` and a later reader need.
8. **Session and user attributes (N94)** use the names of the closed pull request 166: `setUser(id, attributes)`, `setAttributes`, `removeAttribute` write `ouo.attr.<key>`; a code-push patch is `ouo.app.bundle.id` and `ouo.app.bundle.channel` on the resource.
9. **Public API.** One class `Ouo` with static members named as in the React Native package: `init`, `shutdown`, `flush`, `sessionId`, `restartSession`, `setUser`, `setConsent`, `setGlobalAttributes`, `recordEvent`, `recordException`, `trackNavigation`, `trackTap`, `recordActivity`, `reportFullyDisplayed`, `startSpan`, `withSpan`, `log`, `feedback`, `replay`. `init` is synchronous and never throws; what needs native code finishes behind it, so the first frame does not wait.
10. **Failure isolation** is the mechanism of ADR-0021 decision 4: every entry point runs in one guard that catches, counts and, past 20 faults, turns the SDK into a no-op. A fault-injection suite throws at each seam.
11. **Minimum versions.** Flutter 3.35 (Dart 3.9), iOS 15.0, Android API 24. 3.35 is the first stable whose app template is API 24; from 3.38 the platform and UI threads cannot be split any more, and since 3.32 they are merged by default, so the native hang detector also sees a blocked Dart thread. CI builds the oldest and the current stable. iOS supports both Swift Package Manager and CocoaPods (Flutter asks plugins for both).

## Consequences

- One more place implements the session and outbox rules. The Dart tests repeat the cases of the React Native tests so a difference shows up as a failing case.
- A native fix in `sdk/ios` or `sdk/android` reaches Flutter at the next build, without a copy to edit.
- `ouo.stall` (React Native's JavaScript thread stalls) is not sent: finding a stall below the 2 s hang needs a timer that wakes the isolate all the time. Frozen frames and hangs cover the ground.
- A crash loses at most the replay since the last chunk (5 s). On Android the plugin closes the open chunk while the process dies (500 ms at most). On iOS that needs the replay core to keep the open chunk on disk, which is work on `sdk/ios`; the plugin gets it with the next sync.
- Replay needs `OuoRoot`. Without it everything else works and one diagnostic says why replay is off.
- Dart debug symbols (`--split-debug-info`) are not yet resolved on read: `libs/ouo-go/symbolicate` knows JavaScript maps and dSYMs. The records carry what it needs; the resolver is a follow-up.
- A crash inside C or C++ code on Android is reported at the next launch from the system's exit record, without frames, because `sdk/android` has no NDK handler.

## Alternatives considered

- **Native owns the session, Dart is a bridge** (Datadog's design). Rejected: `sdk/ios` has a full native SDK but `sdk/android` does not, every Dart log and span would cross the channel, and the two published SDKs of this repository would then differ from it in who decides sampling.
- **Native screen capture with masks sent from Dart** (`PixelCopy`, `drawHierarchy`). Rejected: the picture is taken on another thread some milliseconds after the masks were read, the leak the mobile replay spec spends most of its text on. It would also show platform views, which are masked anyway.
- **Repainting the tree with a canvas that skips text.** Leak-proof, but it runs the layer handling of live render objects a second time and can disturb what the app shows.
- **One package per HTTP client and router** (Sentry's design). More to version for the client; the `dart:io` hook and one callback cover the same ground.
