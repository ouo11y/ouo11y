import Foundation
@_exported import OuoReplayCore

/// Which recorder captures the replay (`OuoReplay.recorderKind`).
public enum ReplayRecorderKind: String, Sendable {
    /// ouo's own recorder: JPEG frames with tile patches (`ouo-frames/3`).
    case frames
    /// `replay.mode` `pixel/video` over OTLP (`ouo-video/1`): sentry-cocoa's recorder core
    /// (OuoReplaySentryCore) with ouo's masking, 1 frame/s H.264 segments of 5 s.
    case sentryVideo = "sentry-video"
}

/// Host configuration (docs/specs/mobile-replay.md, "Host API").
public struct OuoReplayConfig {
    /// Project id: the user name of the HTTP Basic credential sent on every request (ADR-0007).
    public var projectId: String
    /// Project token: the password of the Basic credential. Public by nature; the collector
    /// answers 401 without a valid pair.
    public var projectToken: String
    /// Called when a recording starts; must return the active `session.id`.
    public var sessionId: () -> String
    /// Where the replay goes, the recorder, the cadence and the buffer (ADR-0021 decision 5).
    public var otlp: ReplayOTLPOptions
    /// Shortest time between two frames of the `session` cadence. Default 1.
    public var frameInterval: TimeInterval
    /// Redact labels and React Native text. Default true.
    public var maskText: Bool
    /// Redact text inputs (`UITextField`, `UITextView`, RN inputs). Default true; independent
    /// of `maskText`, so inputs stay redacted when labels are shown.
    public var maskInputs: Bool
    public var maskImages: Bool
    public var maskWebViews: Bool
    /// Extra view class names to redact.
    public var maskClasses: Set<String>
    public var debug: Bool
    /// JPEG quality. Default 0.5.
    public var jpegQuality: Double
    /// Longest frame side in pixels. Default 1000.
    public var maxLongestSide: Double
    /// Holds what waits for the collector and the open stream's state (survives an outage and a kill).
    public var directory: URL

    var outboxURL: URL { directory.appendingPathComponent("outbox-otlp", isDirectory: true) }
    var stateURL: URL { directory.appendingPathComponent("open-stream.json") }

    public init(
        projectId: String,
        projectToken: String,
        sessionId: @escaping () -> String,
        otlp: ReplayOTLPOptions,
        frameInterval: TimeInterval = 1.0,
        maskText: Bool = true,
        maskInputs: Bool = true,
        maskImages: Bool = true,
        maskWebViews: Bool = true,
        maskClasses: Set<String> = [],
        debug: Bool = false,
        jpegQuality: Double = 0.5,
        maxLongestSide: Double = 1000,
        directory: URL = ReplayFolder.defaultURL
    ) {
        self.projectId = projectId
        self.projectToken = projectToken
        self.sessionId = sessionId
        self.otlp = otlp
        self.frameInterval = frameInterval
        self.maskText = maskText
        self.maskInputs = maskInputs
        self.maskImages = maskImages
        self.maskWebViews = maskWebViews
        self.maskClasses = maskClasses
        self.debug = debug
        self.jpegQuality = jpegQuality
        self.maxLongestSide = maxLongestSide
        self.directory = directory
    }

    /// `Basic base64("<projectId>:<projectToken>")`.
    public var authorization: String {
        ReplayDelivery.basicAuthorization(projectId: projectId, projectToken: projectToken)
    }

    public var redactionRules: RedactionRules {
        RedactionRules(maskText: maskText, maskInputs: maskInputs, maskImages: maskImages, maskWebViews: maskWebViews, extraClasses: maskClasses)
    }
}
