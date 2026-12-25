# Flutter and OpenTelemetry Dart findings (2026-12-23)
Method: pub.dev API, package archives, flutter/flutter + flutter/engine + dart-lang/sdk source at release tags, flutter/website source, GitHub API. Nothing was built or run on a device. "Inferred" marks my conclusions.

## Main conclusions
- Build a small internal OTLP core with an OTel-shaped facade. An official OTel Dart repo exists but has shipped nothing. The usable community SDK pulls in grpc and has 100+ open issues.
- Suggested floor: Flutter >=3.44 / Dart >=3.12, iOS 15, minSdk 24. It matches sentry_flutter and firebase_crashlytics and is what Flutter's built-in-Kotlin guide asks for. If older apps matter, >=3.41 is workable with PostHog's conditional Kotlin apply; UIScene plugin APIs need >=3.38.
- Both names are free today: `ouo11y_flutter` and `ouo11y` return 404. A name is not reserved until the first publish.

## 1. Flutter
**Current stable:** 3.50.4, Dart 3.14.4, 2026-12-21 (3.50.0 was 2026-11-11). [releases JSON](https://storage.googleapis.com/flutter_infra_release/releases/releases_macos.json)
**Cadence:** quarterly stable, monthly beta. 2027 targets: Feb, May, Aug, Nov. [archive](https://docs.flutter.dev/install/archive)
**Support policy:** I found no written N-1/LTS policy, only a compatibility (breaking-change) policy. In practice the old line stops at the next stable: last 3.47.x was 2026-10-29, last 3.38.x was the day 3.41.0 shipped. [policy](https://docs.flutter.dev/release/compatibility-policy)
**Supported OS now:** Android API 24-37, iOS 15-27. [platforms](https://docs.flutter.dev/reference/supported-platforms)

Declared minimums (latest version; iOS/Android read from the package archives):
| Plugin | Flutter / Dart | iOS | minSdk | Apple packaging |
|---|---|---|---|---|
| sentry_flutter 10.10.0 | 3.44 / 3.12 | 15 | 24 | SwiftPM only |
| firebase_crashlytics 6.2.0 | 3.44 / 3.12 | 15 | 24 | SwiftPM + podspec |
| posthog_flutter 6.7.0 | 3.41 / 3.6 | 15 | 23 | SwiftPM only |
| datadog_flutter_plugin 3.7.0 | 3.27 / 3.6 | 12 | 23 | SwiftPM + podspec |
So 2 of 4 need >=3.44, 3 of 4 need >=3.41 and iOS 15, and 2 of 4 dropped CocoaPods.

App template defaults (last patch of each line; source: `gradle_utils.dart`, iOS template, `features.dart`):
| Flutter | iOS | minSdk | Gradle / AGP / Kotlin | SwiftPM on stable | UIScene migration |
|---|---|---|---|---|---|
| 3.22 | 12 | 21 | 7.6.3 / 7.3.0 / 1.7.10 | none | - |
| 3.24 | 12 | 21 | 8.3 / 8.1.0 / 1.8.22 | master only | - |
| 3.27 | 12 | 21 | 8.3 / 8.1.0 / 1.8.22 | opt-in | - |
| 3.29 | 12 | 21 | 8.10.2 / 8.7.0 / 1.8.22 | opt-in | - |
| 3.32 | 12 | 21 | 8.12 / 8.7.3 / 2.1.0 | opt-in | - |
| 3.35 | 13 | 24 | 8.12 / 8.9.1 / 2.1.0 | opt-in | - |
| 3.38 | 13 | 24 | 8.14 / 8.11.1 / 2.2.20 | opt-in | opt-in |
| 3.41 | 13 | 24 | 8.14 / 8.11.1 / 2.2.20 | opt-in | default |
| 3.44 | 13 | 24 | 9.1.0 / 9.0.1 / 2.3.20 | default | default |
| 3.47 | 15 | 24 | 9.3.1 / 9.1.0 / 2.4.0 | default | default |
| 3.50 | 15 | 24 | 9.5.0 / 9.3.1 / 2.4.20 | default, warns if disabled | default |
3.50 also hard-fails below AGP 9.1.1 / Gradle 9.3.1 / KGP 2.4.10, and rejects AGP 10. [guide](https://docs.flutter.dev/release/breaking-changes/android-build-tool-minimum-versions)

- **Impeller, iOS:** default in all of 3.22+. The Info.plist opt-out is read up to 3.27 and gone from 3.29, so no Skia. [docs](https://docs.flutter.dev/perf/impeller)
- **Impeller, Android:** Skia default in 3.22/3.24; Impeller default on API 29+ from 3.27. In 3.50.4 source, API <29 and Vivante GPUs still get Skia GLES, and the manifest opt-out (`EnableImpeller=false`) still works, deprecated since 3.38. Support both renderers.
- **Merged platform/UI thread:** default on iOS and Android from 3.29; opt-out rejected from 3.38. Android also accepts `mergeAfterLaunch` in 3.50. Slow sync native work or FFI now blocks Dart UI, and the reverse. [docs](https://docs.flutter.dev/release/breaking-changes/macos-windows-merged-threads)
- **SwiftPM / CocoaPods:** plugins "should support both until further notice". CocoaPods trunk was planned read-only for 2026-12-02 and the CocoaPods site now says it is. I found no Flutter removal date, only that SwiftPM "will be required in a future version". A new native pod can no longer be published to trunk; an existing pod or source inside the plugin still works. [authors](https://docs.flutter.dev/packages-and-plugins/swift-package-manager/for-plugin-authors), [plan](https://blog.cocoapods.org/CocoaPods-Specs-Repo/)
- **Built-in Kotlin / AGP 9:** remove `kotlin-android` and `kotlinOptions`, add `kotlin { compilerOptions }`, set Flutter >=3.44. `android.builtInKotlin=true` needs 3.47+. KGP support will be removed later, no date found. PostHog applies KGP conditionally to keep 3.41. A Java-only plugin avoids all of this. [guide](https://docs.flutter.dev/release/breaking-changes/migrate-to-built-in-kotlin/for-plugin-authors)
  With built-in Kotlin, extra folders of Kotlin files must be in `main.kotlin.srcDirs`: the ones in `main.java.srcDirs` are not compiled, and only this mode shows it.
- **UIScene:** apps built with Xcode 27 without it fail to launch. Plugins that use lifecycle events adopt `FlutterSceneLifeCycleDelegate` and call `registrar.addSceneDelegate` (>=3.38), keeping `addApplicationDelegate` for old apps. Plugins that use none need no change. [guide](https://docs.flutter.dev/release/breaking-changes/uiscenedelegate)
- **Embedding API:** Android v1 embedding and `PluginRegistry.Registrar` were removed in 3.29; use `FlutterPlugin` + `ActivityAware`. iOS `FlutterPluginRegistrar` remains and gained `viewController` in 3.38. [v1 removal](https://docs.flutter.dev/release/breaking-changes/v1-android-embedding)

## 2. OpenTelemetry Dart
**Official:** [open-telemetry/opentelemetry-dart](https://github.com/open-telemetry/opentelemetry-dart), created 2026-09-05; SIG formed ([#3517](https://github.com/open-telemetry/community/pull/3517)). README: "scaffolds with no public API yet, and nothing here is released"; maintainers "TODO". The Dartastic donation ([#2718](https://github.com/open-telemetry/community/issues/2718)) is still open and the code is not imported ([#21](https://github.com/open-telemetry/opentelemetry-dart/issues/21)). The [plan](https://github.com/open-telemetry/opentelemetry-dart/blob/main/docs/design/packages.md) splits api, sdk, semantics, proto, otlp, otlp_http, otlp_grpc and a Flutter entry point.

| Package | Latest | Owner | Signals | Direct deps of note | Downloads/30d |
|---|---|---|---|---|---|
| dartastic_opentelemetry | 0.12.0 and 1.1.0-beta.17, both 2026-10-11 | Mindful Software (dartastic.io) | traces, metrics, logs | grpc, protobuf, fixnum, http, web, synchronized | 127,734 |
| dartastic_opentelemetry_api | 0.12.0, 2026-10-08 | same | API only | fixnum, web, collection, meta | 131,595 |
| flutterrific_opentelemetry | 0.4.0, 2026-04-06 | same | Flutter layer | dartastic SDK, go_router ^14.8.1, uuid | 9,767 |
| opentelemetry_wk | 0.18.11, 2026-10-08 | Workiva | traces beta, metrics alpha, no logs | protobuf, fixnum, http, quiver, logging | 113,823 |
| opentelemetry | 0.18.11+1, 2026-10-14 | dartastic.io publisher | shim over opentelemetry_wk; 1.0.0-beta.17 re-exports Dartastic | - | 121,308 |
| opentelemetry_logging | 0.7.0, 2026-03-06 | chimerapps.com | logs (by name; not checked) | grpc, protobuf, http, fixnum | 2,487 |
| flutter_otel | 0.1.9, 2026-10-25 | cedricziel | traces, metrics, logs over OTLP/HTTP JSON | http, uuid, own api/sdk split | 2,708 |
- `opentelemetry_api` / `opentelemetry_sdk` on pub.dev are discontinued 2022 prereleases, now held by dartastic.io.
- Licences: Apache-2.0 for Dartastic, its API and Workiva. flutter_otel: Apache-2.0. opentelemetry_logging: MIT. pub.dev could not identify flutterrific's.
- Dartastic: API and SDK are separate packages; one dominant author (148 commits, next 10); same vendor sells a competing Flutter RUM product.
- Dartastic breaks API between betas (1.1.0-beta.17 lists several BREAKING items). flutterrific's go_router ^14 pin conflicts with apps on 15-18.
- Open Dartastic issues that matter to a host app: batch processor never exports on reaching batch size (#135), Retry-After ignored (#227, #316), exporters throw after shutdown (#231), getTracer/getLogger throw after shutdown (#137, #177), Counter.add throws on negatives (#168), attribute limits not enforced (#237), no metric cardinality limit (#155). [issues](https://github.com/MindfulSoftwareLLC/dartastic_opentelemetry/issues)

**Recommendation: internal core.** Follow OTel names (Tracer/Span/Logger/Meter, SpanContext, Resource, W3C propagation) and semantic conventions, export OTLP/HTTP, and keep it private or experimental. OTLP/HTTP JSON needs no protobuf or fixnum dependency; a small hand-written protobuf writer is the later option if payload size matters. Do not expose any third-party OTel type in the public API. Revisit when official `opentelemetry_api` reaches a stable release; then add an adapter package.

## 3. Names
`GET https://pub.dev/api/packages/ouo11y_flutter` -> 404. `.../ouo11y` -> 404. Queried only.

## 4. Dart and engine details
- **Build ID:** `NativeRuntime.buildId` in `dart:developer`, `@Since('3.1')`, `String?` lowercase hex, AOT only (null in debug/JIT). Android falls back to the ELF GNU build ID, iOS to the Mach-O `LC_UUID` (hex, no dashes), but both first use an ID embedded in the snapshot image. Check on a device that it equals the dSYM UUID. No public C `Dart_BuildId` found in `dart_api.h`; the exported symbol is `kDartSnapshotBuildId`. [API](https://api.dart.dev/dart-developer/NativeRuntime/buildId.html)
- **gzip:** `dart:io` has `gzip` / `GZipCodec(level:)`, no package needed; not on web. `encode` is synchronous, so run large batches in an isolate (inferred).
- **PlatformDispatcher.onError:** root-isolate unhandled errors only; return true = handled, false = engine fallback (e.g. stderr). It runs in the zone where it was set, and a throw inside it counts as unhandled. Child isolates need their own error listeners. Chain the previous handler and return its value; keep `FlutterError.onError` separately for framework errors (inferred).
- **FrameTiming:** buildDuration, rasterDuration, vsyncOverhead, totalSpan, layer/picture cache count and bytes, frameNumber, `timestampInMicroseconds(phase)` with phases vsyncStart, buildStart, buildFinish, rasterStart, rasterFinish, rasterFinishWallTime. Use `SchedulerBinding.addTimingsCallback`; release batches about every 1 s, documented cost <0.1 ms per second.
- **SemanticsBinding:** `semanticsEnabled`, `addSemanticsEnabledListener`, `ensureSemantics()` (returns a handle to dispose), `addSemanticsActionListener`. `ensureSemantics` turns on tree building for the whole app, so an SDK should not hold it (inferred).
- **Multi-view:** iterate `PlatformDispatcher.views` / `view(id:)`; `implicitView` is nullable.
- **Capture:** `RenderRepaintBoundary.toImage` -> `OffsetLayer.toImage` -> `Scene.toImage`. The scene is built on the UI thread and rasterized on the raster thread, so it competes with frames; PNG encoding runs on the IO thread. `toImageSync` returns at once but still rasterizes there, stays on the GPU, and reports failure only when drawn. `toImage` asserts `!debugNeedsPaint`. No official cost figures found: measure.
- **Open Impeller capture bugs:** SIGSEGV in `RepaintBoundary.toImage` on Android GLES ([198807](https://github.com/flutter/flutter/issues/198807)); SIGSEGV in `toByteData` on GLES ([195319](https://github.com/flutter/flutter/issues/195319)); GPU hang with 4096x4096 `toImageSync` on Adreno 610 ([195750](https://github.com/flutter/flutter/issues/195750)); magenta `toImageSync` on iOS when the GPU is disabled ([191255](https://github.com/flutter/flutter/issues/191255)); new texture per `toImageSync` call ([193941](https://github.com/flutter/flutter/issues/193941)). For host stability: capture small, only in foreground, prefer `toImage`, and have a remote kill switch or a wireframe mode.

## 5. pub.dev publishing ([docs](https://dart.dev/tools/pub/automated-publishing))
1. Owner publishes the first version by hand with `dart pub publish` (Google sign-in). Automation works only for existing packages.
2. Optional but advised: create a verified publisher (domain verified through Google Search Console) and transfer the package. OIDC needs only an uploader or a publisher admin.
3. Package Admin tab -> Automated publishing -> enable GitHub Actions; set `org/repo` and a tag pattern containing `{{version}}`. For a monorepo: `ouo11y_flutter-v{{version}}`.
4. Workflow triggered by that **tag push** only, with `permissions: id-token: write`, using `dart-lang/setup-dart/.github/workflows/publish.yml@v1` and `working-directory`. Tag version must equal the pubspec version. No stored secret.
5. Hardening: require a GitHub environment (e.g. `pub.dev`) with reviewers, plus tag protection.

## 6. Navigation and HTTP
**go_router 18.2.1** (Flutter >=3.44; 17 needs 3.29, 16 needs 3.27, 15 needs 3.22):
- A `NavigatorObserver` sees only `route.settings`: `name` = `state.name ?? state.path` (that route's own segment, not the full pattern), `arguments` = path + query parameters. Treat arguments as possible PII. Custom `pageBuilder` pages carry only what the app sets.
- Full pattern: `GoRouter.state.fullPath` (e.g. `/family/:fid`), or listen to `router.routerDelegate` and read `currentConfiguration.fullPath`. `fullPath` skips imperatively pushed matches (`push`), so read `state`, or the last match, for those.
- `notifyRootObserver` (default true) forwards shell navigation to root observers.
- Suggested (inferred): a dependency-free observer with a `routeNameExtractor` callback, plus a documented go_router snippet. Avoid a hard go_router dependency: it had four majors since April 2025. `didChangeTop` gives the visible route.

**Dio 5.11.1:** interceptors have `onRequest/onResponse/onError`, each must call `handler.next/resolve/reject`. An earlier interceptor can short-circuit, and retries can hide attempts. sentry_dio instead wraps `dio.httpClientAdapter` (one span per real network attempt, headers injected there) and says to call it last. Copy that.
**package:http 1.7.0:** wrap with a `BaseClient` subclass overriding `send()`; end the span when the response stream finishes. `runWithClient` is zone-based, and its docs warn Flutter does not guarantee callback zones.
**Global option:** `HttpOverrides.global` covers dart:io traffic (including Dio and http defaults) but is process-wide and may be owned by the app. Keep it opt-in, chain the previous one, and avoid double counting. It misses cronet_http / cupertino_http (inferred).

## Not verified
Runtime behaviour on devices, buildId vs dSYM match, capture cost, Dartastic performance and full transitive dependency trees, and whether 0.12.0 and 1.1.0-beta.17 have the same content.
