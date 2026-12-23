import Foundation
import OuoReplay

/// What `Ouo.start` needs. The initializer's values are required; every option has the default of the
/// other ouo SDKs, and the groups and names are those of `@ouo11y/react-native`. Nothing here traps or
/// throws: a value out of range is clamped, and an unusable endpoint or credential leaves the SDK
/// off (`problem` says why). Times are in seconds. Swift and Objective-C.
@objc(OuoConfig)
@objcMembers
public final class OuoConfig: NSObject {
    /// Collector OTLP/HTTP base URL (`https://otel.example.com`, `http://localhost:4318`): logs and
    /// replay go to `/v1/logs`, spans to `/v1/traces`.
    public let endpoint: URL?
    /// The project credential, sent as `Authorization: Basic base64(projectId:projectToken)`.
    public let projectId: String
    public let projectToken: String
    /// `service.name`, for example `mobile-store`.
    public let serviceName: String
    /// `service.version`. Default: `CFBundleShortVersionString`.
    public var serviceVersion: String
    /// `deployment.environment.name`. Default `production`.
    public var environment = "production"
    /// The user, when known at start (`Ouo.setUser` later).
    public var userId: String?
    /// False: `start` does nothing at all. No hook, no file, no request.
    public var enabled = true

    public let session = OuoSessionOptions()
    public let tracing = OuoTracingOptions()
    public let replay = OuoReplayOptions()
    public let consent = OuoConsentOptions()
    public let privacy = OuoPrivacyOptions()
    public let errors = OuoErrorOptions()
    public let timeline = OuoTimelineOptions()
    public let vitals = OuoVitalsOptions()
    public let transport = OuoTransportOptions()

    /// Sees every event, log line and span before it is sent, after the SDK's own sanitising: return
    /// it (changed or not), or nil to drop it. Called on the thread that made the record, never on two
    /// records of one thread at once; an exception raised in it drops the record.
    public var beforeSend: (@Sendable (OuoRecord) -> OuoRecord?)?
    /// Sees every URL the SDK records, after credentials and query values were removed.
    public var sanitizeUrl: (@Sendable (String) -> String)?
    /// Extra resource attributes on everything sent. The SDK's own win.
    public var resourceAttributes: [String: Any] = [:]
    /// Internal errors after which the SDK turns itself off for the rest of the process. Default 20.
    public var selfDisableThreshold = Guard.defaultThreshold
    /// Log what the SDK does, with the prefix `[ouo]`. Off: the SDK logs nothing.
    public var debug = false

    @objc(initWithEndpoint:projectId:projectToken:serviceName:)
    public init(endpoint: URL?, projectId: String, projectToken: String, serviceName: String) {
        self.endpoint = endpoint
        self.projectId = projectId.trimmingCharacters(in: .whitespacesAndNewlines)
        self.projectToken = projectToken.trimmingCharacters(in: .whitespacesAndNewlines)
        self.serviceName = serviceName.trimmingCharacters(in: .whitespacesAndNewlines)
        self.serviceVersion = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0.0.0"
        super.init()
    }

    /// The endpoint as text, so an app needs no `URL(string:)!`.
    @objc(initWithEndpointString:projectId:projectToken:serviceName:)
    public convenience init(endpoint: String, projectId: String, projectToken: String, serviceName: String) {
        self.init(endpoint: URL(string: endpoint.trimmingCharacters(in: .whitespacesAndNewlines)), projectId: projectId, projectToken: projectToken, serviceName: serviceName)
    }

    /// Why `Ouo.start` would do nothing with this config; nil when it is usable. Never holds the token.
    public var problem: String? {
        guard let endpoint, let scheme = endpoint.scheme?.lowercased(), scheme == "http" || scheme == "https", let host = endpoint.host, !host.isEmpty else {
            return "endpoint must be an http(s) URL"
        }
        if endpoint.query != nil || endpoint.fragment != nil || endpoint.user != nil { return "endpoint must not have a query, a fragment or credentials" }
        if projectId.isEmpty || projectToken.isEmpty { return "projectId and projectToken are required" }
        if projectId.contains(":") { return "projectId must not contain \":\"" }
        if serviceName.isEmpty { return "serviceName is required" }
        return nil
    }
}

@objc(OuoSessionOptions) @objcMembers public final class OuoSessionOptions: NSObject {
    /// Fraction of sessions sent, 0 to 1, decided once per session. A session outside it still sends
    /// its crashes, terminations and at most 10 other unhandled errors. Default 1.
    public var sampleRate: Double = 1
    /// No activity for this long ends the session. Default 30 min, at least 1 min.
    public var inactivityTimeout: TimeInterval = 30 * 60
    /// In the background for longer than this ends the session. Default 15 min, at least 1 min.
    public var backgroundTimeout: TimeInterval = 15 * 60
    /// The longest session. Default 4 h, at most 24 h.
    public var maxDuration: TimeInterval = 4 * 60 * 60
}

