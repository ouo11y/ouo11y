# ouo11y_flutter

Real user monitoring for Flutter on iOS and Android, sent as OpenTelemetry (OTLP) to your own Collector: sessions, Dart errors, native crashes, hangs, app start and screen times, HTTP traces, taps, screens, feedback and masked session replay.

- No dependency but Flutter. No member ever throws into your app.
- Handlers you or another SDK installed (Sentry, Crashlytics) keep running.
- On web and desktop it compiles and does nothing.

Needs Flutter 3.35, iOS 15, Android API 24. An app made with an older Flutter template targets iOS 13: set the Runner's iOS deployment target to 15.0 in Xcode, or the build stops with "requires a higher minimum iOS deployment version".

## Start

```bash
flutter pub add ouo11y_flutter
```

```dart
import 'package:flutter/material.dart';
import 'package:ouo11y_flutter/ouo11y_flutter.dart';

void main() {
  Ouo.init(const OuoConfig(
    endpoint: 'https://otel.example.com', // your Collector, OTLP/HTTP
    projectId: 'shop',
    projectToken: 'your-project-token',   // can only write telemetry
    service: OuoService(name: 'shop-app', version: '1.4.0+52', environment: 'production'),
    tracing: OuoTracing(propagateTo: ['https://api.example.com']),
    replay: OuoReplayOptions(enabled: true),
  ));
  runApp(OuoRoot(                          // taps and replay
    child: MaterialApp(
      navigatorObservers: [OuoNavigatorObserver()],
      routes: {'/': (_) => const Placeholder()},
    ),
  ));
}
```

Call `init` first thing in `main`. It returns at once; do not wait for it. For a local Collector on plain HTTP, allow cleartext traffic in your Android manifest and `NSAllowsLocalNetworking` in `Info.plist`.

## What you get without more code

| | |
|---|---|
| Errors | `FlutterError.onError`, `PlatformDispatcher.onError`. Reported as unhandled, not as a crash: the app goes on. The same error more than 5 times a minute is counted, not sent |
| Native | iOS signals, Mach and Objective-C exceptions, Android JVM exceptions, main-thread hangs of 2 s and more, terminations with their cause. Sent at the next launch, with the session, screen and last steps of the run that died |
| Vitals | App start (process start to first frame), time to initial and full display per screen, slow and frozen frames |
| HTTP | Everything on `dart:io`: `package:http`, Dio, `Image.network`, WebSocket upgrades. One span and one step each. `traceparent` only to `propagateTo` |
| Taps | Tap, long press, swipe, with the name of the widget. Text on the screen is never read. Rage taps (four in a second on one control) and taps followed by an unhandled error within two seconds |

## Screens

`OuoNavigatorObserver` reports pages by `RouteSettings.name`. One observer per `Navigator`.

- **go_router**: `GoRouter(observers: [OuoNavigatorObserver()])`, one more in the `observers` of each `ShellRoute` or branch. The name is the route's `name`, else its own `path`. Give nested routes a `name`.
- **auto_route** and others: `OuoNavigatorObserver(nameOf: (route) => ...)`.
- **Tabs** are not routes, with a navigator each or not: call `Ouo.trackNavigation('/Orders')` when the tab changes.

A route without a name is not reported.

Call `Ouo.reportFullyDisplayed()` when a screen shows its content.

## Names for taps

`OuoTag('checkout', child: ...)` names a widget. Without it: a `ValueKey<String>`, a semantics identifier, then a semantics label. Turn names off with `OuoTimeline(tapLabels: false)`.

## Replay

Off by default. Needs `OuoRoot`. At most one picture per second, none while nothing changes.

Black by default: text, inputs, images, video, camera, web views, maps, and every custom painter that draws text or an image. A render object without room for children that the SDK does not know is black. When it cannot tell where a mask goes, there is no picture.

