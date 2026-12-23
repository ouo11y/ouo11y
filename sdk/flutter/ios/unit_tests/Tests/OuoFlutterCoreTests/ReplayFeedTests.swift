import ImageIO
@testable import OuoFlutterCore
import XCTest

// CoreServices has a `Picture` too.
private typealias Picture = OuoFlutterCore.Picture

final class ReplayFeedTests: XCTestCase {
    /// Keeps every request; nothing answers until `answer` is set.
    private final class Collector: ChunkTransport {
        private let lock = NSLock()
        private var bodies: [Data] = []
        var status: ChunkResponse? = 200
        func send(_ request: URLRequest, completion: @escaping (Result<ChunkResponse, Swift.Error>) -> Void) {
            lock.withLock { bodies.append(request.httpBody ?? Data()) }
            if let status { completion(.success(status)) } else { completion(.failure(URLError(.notConnectedToInternet))) }
        }
        /// The requests that hold this text (attribute values are plain in protobuf).
        func count(_ text: String) -> Int { lock.withLock { bodies.filter { $0.range(of: Data(text.utf8)) != nil }.count } }
        var total: Int { lock.withLock { bodies.count } }
    }

    private var directory: URL!
    private var collector: Collector!
    private var feed: ReplayFeed!

    override func setUp() {
        directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        collector = Collector()
        feed = newFeed()
    }

    override func tearDown() { try? FileManager.default.removeItem(at: directory) }

    private func newFeed() -> ReplayFeed {
        ReplayFeed(directory: directory) { [collector] in ReplayDelivery(logsUrl: $0, authorization: $1, directory: $2, transport: collector!, logger: $3) }
    }

    private let options: [String: Any] = [
        "sessionId": "s1", "projectId": "p", "projectToken": "t", "logsUrl": "http://localhost:4318/v1/logs",
        "resource": ["service.name": "app"], "schemaUrl": "", "scopeVersion": "1", "debug": false,
    ]

    private func args(_ w: Int, _ h: Int, keyframe: Bool = false, at: Int64 = Clock.nowMillis()) -> [String: Any] {
        ["width": w, "height": h, "scale": 2.0, "reason": "timer", "timestampMs": at, "keyframe": keyframe]
    }

    private func picture(_ w: Int = 90, _ h: Int = 70, shade: UInt8 = 200, keyframe: Bool = false) -> Picture {
        Picture(pixels: Data(repeating: shade, count: w * h * 4), args: args(w, h, keyframe: keyframe))!
    }

    private func flush() {
        let done = expectation(description: "flush")
        feed.flush { done.fulfill() }
        wait(for: [done], timeout: 5)
    }

    func testAPictureThatDoesNotFitIsRefused() {
        XCTAssertNotNil(Picture(pixels: Data(count: 16), args: args(2, 2)))
        XCTAssertNil(Picture(pixels: Data(count: 15), args: args(2, 2)))
        XCTAssertNil(Picture(pixels: nil, args: args(2, 2)))
        XCTAssertNil(Picture(pixels: Data(count: 4097 * 4), args: args(4097, 1)))
        XCTAssertNil(Picture(pixels: Data(), args: args(0, 0)))
        for (key, bad) in [("width", "2"), ("scale", 0.0), ("scale", Double.nan), ("timestampMs", -1), ("timestampMs", 1e300), ("keyframe", 1), ("reason", NSNull())] as [(String, Any)] {
            var a = args(2, 2)
            a[key] = bad
            XCTAssertNil(Picture(pixels: Data(count: 16), args: a), "\(key) = \(bad)")
        }
    }

