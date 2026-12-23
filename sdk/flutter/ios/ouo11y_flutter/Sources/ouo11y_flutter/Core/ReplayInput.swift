import CoreGraphics
import Foundation

/// What Dart passed, read without trusting it: a value of another type is nil, never a trap.
enum Args {
    private static let maxExact = 9_007_199_254_740_992.0

    static func string(_ value: Any?) -> String? { value as? String }

    static func number(_ value: Any?) -> Double? { ReplayOTLPOptions.number(value) }

    static func bool(_ value: Any?) -> Bool? { ReplayOTLPOptions.bool(value) }

    /// A whole number a double holds exactly.
    static func int(_ value: Any?) -> Int64? {
        guard let n = number(value), n == n.rounded(), abs(n) <= maxExact else { return nil }
        return Int64(n)
    }

    static func time(_ value: Any?) -> EpochMillis? {
        guard let n = number(value), n >= 0, n <= maxExact else { return nil }
        return EpochMillis(n)
    }
}

/// One finished, already masked picture from Dart: RGBA, 8 bits each, premultiplied.
struct Picture {
    static let maxSide: Int64 = 4096

    let pixels: Data
    let width: Int
    let height: Int
    /// Picture pixels per logical pixel.
    let scale: Double
    let reason: FrameReason
    let at: EpochMillis
    let keyframe: Bool

    /// Nil when anything does not fit: a wrong byte count read as an image would show garbage.
    init?(pixels: Data?, args: [String: Any]) {
        guard let pixels,
              let w = Args.int(args["width"]), let h = Args.int(args["height"]),
              (1...Self.maxSide).contains(w), (1...Self.maxSide).contains(h),
              Int64(pixels.count) == w * h * 4,
              let scale = Args.number(args["scale"]), scale > 0, scale <= 100,
              let reason = Args.string(args["reason"]),
              let at = Args.time(args["timestampMs"]),
              let keyframe = Args.bool(args["keyframe"]) else { return nil }
        self.pixels = pixels
        self.width = Int(w)
        self.height = Int(h)
        self.scale = scale
        self.reason = FrameReason(rawValue: reason) ?? .timer
        self.at = at
        self.keyframe = keyframe || self.reason == .feedback
    }

    /// The look the frames format reads. No rectangles: Dart painted the masks.
    func look() -> PixelLook? {
        guard let provider = CGDataProvider(data: pixels as CFData),
              let image = CGImage(
                  width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: width * 4,
                  space: FrameComposer.sRGB,
                  // The picture is opaque; a JPEG has no alpha.
                  bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipLast.rawValue),
                  provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent
              ) else { return nil }
        // The adapter rounds points * scale up to pixels: a quarter pixel less lands on the picture's
        // own size whatever the division lost, so nothing is resampled.
        return PixelLook(image: image, rects: [], width: (Double(width) - 0.25) / scale, height: (Double(height) - 0.25) / scale, scale: scale, reason: reason)
    }
}

extension Touch {
    init?(args: [String: Any]) {
        guard let phase = Args.string(args["phase"]).flatMap(TouchPhase.init(rawValue:)),
              let x = Args.number(args["x"]), let y = Args.number(args["y"]),
              let at = Args.time(args["timestampMs"]) else { return nil }
        self.init(ts: at, x: x, y: y, phase: phase)
    }
}
