// The coexistence check: ouo in one app with Sentry, Firebase Performance and OpenTelemetry's URLSession
// instrumentation, all swizzling. Environment: ORDER=first|last (when ouo starts), CRASH=1, ECHO=<server url>.
// Writes Documents/coexist.json. Nothing leaves the Mac: Firebase's collection is off, Sentry talks to the local server.
import FirebaseCore
import FirebasePerformance
import OpenTelemetryApi
import OpenTelemetrySdk
import OuoSDK
import Sentry
import SwiftUI
import UIKit
import URLSessionInstrumentation

let env = ProcessInfo.processInfo.environment
let echo = env["ECHO"] ?? "http://127.0.0.1:47200"

/// Counts what each SDK saw.
final class Seen: @unchecked Sendable {
    static let shared = Seen()
    private let lock = NSLock()
    private var all: [String: [String]] = [:]
    func add(_ who: String, _ what: String) { lock.withLock { all[who, default: []].append(what) } }
    var value: [String: [String]] { lock.withLock { all } }
}

struct Spans: SpanProcessor {
    let isStartRequired = false, isEndRequired = true
    func onStart(parentContext: OpenTelemetryApi.SpanContext?, span: any ReadableSpan) {}
    func onEnd(span: any ReadableSpan) { Seen.shared.add("otel", span.toSpanData().attributes["url.full"]?.description ?? span.toSpanData().attributes["http.url"]?.description ?? "?") }
    func shutdown(explicitTimeout: TimeInterval?) {}
    func forceFlush(timeout: TimeInterval?) {}
}

enum SDKs {
    static var instrumentation: URLSessionInstrumentation?

    static func ouo() {
        let c = OuoConfig(endpoint: echo + "/ouo", projectId: "demo", projectToken: "pt_dev_demo_0000000000000000", serviceName: "coexist")
        c.tracing.propagateTo = [echo]
        c.replay.enabled = true
        c.beforeSend = { r in
            if r.isSpan, let u = r.attributes["url.full"] as? String { Seen.shared.add("ouo", u) }
            if r.name == "exception" { Seen.shared.add("ouo_exceptions", "\(r.attributes["exception.type"] ?? "")") }
            if r.name.contains("navigation") { Seen.shared.add("ouo_screens", r.body) }
            return r
        }
        Ouo.start(c)
    }

    static func others() {
        let o = FirebaseOptions(googleAppID: "1:1:ios:0000000000000000", gcmSenderID: "1")
        o.projectID = "none"
        o.apiKey = "AIzaSy" + String(repeating: "0", count: 33)
        FirebaseConfiguration.shared.setLoggerLevel(.min)
        FirebaseApp.configure(options: o)
        Performance.sharedInstance().isDataCollectionEnabled = false
        Performance.sharedInstance().isInstrumentationEnabled = true
        SentrySDK.start { s in
            s.dsn = echo.replacingOccurrences(of: "http://", with: "http://pub@") + "/1"
            s.tracesSampleRate = 1
            s.beforeBreadcrumb = { b in
                if b.category == "http", let u = b.data?["url"] as? String { Seen.shared.add("sentry", u) }
                return b
            }
            s.onCrashedLastRun = { _ in Seen.shared.add("sentry_crashed_last_run", "yes") }
        }
        OpenTelemetry.registerTracerProvider(tracerProvider: TracerProviderBuilder().add(spanProcessor: Spans()).build())
        instrumentation = URLSessionInstrumentation(configuration: URLSessionInstrumentationConfiguration(shouldInstrument: { !($0.url?.path.hasPrefix("/ouo") ?? false) && !($0.url?.path.hasPrefix("/api/1") ?? false) }))
    }
}

/// What the app itself got: each answer once, whole.
final class Client: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    let lock = NSLock()
    var body = Data(), finished = 0, responses = 0
    func urlSession(_ s: URLSession, dataTask: URLSessionDataTask, didReceive r: URLResponse) async -> URLSession.ResponseDisposition { lock.withLock { responses += 1 }; return .allow }
    func urlSession(_ s: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) { lock.withLock { body.append(data) } }
    func urlSession(_ s: URLSession, task: URLSessionTask, didCompleteWithError e: Error?) { lock.withLock { finished += 1 } }
}

