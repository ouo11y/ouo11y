# ouo11y-ios (sdk/ios)

The ouo SDK for iOS, iOS 15 and later, with no third-party dependency. Two ways in:

- **Native apps** (UIKit or SwiftUI, Swift or Objective-C): the `OuoSDK` product. This page.
- **React Native and Flutter**: `@ouo11y/react-native` (`sdk/react-native`) and the Flutter plugin
  compile `OuoReplay`, `OuoCrash` and `OuoVitals` from here; their own code has the session and the export.

What it sends is OpenTelemetry (OTLP/HTTP JSON) to the ouo collector, with the names and rules of
[docs/specs/mobile-sdk.md](../../docs/specs/mobile-sdk.md). Decisions:
[ADR-0034](../../docs/adr/0034-ios-sdk.md).

## Quickstart

Swift Package Manager: add `https://github.com/ouo11y/ouo11y-ios`, product `OuoSDK`.

```swift
import OuoSDK

// application(_:didFinishLaunchingWithOptions:), or App.init of a SwiftUI app
let config = OuoConfig(endpoint: "https://otel.example.com",   // the collector's OTLP/HTTP base URL
                       projectId: "mobile-store", projectToken: "pt_live_...", serviceName: "mobile-store")
config.environment = "production"
config.tracing.propagateTo = ["https://api.example.com"]       // traceparent to your own backend
config.replay.enabled = true
config.replay.sampleRate = 0.1
Ouo.start(config)
```

Crashes, hangs, sessions, app start, frames, `URLSession` requests, UIKit screens and taps, and masked
replay are recorded from here on. SwiftUI needs names, because its views are not `UIView`s:

```swift
CartView().ouoScreen("Cart")              // a screen: navigation and display time
Button("Pay") { pay() }.ouoTapTarget("pay")   // the name of a tap
Text(card).ouoMask()                      // black in the replay whatever the options say
Text(total).ouoUnmask()                   // visible whatever the options say
```

The rest of the API, all of it safe from any thread:

```swift
Ouo.setUser("user-42", attributes: ["plan": "pro"])     // Ouo.clearUser() at logout
Ouo.setAttributes(["cohort": "b"])                      // on everything from now on
Ouo.recordEvent("checkout", attributes: ["items": 3])
Ouo.recordException(error)
Ouo.log(.info, "cart loaded", attributes: ["count": 3])
let order = try await Ouo.withSpan("checkout") { _ in try await api.pay() }   // requests and logs inside join it
Ouo.trackNavigation("Cart")                             // a screen the SDK cannot see
Ouo.reportFullyDisplayed()                              // the current screen has its data
Ouo.feedback("the cart is slow", contact: "ada@example.com", screenshot: true)
Ouo.setConsent(telemetry: true, replay: false)          // config.consent.required = true; a no deletes what is stored
Ouo.replay.hideScreen()                                 // and showScreen(), pause(), resume(), capture()
Ouo.flush { }
Ouo.shutdown { }
```

Objective-C has the same calls: `[Ouo start:config]`, `[Ouo recordEvent:attributes:body:]`,
`[Ouo withSpan:attributes:block:]`; every one is in
[Smoke.m](Sources/OuoObjCSmoke/Smoke.m), which CI compiles.

## Options

Groups and names are those of `@ouo11y/react-native`; each option is documented in
[OuoConfig.swift](Sources/OuoSDK/OuoConfig.swift). The ones to decide:

| Option | Default | |
|---|---|---|
| `enabled` | true | false: no hook, no file, no request |
| `session.sampleRate` | 1 | sessions outside it still send crashes, terminations and up to 10 other unhandled errors |
| `consent.required` | false | true: nothing is written or sent before `setConsent` |
| `tracing.propagateTo` | none | URL prefixes that get `traceparent` |
| `replay.enabled`, `.sampleRate`, `.onErrorSampleRate` | false, 1, 0 | on-error sessions keep the last 60 s on the device and send them with the first unhandled error, a crash included; unsent, they are deleted |
| `replay.maskText`, `maskInputs`, `maskImages`, `maskWebViews` | true | password fields are masked whatever these say |
| `replay.excludeScreens` | none | never recorded |
| `privacy.urlQueryAllow` | none | query values read `REDACTED` except these |
| `beforeSend`, `sanitizeUrl` | none | see, change or drop each record; see each URL |
| `transport.offlineMaxBytes` | 5 MB | unsent telemetry kept on the device |

