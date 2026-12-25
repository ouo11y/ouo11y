# ouo11y for Android

Real user monitoring for native Android apps, in Kotlin or Java: sessions, crashes, hangs, vitals, screens, taps, requests with their backend trace, logs, feedback and masked session replay. Everything leaves the device as OTLP to your collector.

- minSdk 24, Kotlin 2.0 or newer (or Java only). No dependency but the Kotlin standard library.
- `Ouo.start` reads no file and makes no request on your thread.
- When the SDK fails, the app does not notice: see [Safety](#safety).

## Quickstart

1. Add the dependency. It is not on Maven Central yet ([releasing](../../docs/releasing.md)); until then build it with `./gradlew :sdk:publishReleasePublicationToMavenLocal` and add `mavenLocal()`.

   ```kotlin
   dependencies {
     implementation("io.github.ouo11y:ouo11y-android:0.1.0")
   }
   ```

2. Start it in `Application.onCreate`:

   ```kotlin
   class ShopApp : Application() {
     override fun onCreate() {
       super.onCreate()
       Ouo.start(this, OuoConfig(
         endpoint = "https://otlp.example.com",
         projectId = "shop",
         projectToken = BuildConfig.OUO_TOKEN,
         serviceName = "shop-android",
       ).apply {
         environment = "production"
         propagateTo = listOf("https://api.example.com")
         replaySampleRate = 0.1
         replayOnErrorSampleRate = 1.0
       })
     }
   }
   ```

3. Record your requests, once per client:

   ```kotlin
   val http = OkHttpClient.Builder().ouo().build()
   ```

In Java: `Ouo.start(this, config)`, `OuoOkHttp.install(builder)`; options are fields (`config.environment = "production"`).

The project token can only write. It ships inside your app, so treat it as public.

## What is recorded

| | Automatic | By hand |
|---|---|---|
| Sessions | start, end and its reason, 30 min idle, 15 min in the background, 4 h at most | `restartSession()`, `sessionId` |
| Crashes | uncaught exceptions; C and C++ crashes on Android 12+ (from the system's tombstone, on the next start) | |
| Terminations | killed in the foreground: memory, ANR, CPU (Android 11+) | |
| Hangs | main thread blocked for 2 s or more, with its stack | |
| Errors | what escapes `withSpan` | `captureError(e)` |
| Vitals | app start, time to initial display, slow and frozen frames per screen | `reportFullyDisplayed()` |
| Screens | Activities, Fragments | `navController.trackScreens()`, `trackScreen(name)` |
| Taps | tap, long press, swipe, rage taps, taps followed by an error | `setLabel(view, name)`, `Modifier.ouoLabel(name)`, `trackTap(name)` |
| Requests | OkHttp clients with `.ouo()` | `startRequest(method, url)` for any other client |
| Traces, logs, events | | `withSpan`, `startSpan`, `log`, `addEvent`, or the [OpenTelemetry API](#opentelemetry) |
| Feedback | | `feedback(message, contact, screenshot)` |

### Screens

An Activity or Fragment is named after its class. In a minified build R8 renames classes, so name them yourself, and return null for one that is only a host:

```kotlin
screenNamer = OuoScreenNamer { screen ->
  when (screen) {
    is CartActivity -> "Cart"
    is MainActivity -> null            // hosts a navigation graph
    else -> screen.javaClass.simpleName
  }
}
```

Navigation, Compose included:

```kotlin
val nav = rememberNavController()
LaunchedEffect(nav) { nav.trackScreens() }
```

### Taps

A tap is recorded under the name you gave the view, else its resource name, else its content description, else its type. Never its text. `tapLabels = false` keeps the type only.

### Users

```kotlin
Ouo.setUser("u-123", mapOf("plan" to "pro"))   // kept across starts until clearUser()
Ouo.setAttributes(mapOf("store" to "cairo-1")) // this run only
```

Both arrive as `ouo.attr.<key>` on every later record.

### OpenTelemetry

Code instrumented with the OpenTelemetry API can write through this SDK. Add `io.opentelemetry:opentelemetry-api` yourself:

```kotlin
val otel: OpenTelemetry = OuoOpenTelemetry.create()
```

It is never made global. Another OpenTelemetry SDK in the same app keeps working beside it.

## Privacy

- **Replay is masked** before a frame leaves memory: text, inputs, images and web views by default. If the SDK cannot tell what a view shows, it covers it. Password fields are covered whatever you set.

  | | Views | Compose |
  |---|---|---|
  | Cover | `Ouo.replay.mask(view)` or `android:tag="ouo-mask"` | `Modifier.ouoMask()` |
  | Show | `Ouo.replay.unmask(view)` or `android:tag="ouo-unmask"` | `Modifier.ouoUnmask()` |
  | Your own drawing (a `View` with `onDraw`, a `Canvas`, `drawBehind`), covered because it may be a signature | show it with `Ouo.replay.unmask(view)` | show it with `Modifier.ouoDecoration()` |
  | Never record a screen | `replayExcludeScreens = setOf("Payment*")` | the same |
  | Stop for a moment | `Ouo.replay.hideScreen()`, `showScreen()` | the same |

  Not covered, because the SDK cannot see it: what a view that *contains* other views draws itself, a custom `Drawable` set as a background, a view that was already in a `ViewOverlay` when recording began, a view that is added and animated out between two frames, and the picture of a leaving screen that some transitions fade out (`androidx.transition`, `MaterialContainerTransform`, shared elements). Use `mask` or `hideScreen()` there.

- **URLs** lose credentials, fragments and every query value before they are recorded. Keep some with `urlQueryAllow`.
- **Consent**: with `consentRequired = true` nothing is written or sent until `Ouo.setConsent(true)`. `setConsent(false)` deletes what was not sent. Until the answer, the app's own requests to `propagateTo` do carry a `traceparent` (ids that are random for each request and stored nowhere), and never `baggage`.
- **`beforeSend`** sees every record last (a failed span's error message is its `body`) and can change or drop it.

## Safety

- Every call and callback runs behind one guard. An internal error is swallowed and counted; after 20 the SDK removes its hooks and stays off.
- Your thread only takes the time and hands the record over. Files, encoding and sending happen on background threads.
- A session starts when the app comes to the front. What is recorded before that in a process a push or a job started, or after the session ended, is dropped and counted. Unhandled errors are kept.
- Memory and disk are bounded: 2,048 queued records, 5 MB and 500 requests on disk, the oldest dropped first and unhandled errors last. What is dropped is counted and reported.
- Other crash reporters and window callbacks keep their place in the chain, before and after `shutdown`.
- Each process of a multi-process app has its own session and files.
- Headers you set are never replaced. A host that is not in `propagateTo` gets none, after a redirect too.

Measured overhead and what was tested: [report](../../project/agents/sdk-android/reports/android-sdk.html).

## Limits

- No bytecode instrumentation: an OkHttp client without `.ouo()` is not recorded.
- `withSpan` is active on its thread. In a coroutine that suspends use `startSpan` and pass `parent`.
- Native crashes need Android 12, terminations Android 11.
- Stack traces of a minified app are obfuscated. Upload of R8 mappings is separate work (checklist N110).
- `replayMode = OuoReplayMode.VIDEO` needs Android 8; below it there is no replay. The default, `FRAMES`, works everywhere.
- `FLAG_SECURE` does not keep a window out of the replay. It is masked like any other; exclude the screen if it must not be recorded at all.
- Drawing outside a Compose element's bounds is not covered by its mask.
- Video, maps and camera previews (`SurfaceView`, `TextureView`) are covered in replay as images are (`replayMaskImages`, on by default).
- React Native apps use [`@ouo11y/react-native`](../react-native/README.md), which compiles these sources in. Both in one app do not build.

## How it is built

| Module | What it holds |
|---|---|
| `sdk` | `Ouo`, the Android hooks, the optional integrations; compiled with the sources of all others into the AAR |
| `sdk-core` | Every rule without Android: sessions, sampling, consent, pipeline, OTLP, outbox, vitals, frustration, replay plan |
| `signals-core`, `signals` | Uncaught exceptions, hangs, terminations, tombstones, frames, app start |
| `replay-core`, `replay`, `replay-sentry-core` | Capture, masking, chunks and their delivery |
| `sample` | The golden app of the [conformance suite](../../tests/e2e/mobile-conformance/README.md) and the overhead benchmark |

`@ouo11y/react-native` vendors the `signals` and `replay` modules (`sdk/react-native/scripts/sync-android.mjs`): they take no new dependency.

```bash
cd sdk/android
./gradlew :replay-core:test :signals-core:test :sdk-core:test      # JVM, seconds
./gradlew :sdk:connectedDebugAndroidTest                           # an emulator, ANDROID_SERIAL
./gradlew :sample:assembleRelease                                  # minified
node ../../tests/e2e/mobile-conformance/android/run.mjs --serial emulator-5554   # needs an ouo-env
```

JDK 17 and the Android SDK (platform 35, build-tools 35). CI runs the JVM tests, builds the minified sample and compiles the instrumented tests; emulator runs are by hand.

[Replay and signals internals](INTERNALS.md)