@objc(OuoTracingOptions) @objcMembers public final class OuoTracingOptions: NSObject {
    /// URL prefixes whose requests get a `traceparent` header (never when the request has one).
    /// Matched at a boundary: `https://api.example.com` does not match `https://api.example.com.evil.net`.
    public var propagateTo: [String] = []
    /// Also send `baggage: session.id=…` to them. Default false.
    public var sessionBaggage = false
    /// URL prefixes that are not recorded. The SDK's own requests never are.
    public var ignoreUrls: [String] = []
    /// False: `URLSession` is not touched. Default true.
    public var requests = true
}

@objc(OuoReplayOptions) @objcMembers public final class OuoReplayOptions: NSObject {
    /// Record session replay. Default false.
    public var enabled = false
    /// `pixel/frames` (default) or `pixel/video`. Anything else leaves replay off.
    public var mode = "pixel/frames"
    /// `auto` (default), `session` (as the screen changes) or `navigation` (a frame per screen).
    public var cadence = "auto"
    /// Shortest time between two frames. Default 1 s.
    public var frameInterval: TimeInterval = 1
    /// Fraction of sampled sessions recorded from their start. Default 1.
    public var sampleRate: Double = 1
    /// Of the others: fraction that keep the last `bufferSeconds` and send them on the first
    /// unhandled error or `Ouo.replay.capture()`. Default 0.
    public var onErrorSampleRate: Double = 0
    public var bufferSeconds: TimeInterval = 60
    /// Everything is masked unless turned off here. Password fields are masked whatever these say.
    public var maskText = true
    public var maskInputs = true
    public var maskImages = true
    public var maskWebViews = true
    /// Screens never recorded: a name or path, or a prefix with a trailing `*`.
    public var excludeScreens: [String] = []
}

@objc(OuoConsentOptions) @objcMembers public final class OuoConsentOptions: NSObject {
    /// True: nothing is written to the device or sent before `Ouo.setConsent`. Default false.
    public var required = false
}

@objc(OuoPrivacyOptions) @objcMembers public final class OuoPrivacyOptions: NSObject {
    /// Query parameters whose values are kept in recorded URLs. All others read `REDACTED`.
    public var urlQueryAllow: [String] = []
    /// Keep the part after `#`. Default false.
    public var keepUrlFragment = false
}

@objc(OuoErrorOptions) @objcMembers public final class OuoErrorOptions: NSObject {
    /// Crashes, and terminations by the system in the foreground. Default true.
    public var nativeCrashes = true
    /// The main thread blocked for 2 s or more. Default true.
    public var hangs = true
}

@objc(OuoTimelineOptions) @objcMembers public final class OuoTimelineOptions: NSObject {
    /// Screens from UIKit view controllers. SwiftUI views use `.ouoScreen("Name")`. Default true.
    public var screens = true
    /// `ui.tap`, and the frustration events made from taps. Default true.
    public var taps = true
    /// Test ids on taps. False: only the view's type. Default true.
    public var tapLabels = true
    /// `app.lifecycle`. Default true.
    public var appLifecycle = true
    /// `http.request` for answered requests below 500. Default true.
    public var requests = true
}

@objc(OuoVitalsOptions) @objcMembers public final class OuoVitalsOptions: NSObject {
    /// App start, screen display times and frames. Default true.
    public var enabled = true
}

@objc(OuoTransportOptions) @objcMembers public final class OuoTransportOptions: NSObject {
    /// Unsent telemetry kept on the device. Default 5 MB; the oldest goes first, errors last.
    public var offlineMaxBytes = 5 * 1024 * 1024
    /// Longest request body before compression. Default 1 MiB.
    public var maxRequestBytes = 1024 * 1024
    /// How long `Ouo.shutdown` tries to send what is left. Default 2 s.
    public var shutdownDeadline: TimeInterval = 2
}

/// A record as `beforeSend` sees it.
@objc(OuoRecord) @objcMembers public final class OuoRecord: NSObject {
    /// True for a span, false for an event or a log line.
    public let isSpan: Bool
    /// The event's name (`exception`, `ui.tap`, `log`, …) or the span's.
    public let name: String
    /// The readable text; empty for a span.
    public var body: String
    /// Strings, numbers and booleans. `session.id` and `event.name` cannot be changed.
    public var attributes: [String: Any]

    init(isSpan: Bool, name: String, body: String, attributes: [String: Any]) {
        self.isSpan = isSpan
        self.name = name
        self.body = body
        self.attributes = attributes
    }
}