    func testTheEncodedFrameHasThePictureSizeAndColours() throws {
        for scale in [1.0, 1.3, 2.625, 3.0] {
            var a = args(411, 731)
            a["scale"] = scale
            var pixels = Data()
            for _ in 0..<(411 * 731) { pixels.append(contentsOf: [250, 20, 30, 255]) }
            let look = try XCTUnwrap(Picture(pixels: pixels, args: a)?.look())
            let event = try XCTUnwrap(PixelFormatAdapter().events(for: look, at: 1).first)
            let json = try XCTUnwrap(JSONSerialization.jsonObject(with: event.json) as? [String: Any])
            XCTAssertEqual(json["w"] as? Int, 411)
            XCTAssertEqual(json["h"] as? Int, 731)
            let jpeg = try XCTUnwrap(Data(base64Encoded: json["jpeg"] as? String ?? ""))
            let source = try XCTUnwrap(CGImageSourceCreateWithData(jpeg as CFData, nil))
            let image = try XCTUnwrap(CGImageSourceCreateImageAtIndex(source, 0, nil))
            XCTAssertEqual([image.width, image.height], [411, 731])
            var rgba = [UInt8](repeating: 0, count: 4)
            let context = CGContext(data: &rgba, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4, space: FrameComposer.sRGB, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
            context?.draw(image, in: CGRect(x: 0, y: 0, width: 1, height: 1))
            XCTAssertGreaterThan(rgba[0], 200, "red stays red")
            XCTAssertLessThan(rgba[2], 80)
        }
    }

    func testAFeedbackFrameIsAFullFrameWithItsReasonAndNeverDropped() throws {
        var a = args(90, 70)
        a["reason"] = "feedback"
        let feedback = try XCTUnwrap(Picture(pixels: Data(repeating: 200, count: 90 * 70 * 4), args: a))
        XCTAssertTrue(feedback.keyframe)
        let event = try XCTUnwrap(PixelFormatAdapter().events(for: XCTUnwrap(feedback.look()), at: 1).first)
        XCTAssertNotNil(event.json.range(of: Data(#""reason":"feedback""#.utf8)))

        XCTAssertTrue(feed.start(options))
        for i in 0..<10 { _ = feed.frame(picture(1000, 2000, shade: UInt8(i * 8), keyframe: true)) }
        let dropped = feed.diagnostics()["replay.frames_dropped"]
        for _ in 0..<3 { XCTAssertTrue(feed.frame(feedback)) }
        XCTAssertEqual(feed.diagnostics()["replay.frames_dropped"], dropped)
        flush()
    }

    func testBadOptionsDoNotStart() {
        for key in ["sessionId", "projectId", "projectToken", "logsUrl"] {
            var o = options
            o[key] = 7
            XCTAssertFalse(feed.start(o), key)
        }
        XCTAssertFalse(feed.frame(picture()))
        XCTAssertFalse(feed.start([:]))
    }

    func testFramesBecomeOneChunkAndTheEndSaysWhy() {
        XCTAssertTrue(feed.start(options))
        XCTAssertTrue(feed.frame(picture(keyframe: true)))
        flush()
        feed.end(.sessionEnd)
        flush()
        XCTAssertEqual(collector.count("ouo-frames/3"), 1)
        XCTAssertEqual(collector.count("session_end"), 1)
        XCTAssertEqual(feed.diagnostics()["replay.chunks"], 1)
        XCTAssertEqual(feed.diagnostics()["replay.accepted"], 2)
    }

    func testAKeyframeIsAFullFrameAlthoughNothingChanged() {
        XCTAssertTrue(feed.start(options))
        _ = feed.frame(picture(keyframe: true))
        flush()
        _ = feed.frame(picture())
        flush()
        XCTAssertEqual(feed.diagnostics()["replay.chunks"], 1, "an unchanged picture is not sent")
        _ = feed.frame(picture(keyframe: true))
        flush()
        XCTAssertEqual(feed.diagnostics()["replay.chunks"], 2)
    }

    func testAFrameWhileOneWaitsIsDroppedAndCounted() {
        XCTAssertTrue(feed.start(options))
        for i in 0..<30 { XCTAssertTrue(feed.frame(picture(1000, 2000, shade: UInt8(i * 8), keyframe: true))) }
        flush()
        let d = feed.diagnostics()
        XCTAssertGreaterThan(d["replay.frames_dropped"] ?? 0, 20)
        XCTAssertGreaterThan(d["replay.chunks"] ?? 0, 0)
    }

    func testDiscardSendsNoEndRecordAndEmptiesTheQueue() throws {
        collector.status = nil
        XCTAssertTrue(feed.start(options))
        _ = feed.frame(picture(keyframe: true))
        flush()
        let done = expectation(description: "discard")
        feed.discard { done.fulfill() }
        wait(for: [done], timeout: 5)
        XCTAssertEqual(collector.count("ouo.replay.ended"), 0)
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: directory.appendingPathComponent("outbox-otlp").path), [])
        XCTAssertFalse(FileManager.default.fileExists(atPath: directory.appendingPathComponent("open-stream.json").path))
        XCTAssertFalse(feed.frame(picture()))
        XCTAssertEqual(feed.diagnostics()["replay.chunks"], 1)
    }

    func testARotationEndsTheOldSessionAndRecordsTheNewOne() {
        XCTAssertTrue(feed.start(options))
        _ = feed.frame(picture(keyframe: true))
        flush()
        feed.rotate(to: "s2")
        _ = feed.frame(picture())
        flush()
        XCTAssertEqual(collector.count("session_end"), 1)
        XCTAssertEqual(collector.count("s2"), 1)
        XCTAssertEqual(feed.diagnostics()["replay.chunks"], 2)
    }

    func testABufferSendsNothingUntilTheTrigger() {
        var o = options
        o["bufferSeconds"] = 30
        XCTAssertTrue(feed.start(o))
        _ = feed.frame(picture(keyframe: true))
        flush()
        XCTAssertEqual(collector.total, 0)
        feed.capture(trigger: "error")
        flush()
        XCTAssertEqual(collector.count("ouo.replay.trigger"), 1)
    }

    func testTheStreamOfAKilledRunIsEndedByTheNextStart() {
        XCTAssertTrue(feed.start(options))
        _ = feed.frame(picture(keyframe: true))
        flush()
        // The process dies here: a new feed on the same folder.
        feed = newFeed()
        var o = options
        o["sessionId"] = "s2"
        o["previousExit"] = "crash"
        XCTAssertTrue(feed.start(o))
        flush()
        XCTAssertEqual(collector.count("partial"), 1)
    }
}
