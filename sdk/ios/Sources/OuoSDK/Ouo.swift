import Foundation
import OuoCrash

/// Severity of `Ouo.log` lines.
@objc(OuoLogLevel)
public enum OuoLogLevel: Int, Sendable {
    case trace, debug, info, warn, error, fatal

    /// OTLP `severityNumber` and `severityText`.
    var number: Int { [1, 5, 9, 13, 17, 21][rawValue] }
    var text: String { ["TRACE", "DEBUG", "INFO", "WARN", "ERROR", "FATAL"][rawValue] }
}

/// The ouo SDK for native iOS apps (UIKit and SwiftUI, Swift and Objective-C): sessions, crashes,
/// hangs, terminations, vitals, network spans, replay and the span and log API, sent as OTLP to the
/// ouo collector (docs/specs/mobile-sdk.md, ADR-0034).
///
/// Call `Ouo.start` once, as early as possible (`application(_:didFinishLaunchingWithOptions:)` or
/// `App.init`). Every call is safe from any thread, never throws, and does nothing while the SDK is
/// not running.
@objc(Ouo)
@objcMembers
public final class Ouo: NSObject {
    /// `ouo.sdk.name` and `ouo.sdk.version`.
    public static let sdkName = "ouo11y-ios"
    public static let sdkVersion = "0.3.0" // x-release-please-version

    /// Session replay controls.
    public static let replay = OuoReplayControls()

    /// A namespace: the API is static.
    private override init() {}

    // MARK: - start and stop

    /// Starts the SDK. Returns false, and does nothing, when it is running already, `config` is
    /// disabled or unusable (`config.problem`), the process is an app extension, or the SDK turned
    /// itself off earlier in this process.
    @discardableResult
    public static func start(_ config: OuoConfig) -> Bool {
        let log = Log(enabled: config.debug)
        // Refusals first: a refused start leaves the next one free.
        guard config.enabled else { return false }
        guard let settings = Settings(config) else {
            log.warn("Ouo.start: \(config.problem ?? "unusable config"), nothing is recorded")
            return false
        }
        // Extensions have no UIApplication and their own short lifecycle: not supported.
        guard !isAppExtension(bundleURL()) else {
            log.warn("Ouo.start: app extensions are not supported, nothing is recorded")
            return false
        }
        guard Runtime.start(settings, directory: baseDirectory) else {
            log.warn("Ouo.start: already running, or turned off after errors in this process")
            return false
        }
        return true
    }

    /// Whether the SDK is running.
    public static var isRunning: Bool { Runtime.current != nil }

    /// Ends the session, sends what it can for `transport.shutdownDeadline` and stops: hooks pass
    /// through, observers and handlers are removed. `completion` runs on the main thread. What was
    /// not sent stays on the device for the next start. `Ouo.start` works again afterwards.
    @objc(shutdownWithCompletion:)
    public static func shutdown(completion: (() -> Void)? = nil) {
        Runtime.shutdown { onMain(completion) }
    }

    /// Writes everything pending to disk and tries to send it; `completion` runs on the main thread
    /// once nothing is left or the collector could not be reached.
    @objc(flushWithCompletion:)
    public static func flush(completion: (() -> Void)? = nil) {
        guard let r = Runtime.current else { return onMain(completion) }
        r.flush { onMain(completion) }
    }

    /// Whether the user allows telemetry, and session replay. With `consent.required` nothing is
    /// written or sent until telemetry is allowed; what was recorded before waits in memory. Not
    /// allowed: recording stops and everything not sent yet is deleted, the user and the session too.
    /// The SDK does not remember the answer: pass it at every launch.
    public static func setConsent(telemetry: Bool, replay: Bool) {
        with("setConsent") { $0.core.setConsent(telemetry: telemetry, replay: replay) }
    }

    // MARK: - session and user

    /// The current `session.id`; nil when there is no session.
    public static var sessionId: String? { value("sessionId", nil) { $0.core.sessionId } }
    /// The id of the last `setUser`.
    public static var userId: String? { value("userId", nil) { $0.core.userId } }