/// The config as `start` saw it, checked and clamped: an immutable copy, so an app changing
/// `OuoConfig` afterwards does not race with the threads that read it.
struct Settings {
    let endpoint: URL
    let projectId: String
    let projectToken: String
    let serviceName: String
    let serviceVersion: String
    let environment: String
    let userId: String?
    let sampleRate: Double
    let timeouts: SessionManager.Timeouts
    let propagateTo: [String]
    let sessionBaggage: Bool
    let ignoreUrls: [String]
    let traceRequests: Bool
    let replay: Replay?
    let consentRequired: Bool
    let sanitizer: URLSanitizer
    let nativeCrashes: Bool
    let hangs: Bool
    let screens: Bool
    let taps: Bool
    let tapLabels: Bool
    let lifecycleEvents: Bool
    let requestEvents: Bool
    let vitals: Bool
    let offlineMaxBytes: Int
    let maxRequestBytes: Int
    let shutdownDeadline: TimeInterval
    let beforeSend: ((OuoRecord) -> OuoRecord?)?
    let resourceAttributes: Attributes
    let selfDisableThreshold: Int
    let debug: Bool

    struct Replay {
        var mode: ReplayRecorderMode
        var cadence: ReplayMode
        var frameInterval: TimeInterval
        var sampleRate: Double
        var onErrorSampleRate: Double
        var bufferSeconds: Double
        var maskText: Bool, maskInputs: Bool, maskImages: Bool, maskWebViews: Bool
        var excludeScreens: [String]
    }

    /// Nil when the config is unusable (`OuoConfig.problem`).
    init?(_ c: OuoConfig) {
        guard c.problem == nil, let url = c.endpoint else { return nil }
        let log = Log(enabled: c.debug)
        func clamp(_ name: String, _ v: Double, _ range: ClosedRange<Double>, _ fallback: Double) -> Double {
            guard !v.isNaN else {
                log.warn("\(name) is not a number, using \(fallback)")
                return fallback
            }
            let out = min(max(v, range.lowerBound), range.upperBound)
            if out != v { log.warn("\(name) \(v) is out of range, using \(out)") }
            return out
        }
        func text(_ s: String, _ fallback: String) -> String {
            let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
            return t.isEmpty ? fallback : t
        }
        let day: Double = 24 * 3600
        endpoint = url
        projectId = c.projectId
        projectToken = c.projectToken
        serviceName = c.serviceName
        serviceVersion = text(c.serviceVersion, "0.0.0")
        environment = text(c.environment, "production")
        userId = c.userId
        sampleRate = clamp("session.sampleRate", c.session.sampleRate, 0...1, 1)
        timeouts = SessionManager.Timeouts(
            inactivity: clamp("session.inactivityTimeout", c.session.inactivityTimeout, 60...day, 30 * 60) * 1000,
            maxDuration: clamp("session.maxDuration", c.session.maxDuration, 60...day, 4 * 3600) * 1000,
            background: clamp("session.backgroundTimeout", c.session.backgroundTimeout, 60...day, 15 * 60) * 1000
        )
        propagateTo = c.tracing.propagateTo
        sessionBaggage = c.tracing.sessionBaggage
        ignoreUrls = c.tracing.ignoreUrls
        traceRequests = c.tracing.requests
        let r = c.replay
        if !r.enabled {
            replay = nil
        } else if let mode = ReplayRecorderMode(rawValue: r.mode), ReplayRecorderMode.supported.contains(mode) {
            replay = Replay(
                mode: mode, cadence: ReplayMode(rawValue: r.cadence) ?? .auto,
                frameInterval: clamp("replay.frameInterval", r.frameInterval, 0.2...60, 1),
                sampleRate: clamp("replay.sampleRate", r.sampleRate, 0...1, 1),
                onErrorSampleRate: clamp("replay.onErrorSampleRate", r.onErrorSampleRate, 0...1, 0),
                bufferSeconds: clamp("replay.bufferSeconds", r.bufferSeconds, 1...600, 60),
                maskText: r.maskText, maskInputs: r.maskInputs, maskImages: r.maskImages, maskWebViews: r.maskWebViews,
                excludeScreens: r.excludeScreens
            )
        } else {
            log.warn("replay.mode \"\(r.mode)\" cannot be recorded by this build: replay is off")
            replay = nil
        }
        consentRequired = c.consent.required
        sanitizer = URLSanitizer(queryAllow: Set(c.privacy.urlQueryAllow), keepFragment: c.privacy.keepUrlFragment, hook: c.sanitizeUrl)
        nativeCrashes = c.errors.nativeCrashes
        hangs = c.errors.hangs
        screens = c.timeline.screens
        taps = c.timeline.taps
        tapLabels = c.timeline.tapLabels
        lifecycleEvents = c.timeline.appLifecycle
        requestEvents = c.timeline.requests
        vitals = c.vitals.enabled
        offlineMaxBytes = min(max(c.transport.offlineMaxBytes, 64 * 1024), 100 * 1024 * 1024)
        maxRequestBytes = min(max(c.transport.maxRequestBytes, 16 * 1024), 4 * 1024 * 1024)
        shutdownDeadline = clamp("transport.shutdownDeadline", c.transport.shutdownDeadline, 0...30, 2)
        beforeSend = c.beforeSend
        resourceAttributes = Attributes(app: c.resourceAttributes)
        selfDisableThreshold = max(1, c.selfDisableThreshold)
        debug = c.debug
    }
}