@MainActor func checks() async -> [String: Any] {
    func url(_ p: String) -> URL { URL(string: "\(echo)/app/\(p)")! }
    func parents(_ d: Data?) -> Int { ((try? JSONSerialization.jsonObject(with: d ?? Data())) as? [String: Any])?["traceparent_count"] as? Int ?? -1 }
    var out: [String: Any] = [:]
    let n = 20
    var ok = 0, headers: [Int] = []
    for i in 0..<n {  // async
        if let (d, _) = try? await URLSession.shared.data(from: url("async-\(i)")) { ok += 1; headers.append(parents(d)) }
    }
    out["async_ok"] = ok
    let lock = NSLock()
    nonisolated(unsafe) var calls = 0, fromHandler: [Int] = []
    await withCheckedContinuation { done in  // completion handlers, all at once
        let g = DispatchGroup()
        for i in 0..<n {
            g.enter()
            URLSession.shared.dataTask(with: url("handler-\(i)")) { d, _, _ in
                lock.withLock { calls += 1; fromHandler.append(parents(d)) }
                g.leave()
            }.resume()
        }
        g.notify(queue: .main) { done.resume() }
    }
    out["handler_calls"] = calls
    let client = Client()
    let session = URLSession(configuration: .default, delegate: client, delegateQueue: nil)
    for i in 0..<n { session.dataTask(with: url("delegate-\(i)")).resume() }
    for _ in 0..<100 where client.lock.withLock({ client.finished }) < n { try? await Task.sleep(nanoseconds: 50_000_000) }
    out["delegate_finished"] = client.finished
    out["delegate_responses"] = client.responses
    // The app's own traceparent stays, whoever is installed.
    var r = URLRequest(url: url("own"))
    r.setValue("00-11111111111111111111111111111111-2222222222222222-01", forHTTPHeaderField: "traceparent")
    let own = try? await URLSession.shared.data(for: r).0
    out["own_traceparent"] = (((try? JSONSerialization.jsonObject(with: own ?? Data())) as? [String: Any])?["traceparent"] as? String) ?? ""
    out["traceparents_per_request"] = Array(Set(headers + fromHandler)).sorted()
    return out
}

final class Second: UIViewController { override func viewDidLoad() { super.viewDidLoad(); title = "Second"; view.backgroundColor = .systemTeal } }
final class First: UIViewController { override func viewDidLoad() { super.viewDidLoad(); title = "First"; view.backgroundColor = .systemBackground } }

final class AppDelegate: UIResponder, UIApplicationDelegate {
    var window: UIWindow?
    func application(_ app: UIApplication, didFinishLaunchingWithOptions o: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        if env["ORDER"] == "last" { SDKs.others(); SDKs.ouo() } else { SDKs.ouo(); SDKs.others() }
        return true
    }
    func application(_ a: UIApplication, configurationForConnecting s: UISceneSession, options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let c = UISceneConfiguration(name: nil, sessionRole: s.role)
        c.delegateClass = Scene.self
        return c
    }
}

final class Scene: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    func scene(_ scene: UIScene, willConnectTo s: UISceneSession, options: UIScene.ConnectionOptions) {
        let nav = UINavigationController(rootViewController: First())
        window = UIWindow(windowScene: scene as! UIWindowScene)
        window?.rootViewController = nav
        window?.makeKeyAndVisible()
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 1_500_000_000)
            if env["CRASH"] == "1" { UnsafeMutablePointer<Int>(bitPattern: 0x10)!.pointee = 1 }
            nav.pushViewController(Second(), animated: false)
            var out = await checks()
            try? await Task.sleep(nanoseconds: 1_500_000_000)
            out["seen"] = Seen.shared.value.mapValues(\.count)
            out["ouo_requests"] = (Seen.shared.value["ouo"] ?? []).filter { $0.contains("/app/") }.count
            out["ouo_running"] = Ouo.isRunning
            out["exceptions"] = Seen.shared.value["ouo_exceptions"] ?? []
            // ouo goes, the others and the app stay.
            await withCheckedContinuation { c in Ouo.shutdown { c.resume() } }
            let before = Seen.shared.value.mapValues(\.count)
            out["after_shutdown"] = await checks()
            let after = Seen.shared.value.mapValues(\.count)
            out["seen_after_shutdown"] = after.mapValues { $0 }.reduce(into: [String: Int]()) { $0[$1.key] = $1.value - (before[$1.key] ?? 0) }
            let f = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("coexist.json")
            try? JSONSerialization.data(withJSONObject: out, options: [.sortedKeys, .prettyPrinted]).write(to: f)
        }
    }
}

UIApplicationMain(CommandLine.argc, CommandLine.unsafeArgv, nil, NSStringFromClass(AppDelegate.self))