    /// What the SDK puts on its own records about the session and the user, for an app that sends
    /// spans or logs with another OpenTelemetry SDK. Read it when a span starts: sessions change.
    public static var sessionAttributes: [String: Any] {
        value("sessionAttributes", [:]) { $0.core.spanStart().attributes.mapValues(\.any) }
    }

    /// Ends the session (`manual`) and starts a new one.
    public static func restartSession() { with("restartSession") { $0.core.restartSession() } }
    /// Counts as use of the app, for activity the SDK cannot see (a video, a game controller).
    public static func recordActivity() { with("recordActivity") { $0.core.activity() } }

    /// Identifies the user from now on, kept across launches. The session goes on.
    public static func setUser(_ userId: String) { setUser(userId, attributes: nil) }
    /// With attributes (`ouo.attr.<key>`): letters, digits and `_`, at most 40 characters and 20 keys;
    /// strings (cut to 128 characters), numbers and booleans. Nil keeps the same user's.
    public static func setUser(_ userId: String, attributes: [String: Any]?) {
        with("setUser") { $0.core.setUser(userId, attributes: attributes) }
    }

    /// Logout: no user from now on. The session goes on; `restartSession` starts a new one.
    public static func clearUser() { with("clearUser") { $0.core.clearUser() } }

    /// Adds `ouo.attr.<key>` to everything recorded from now on, until the app exits (a cohort, an
    /// experiment, a store). The rules of `setUser`'s attributes; these win over the user's.
    public static func setAttributes(_ attributes: [String: Any]) { with("setAttributes") { $0.core.setAttributes(attributes) } }
    public static func removeAttribute(_ key: String) { with("removeAttribute") { $0.core.removeAttribute(key) } }

    /// Attributes put as they are on everything recorded from now on; replaces the ones set before.
    public static func setGlobalAttributes(_ attributes: [String: Any]) { with("setGlobalAttributes") { $0.core.setGlobalAttributes(attributes) } }

    // MARK: - records

    /// An event of the app, for example a funnel step: a log record with `event.name`.
    @objc(recordEvent:attributes:body:)
    public static func recordEvent(_ name: String, attributes: [String: Any]? = nil, body: String? = nil) {
        with("recordEvent") { $0.core.customEvent(name, attributes, body: body) }
    }

    /// An error the app handled, with the stack of this call. `ouo.exception.handled: false` in
    /// `attributes` reports it as unhandled, `ouo.exception.fingerprint` groups it.
    @objc(recordError:attributes:)
    public static func recordException(_ error: Error, attributes: [String: Any]? = nil) {
        let stack = Stack.current(skipping: 1)
        with("recordException") {
            let ns = error as NSError
            let (type, message) = Swift.type(of: error) is NSError.Type
                ? ("\(ns.domain) \(ns.code)", ns.localizedDescription)
                : (String(reflecting: Swift.type(of: error)), String(describing: error))
            $0.core.recordException(type: type, message: message, attrs: attributes, stack: stack)
        }
    }

    /// A caught `NSException`, with the stack it was raised at (else this call's).
    @objc(recordException:attributes:)
    public static func recordException(_ exception: NSException, attributes: [String: Any]? = nil) {
        let here = Stack.current(skipping: 1)
        with("recordException") {
            let raised = exception.callStackReturnAddresses.map { UInt($0.uintValue) }
            let stack = raised.isEmpty ? here : Stack.fields(OuoCrash.stackFields(raised))
            $0.core.recordException(type: exception.name.rawValue, message: exception.reason ?? "", attrs: attributes, stack: stack)
        }
    }

    /// A log line with the active span's trace.
    @objc(log:message:attributes:)
    public static func log(_ level: OuoLogLevel, _ message: String, attributes: [String: Any]? = nil) {
        with("log") { $0.core.logLine(level, message, $0.core.accept(attributes)) }
    }

