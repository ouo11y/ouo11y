// Whether the recorded screen is masked where the app shows content: composes the `ouo-frames/3`
// lines on stdin and prints, for each rectangle of frames.json, whether its pixels are black.
//   swift masks.swift frames.json <composed.png> < chunk-lines.ndjson
import AppKit

let rects = try JSONDecoder().decode([String: [CGFloat]].self, from: Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1])))
var canvas: CGContext?
var scale: CGFloat = 1

func draw(_ jpeg: Any?, _ x: Int, _ y: Int, _ w: Int, _ h: Int) {
    guard let c = canvas, let text = jpeg as? String, let data = Data(base64Encoded: text), let image = NSBitmapImageRep(data: data)?.cgImage else { fatalError("a frame without a JPEG") }
    c.draw(image, in: CGRect(x: x, y: c.height - y - h, width: w, height: h))
}

while let line = readLine() {
    guard let o = try JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any] else { continue }
    if o["type"] as? String == "frame", let w = o["w"] as? Int, let h = o["h"] as? Int {
        canvas = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
        scale = CGFloat(w) / rects["screen"]![2]
        draw(o["jpeg"], 0, 0, w, h)
    }
    for p in o["patches"] as? [[String: Any]] ?? [] { draw(p["jpeg"], p["x"] as! Int, p["y"] as! Int, p["w"] as! Int, p["h"] as! Int) }
}
guard let c = canvas, let bytes = c.data?.assumingMemoryBound(to: UInt8.self) else { fatalError("no frame") }
try NSBitmapImageRep(cgImage: c.makeImage()!).representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: CommandLine.arguments[2]))

/// Everything inside, but for the edge the JPEG blurs.
func masked(_ r: [CGFloat]) -> Bool {
    let box = CGRect(x: r[0] * scale, y: r[1] * scale, width: r[2] * scale, height: r[3] * scale).insetBy(dx: 3, dy: 3)
    guard box.width > 4, box.height > 4 else { fatalError("an empty rectangle \(r)") }
    for y in Int(box.minY)..<Int(box.maxY) {
        for x in Int(box.minX)..<Int(box.maxX) {
            let i = y * c.bytesPerRow + x * 4
            if max(bytes[i], bytes[i + 1], bytes[i + 2]) > 48 { return false }
        }
    }
    return true
}
let result = rects.filter { $0.key != "screen" }.mapValues(masked)
print(String(data: try JSONEncoder().encode(result), encoding: .utf8)!)