| | |
|---|---|
| `OuoMask(child: ...)` | always black, and its touches are not sent |
| `OuoUnmask(child: ...)` | shown, except passwords and `OuoMask` |
| `OuoReplayOptions(maskText: false, ...)` | shows one kind everywhere; passwords stay black |
| `excludeScreens: ['/pay*']`, `Ouo.replay.hideScreen()` | nothing recorded there. A page of an `OuoNavigatorObserver` counts as long as any of it is on the screen: during a transition, a swipe back, below a see-through page |
| `sampleRate`, `onErrorSampleRate` | record a share of sessions, or keep the last minute in memory and send it on an unhandled error |

Put `OuoMask` around these yourself:

- a signature pad or another drawing made of lines;
- a widget that takes a child **and** draws text in its own render object, with or without that child.

On Android, replay stays off on Flutter 3.50.0 to 3.50.2: an engine fault there can hand out pixels of another texture. Update to 3.50.3 or later.

## More

```dart
Ouo.setUser('u-42', attributes: {'plan': 'pro'});      // ouo.attr.plan on every record
Ouo.setAttributes({'store': 'cairo'});
Ouo.recordEvent('checkout', attributes: {'total': 12.5});
Ouo.recordException(error, stackTrace: stack);
Ouo.log(OuoLogLevel.warn, 'cart is stale');
final order = await Ouo.withSpan('checkout', (span) => api.order());
Ouo.feedback('The list is slow', contact: 'me@example.com', screenshot: true);
Ouo.setConsent(telemetry: true, replay: false);        // with consentRequired: true
await Ouo.flush();
```

**Other isolates.** Do not call `init` in them. `Isolate.spawn(work, message, onError: Ouo.isolateErrorPort)` reports their uncaught errors.

**Clients outside of `dart:io`** (`cronet_http`, `cupertino_http`, gRPC): `Ouo.startRequest(method, url)`, send its `headers`, then `finished(status)` or `failed(error)`.

**Error handlers of others**: the SDK passes every error on to the handler that was there before it. `FlutterError.onError = FirebaseCrashlytics.instance.recordFlutterFatalError` does not: it replaces what was there. Put such lines before `Ouo.init`, also when that means `init` is not the first line.

**With `sentry_flutter`**, an error thrown right in a callback of the event loop (a `Timer`) goes to Sentry's listener on the isolate and never to `PlatformDispatcher.onError`. To record those here too, after both `init`s: `Isolate.current.addErrorListener(Ouo.isolateErrorPort!)`.

**Your own `HttpOverrides`**: set them before `Ouo.init`. Set later, they replace the SDK's and requests are no longer recorded.

**Several Flutter engines** (add-to-app, background messages): the first engine with a screen records. The others do nothing until it is gone.

## Privacy

- Query values become `REDACTED`, user info in URLs too; fragments are cut. Keep keys with `OuoPrivacy(urlQueryAllow: ['page'])`, change the rest with `sanitizeUrl`.
- `beforeSend` sees each log record and span, and can change or drop it.
- With `consentRequired`, nothing is stored or sent before a yes. A no deletes what is stored.
- Bodies and headers of requests are never recorded.

## Symbols

Build with `--obfuscate --split-debug-info=build/symbols` and keep that folder for each version. The stack is sent as it is with `ouo.dart.build_id`; read it with:

```bash
flutter symbolize -i stack.txt -d build/symbols/app.android-arm64.symbols
```

## Delivery

Batches are written to disk, then sent gzipped, oldest first. Kept through restarts and offline time, up to 5 MB or 500 batches; then the oldest go, errors last. Retried with a growing wait, or what `Retry-After` says. What had to be dropped is counted in `ouo.sdk.dropped`.

After 20 internal errors the SDK turns itself off until the next start.

## Not there yet

- C and C++ crashes on Android have no stack: the next launch reports that the app was ended, without frames.
- A blocked Dart isolate on Android shows the Java stack of the main thread, not the Dart one.
- Flutter web and desktop.