    /// A screen is showing, by name (`Cart`) or path (`/shop/cart`): one `navigation` per change and
    /// its display time. UIKit view controllers are seen by themselves and SwiftUI views with
    /// `.ouoScreen("Cart")`; call this for screens neither can see.
    @objc(trackNavigation:attributes:)
    public static func trackNavigation(_ screen: String, attributes: [String: Any]? = nil) {
        with("trackNavigation") { $0.core.trackScreen(screen, attributes: $0.core.accept(attributes)) }
    }

    /// The current screen's content is there: its `ouo.screen.display` gets the time to full display.
    public static func reportFullyDisplayed() { with("reportFullyDisplayed") { $0.core.reportFullyDisplayed() } }

    /// A tap the SDK cannot name (a custom gesture): `ui.tap` on the current screen with this target.
    /// SwiftUI views: `.ouoTapTarget("buy")`.
    public static func trackTap(_ target: String) {
        with("trackTap") { $0.core.tap(target: target, path: nil, viewType: nil, gesture: "tap", at: $0.core.now(), screen: $0.core.screenName) }
    }

    /// Feedback of the user: the text and how to reach them, as the app passes them. Returns its id,
    /// nil when nothing was recorded. With `screenshot`, and replay recording, the replay gets a
    /// masked frame of the screen as it is now.
    @objc(feedback:contact:screenshot:)
    @discardableResult
    public static func feedback(_ message: String, contact: String? = nil, screenshot: Bool = false) -> String? {
        value("feedback", nil) { r in
            // First: this may start a new session, which may not record.
            r.core.activity()
            let recording = screenshot && (r.replay?.isRecording ?? false)
            let id = r.core.feedback(message: message, contact: contact, screenshot: recording)
            // After the record: the frame is the screen the feedback is about.
            if recording, id != nil { r.replay?.frameForFeedback() }
            return id
        }
    }

    // MARK: - spans

    /// Starts a span, a child of the active `withSpan` span. End it with `end()`.
    @objc(startSpan:attributes:)
    public static func startSpan(_ name: String, attributes: [String: Any]? = nil) -> OuoSpan {
        makeSpan(name, attributes, OuoSpan.active?.trace)
    }

    /// Starts a span that continues the trace of a W3C `traceparent` header (another SDK's span, a
    /// push message). An invalid header starts a new trace.
    @objc(startSpan:attributes:traceparent:)
    public static func startSpan(_ name: String, attributes: [String: Any]? = nil, traceparent: String) -> OuoSpan {
        makeSpan(name, attributes, Trace(header: traceparent))
    }

    private static func makeSpan(_ name: String, _ attributes: [String: Any]?, _ parent: Trace?) -> OuoSpan {
        let c = Runtime.current?.core
        return OuoSpan(core: c, name: name.isEmpty ? "span" : name, kind: .internal, attributes: c?.accept(attributes) ?? [:], parent: parent, start: c?.now() ?? 0)
    }

    /// Runs `body` inside a span: requests, logs, errors and spans meanwhile join its trace. The span
    /// ends when `body` returns, failed when it throws.
    public static func withSpan<T>(_ name: String, attributes: [String: Any]? = nil, _ body: (OuoSpan) throws -> T) rethrows -> T {
        let span = startSpan(name, attributes: attributes)
        defer { span.end() }
        do {
            return try OuoSpan.$active.withValue(span) { try body(span) }
        } catch {
            span.setError(String(describing: error))
            throw error
        }
    }

    #if compiler(>=6.0)
    /// The same for `async` code. `body` runs where the caller does (a `@MainActor` class's stays there).
    public static func withSpan<T>(_ name: String, attributes: [String: Any]? = nil, isolation: isolated (any Actor)? = #isolation, _ body: (OuoSpan) async throws -> T) async rethrows -> T {
        let span = startSpan(name, attributes: attributes)
        defer { span.end() }
        do {
            return try await OuoSpan.$active.withValue(span, operation: { try await body(span) }, isolation: isolation)
        } catch {
            span.setError(String(describing: error))
            throw error
        }
    }
    #else
    /// The same for `async` code.
    public static func withSpan<T>(_ name: String, attributes: [String: Any]? = nil, _ body: (OuoSpan) async throws -> T) async rethrows -> T {
        let span = startSpan(name, attributes: attributes)
        defer { span.end() }
        do {
            return try await OuoSpan.$active.withValue(span) { try await body(span) }
        } catch {
            span.setError(String(describing: error))
            throw error
        }
    }
    #endif