## What it promises your app

- **It does not crash or block it.** Every entry point and hook runs in a guard: an Objective-C exception
  inside the SDK is caught, and after 20 the SDK removes itself for the rest of the process and says so
  once (`ouo.sdk.disabled`). No option throws or traps: bad values are clamped, an unusable endpoint
  leaves the SDK off (`config.problem` says why). A Swift runtime trap cannot be caught by anyone; the
  tests inject faults at every seam instead.
- **No file is read or written on the main thread**, and `start` waits for none: a `session.id` exists when
  it returns, the previous run is read behind it.
- **Your callbacks keep their results.** `withSpan` returns what its body returns and rethrows what it throws,
  also when the SDK is off. `flush` and `shutdown` always complete.
- **Other SDKs keep working.** Swizzled methods call the implementation they found; `shutdown` makes the
  hooks pass through and does not undo them, which would cut off whoever swizzled later. A
  `traceparent`, `tracestate` or `baggage` your code or another SDK set is never replaced. No global
  OpenTelemetry tracer is set: `Ouo.sessionAttributes` and `OuoSpan.traceparent` connect the two.
- **It stays within bounds**: in memory 1000 records while the launch or consent is pending, then 2048 logs and
  1024 spans waiting to be sent; 5 MB on disk, oldest first, errors last. What is
  dropped is counted and reported (`ouo.sdk.dropped`).
- **App extensions** may link it; `start` returns false there.

## Behaviour worth knowing

- **Sessions** end after 30 min without activity, 15 min in the background, or 4 h. `setUser` keeps the
  session and changes `user.id` from there on; call `restartSession()` too if two people must not share one.
  A background launch (push, fetch) has none until the app is opened.
- **Network**: `-[NSURLSessionTask resume]` is hooked, so completion handlers, delegates and `async` are all
  seen. Background sessions run in another process and are left alone.
- **Taps** carry the `accessibilityIdentifier` or the view type, never a visible title. In SwiftUI use
  `.ouoTapTarget`.
- **Screens** are the view controllers of your main bundle, named after their class or
  `OuoScreenNaming`. A controller of a dynamic framework needs `trackNavigation`.
- **Crashes** are sent by the next launch, for the session that crashed, with the last taps and screens. **With
  another crash reporter in the app, start ouo first**: both then get the crash. Started after Sentry, ouo
  gets no report of a signal crash, because Sentry removes ouo's handlers, and records it as a
  `WatchdogTermination` with cause `unknown`.
- **Before the first unlock** after a reboot the files cannot be read; records wait in memory until they can.
- **Clocks**: times come from a monotonic clock anchored at launch, so changing the device's clock moves nothing.

## Privacy manifest

`PrivacyInfo.xcprivacy` ships with `OuoSDK`: no tracking; crash, performance, other diagnostic and product
interaction data, not linked to the user; the system boot time API (35F9.1). Your app adds what you make it
send: **User ID**, linked, when you call `setUser`; **Other User Content** when you call `feedback`; **Email
Address** when you pass one as the contact.

## Moving from 0.3

Replay of 0.3 goes to a receiver that is gone from the collector: update to keep it. Calls that changed:

| 0.3 | now |
|---|---|
| `config.propagateTo`, `ignoreUrls` | `config.tracing.propagateTo`, `config.tracing.ignoreUrls` |
| `config.sessionSampleRate` | `config.session.sampleRate` |
| `config.replaySampleRate = 0.1` | `config.replay.enabled = true`, `config.replay.sampleRate = 0.1` |
| `config.replayEndpoint` | gone: replay goes to `endpoint` as OTLP |
| `config.replayMode`, `replayMaskText`, … | `config.replay.cadence`, `config.replay.maskText`, … |
| `config.taps`, `tapLabels`, `screens`, `requestEvents`, `lifecycleEvents` | `config.timeline.taps`, `tapLabels`, `screens`, `requests`, `appLifecycle` |
| `config.crashes`, `config.vitals` | `config.errors.nativeCrashes` and `hangs`, `config.vitals.enabled` |
| `config.backgroundTimeout`, `inactivityTimeout`, `maxSessionDuration` | `config.session.backgroundTimeout`, `inactivityTimeout`, `maxDuration` |
| `Ouo.endSession()` | `Ouo.restartSession()`, or `Ouo.shutdown()` |
| `baggage` sent to `propagateTo` | only with `config.tracing.sessionBaggage = true` |
| `device.id` on every record | gone |
| background timeout 30 s | 15 min (`config.session.backgroundTimeout`) |
| `url.full` with its query values | values read `REDACTED` unless in `config.privacy.urlQueryAllow` |

