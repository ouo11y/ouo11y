import Foundation

/// Why a frame was captured (`docs/specs/mobile-replay.md`).
public enum FrameReason: String, Codable, Sendable {
    case timer
    case touch
    case navigation
    case resume
    /// The screen when the user sent feedback (mobile SDK spec C10): taken in every mode, a full
    /// image even when nothing changed, so the replay holds the screenshot at the feedback.
    case feedback
}

public enum TouchPhase: String, Codable, Sendable {
    case began
    case moved
    case ended
}

/// One touch sample in points of the unscaled viewport.
public struct Touch: Codable, Equatable, Sendable {
    public var ts: Int64
    public var x: Double
    public var y: Double
    public var phase: TouchPhase

    public init(ts: Int64, x: Double, y: Double, phase: TouchPhase) {
        self.ts = ts
        self.x = x
        self.y = y
        self.phase = phase
    }
}
