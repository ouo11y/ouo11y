// Reads the gallery's pictures with Vision: every word found in a masked one is a leak; a raw one per screen shows the reader works.
//   swift ocr.swift <documents folder>
import AppKit
import CryptoKit
import Vision

let dir = URL(fileURLWithPath: CommandLine.arguments[1])
// Most frames are the same picture as another one: each picture is read once.
var seen: [SHA256.Digest: (words: [String], at: [String])] = [:]
var black = 0, leaks = 0, read = 0, frames = 0
for f in try FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil).sorted(by: { $0.path < $1.path }) where f.pathExtension == "png" {
    let raw = f.lastPathComponent.hasSuffix("-raw.png")
    guard let i = NSImage(contentsOf: f)?.cgImage(forProposedRect: nil, context: nil, hints: nil) else { continue }
    let digest = SHA256.hash(data: try Data(contentsOf: f))
    if seen[digest] == nil {
        let r = VNRecognizeTextRequest()
        r.recognitionLevel = .accurate
        r.usesLanguageCorrection = false
        try VNImageRequestHandler(cgImage: i).perform([r])
        let found = (r.results ?? []).compactMap { $0.topCandidates(1).first?.string }.filter { $0.lowercased().contains("s") || $0.rangeOfCharacter(from: .decimalDigits) != nil }.filter { $0.count > 2 }
        seen[digest] = (found, (r.results ?? []).map { VNImageRectForNormalizedRect($0.boundingBox, i.width, i.height) }.map { "x \(Int($0.minX)) y \(i.height - Int($0.maxY)) \(Int($0.width))x\(Int($0.height)) of \(i.width)x\(i.height)" })
    }
    let (words, at) = seen[digest]!
    if raw { read += words.count; continue }
    frames += 1
    // Ordinary screens (20 and up) stay a picture: with every text and image masked they are at 7 to 21 % black.
    if Int(f.lastPathComponent.prefix { $0 != "-" }) ?? 0 >= 20 {
        var p = [UInt8](repeating: 255, count: 100 * 200)
        let c = CGContext(data: &p, width: 100, height: 200, bitsPerComponent: 8, bytesPerRow: 100, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: 0)!
        c.interpolationQuality = .none
        c.draw(i, in: CGRect(x: 0, y: 0, width: 100, height: 200))
        let share = p.filter { $0 < 8 }.count / 200
        if f.lastPathComponent.contains("-0-") { print("screen \(f.lastPathComponent.prefix(2)): \(share) % black") }
        if share > 25 { black += 1; print("BLACK \(f.lastPathComponent): \(share) %") }
    }
    leaks += words.count
    if !words.isEmpty { print("LEAK \(f.lastPathComponent): \(words) at \(at)") }
}
print("\(frames) masked frames, \(read) lines of text in the raw ones, \(leaks) readable after masking")
exit(leaks == 0 && black == 0 && read > 0 ? 0 : 1)
