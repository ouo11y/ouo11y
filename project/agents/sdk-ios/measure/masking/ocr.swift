// Reads the gallery's pictures with Vision: every word found in a masked one is a leak; a raw one per screen shows the reader works.
//   swift ocr.swift <documents folder>
import AppKit
import Vision

let dir = URL(fileURLWithPath: CommandLine.arguments[1])
var leaks = 0, read = 0, frames = 0
for f in try FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil).sorted(by: { $0.path < $1.path }) where f.pathExtension == "png" {
    let raw = f.lastPathComponent.hasSuffix("-raw.png")
    let r = VNRecognizeTextRequest()
    r.recognitionLevel = .accurate
    r.usesLanguageCorrection = false
    guard let i = NSImage(contentsOf: f)?.cgImage(forProposedRect: nil, context: nil, hints: nil) else { continue }
    try VNImageRequestHandler(cgImage: i).perform([r])
    let words = (r.results ?? []).compactMap { $0.topCandidates(1).first?.string }.filter { $0.lowercased().contains("s") || $0.rangeOfCharacter(from: .decimalDigits) != nil }.filter { $0.count > 2 }
    if raw { read += words.count; continue }
    frames += 1
    leaks += words.count
    if !words.isEmpty { print("LEAK \(f.lastPathComponent): \(words) at \((r.results ?? []).map { VNImageRectForNormalizedRect($0.boundingBox, i.width, i.height) }.map { "x \(Int($0.minX)) y \(i.height - Int($0.maxY)) \(Int($0.width))x\(Int($0.height)) of \(i.width)x\(i.height)" })") }
}
print("\(frames) masked frames, \(read) lines of text in the raw ones, \(leaks) readable after masking")
exit(leaks == 0 && read > 0 ? 0 : 1)