`addEvent`, `captureError`, `captureException` and `trackScreen` still work: they are the 0.3 names of
`recordEvent`, `recordException` and `trackNavigation`.

## Replay masking

Masked by default, in four groups. Everything is black until you opt out:

| Option | Classes |
|---|---|
| `maskText` | `UILabel`, `CATextLayer`, SwiftUI text (a view, or since iOS 26 a layer), React Native text, bar item titles |
| `maskInputs` | `UITextField`, `UITextView`, React Native inputs |
| `maskImages` | `UIImageView`, an image set as a layer's `contents`, SwiftUI images and vector shapes, React Native images |
| `maskWebViews` | `WKWebView` |

Per view: `Ouo.replay.mask(view)` and `unmask(view)`, SwiftUI's `.ouoMask()` and `.ouoUnmask()`, or the
`accessibilityIdentifier` `ouo-mask` / `ouo-unmask`. A forced mask wins over an unmask around it.
Subclasses match through their superclasses. A copy made with `snapshotView` is masked while any group is on.
Not recognised, so mask the view yourself: what a view, a layer or its delegate draws (`draw(_:)`), text drawn as
a `CAShapeLayer` path, the copies of a `CAReplicatorLayer`, and a text shadow that falls outside its text.

Masking fails closed: rectangles are painted before the frame leaves the capture. A frame is dropped, not
guessed, while a masked view moves or a screen slides in: one is drawn once the screen has been at rest for 50 ms. So masked text that never stops moving (a ticker, a
title that breathes)
leaves the replay without frames as long as it is on screen: unmask it if it is no secret. A view fading out
stays masked until it is gone; a subtree deeper than the walk's limit is masked whole.

A screen nobody touches and where nothing changes is drawn every 4 s instead of every second. A new text or image
to mask ends that at once; a change of colour alone may show up to 4 s late.

Replay is off unless the app turns it on, and it is the expensive part of ouo: each picture holds the main thread
for about 26 ms on a simulator, nearly all of it UIKit drawing the window, at most once a second.

`replay.mode = "pixel/video"` records 5 s H.264 segments with the recorder core of sentry-cocoa 9.33.0 (MIT,
`NOTICE`, `THIRD_PARTY_NOTICES`, `scripts/sentry-core-sync.sh`), under the same mask plan.

## Layout

| Target | Contents |
|---|---|
| `OuoSDK` | `Ouo` and `OuoConfig` (the public API), `Runtime` (one running SDK, its hooks), `Core` (records, consent, crash context), `SessionManager`, `Exporter` (OTLP batches on disk), `Guard`, `Privacy`, `Network*`, `UIKitTracking`, `SwiftUISupport`, `ReplayControl` (which session records) |
| `OuoReplay` | the recorder: `ScreenCapturer`, `ViewTreeBuilder` and `ReplayMaskPlan` (what is masked), `TouchObserver`, `OTLPReplayRecorder`. A stub on macOS |
| `OuoReplayCore` | what needs no UIKit: mask geometry, tile diffs and JPEGs, pacing, the replay stream and its OTLP envelope (`OTLP/`), `DiskQueue` (requests on disk, retried with backoff and `Retry-After`) |
| `OuoReplaySentryCore`, `OuoReplaySentryCoreObjC` | the video recorder |
| `OuoReplayObjC` | catches an Objective-C exception for Swift |
| `OuoCrash`, `OuoCrashCore` | async-signal-safe crash handlers (C), terminations, hangs, memory and network type |
| `OuoVitals`, `OuoVitalsCore` | process start, frames, the hang watchdog |

## Build and test

```bash
cd sdk/ios
swift build
./test.sh                                # everything that runs on macOS; `swift test` with Xcode installed
./test.sh --uikit <simulator udid>       # masking on real views
./test.sh --swift6                       # an app in Swift 6 language mode compiles against the SDK
node ../../tests/e2e/mobile-conformance/ios/run.mjs --build --udid <simulator udid> --ui uikit   # the whole SDK against a local stack
```

The last one is described in [its README](../../tests/e2e/mobile-conformance/ios/README.md). Install from a
checkout with `.package(path: "sdk/ios")`; the published package is the mirror `ouo11y/ouo11y-ios`, written
by the release workflow only.