    @objc(withSpan:attributes:block:)
    public static func withSpanObjC(_ name: String, attributes: [String: Any]?, block: (OuoSpan) -> Void) {
        withSpan(name, attributes: attributes, block)
    }

    // MARK: - names of 0.3

    /// `recordEvent`.
    public static func addEvent(_ name: String, attributes: [String: Any]? = nil) { recordEvent(name, attributes: attributes) }
    /// `recordException`.
    @objc(captureError:attributes:)
    public static func captureError(_ error: Error, attributes: [String: Any]? = nil) { recordException(error, attributes: attributes) }
    /// `recordException`.
    @objc(captureException:attributes:)
    public static func captureException(_ exception: NSException, attributes: [String: Any]? = nil) { recordException(exception, attributes: attributes) }
    /// `trackNavigation`.
    public static func trackScreen(_ name: String) { trackNavigation(name) }

    // MARK: - internals

    /// Runs `body` with the running SDK; what goes wrong in it stays in it.
    static func with(_ seam: String, _ body: (Runtime) -> Void) {
        guard let r = Runtime.current else { return }
        r.core.guardian.run(seam) { body(r) }
    }

    static func value<T>(_ seam: String, _ fallback: T, _ body: (Runtime) -> T) -> T {
        guard let r = Runtime.current else { return fallback }
        return r.core.guardian.value(seam, fallback) { body(r) }
    }

    private static func onMain(_ body: (() -> Void)?) {
        if let body { DispatchQueue.main.async(execute: body) }
    }

    /// `Library/Application Support/ouo/sdk`. Made, and excluded from backups, at the first write.
    static var baseDirectory: URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first ?? URL(fileURLWithPath: NSTemporaryDirectory())
        return base.appendingPathComponent("ouo/sdk", isDirectory: true)
    }

    static func isAppExtension(_ bundleURL: URL) -> Bool { bundleURL.pathExtension == "appex" }
    /// The main bundle's URL; replaced in tests.
    nonisolated(unsafe) static var bundleURL: () -> URL = { Bundle.main.bundleURL }
}

/// `Ouo.replay`. Does nothing while replay is off.
@objc(OuoReplayControls)
@objcMembers
public final class OuoReplayControls: NSObject, Sendable {
    override init() {}

    public var isRecording: Bool { Ouo.value("replay.isRecording", false) { $0.replay?.isRecording ?? false } }
    /// Stops taking frames until `resume`.
    public func pause() { Ouo.with("replay.pause") { $0.replay?.pause() } }
    public func resume() { Ouo.with("replay.resume") { $0.replay?.resume() } }
    /// Sends the buffer of a session kept by `replay.onErrorSampleRate` and records on.
    public func capture() { Ouo.with("replay.capture") { $0.replay?.capture("manual") } }
    /// The app shows something that must not be recorded, until `showScreen`. The timeline says so.
    public func hideScreen() { Ouo.with("replay.hideScreen") { $0.replay?.hideScreen() } }
    public func showScreen() { Ouo.with("replay.showScreen") { $0.replay?.showScreen() } }
}

#if canImport(UIKit)
import OuoReplay
import UIKit

public extension OuoReplayControls {
    /// Masks `view` in the replay, whatever the options say. SwiftUI: `.ouoMask()`.
    @MainActor func mask(_ view: UIView) { OuoReplay.mask(view) }
    /// Shows `view` and what is inside it. A mask inside it still masks, and a password field always is.
    @MainActor func unmask(_ view: UIView) { OuoReplay.unmask(view) }
}
#endif
