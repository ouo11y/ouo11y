import Foundation
import Testing
@testable import OuoReplayCore

@Suite struct TransportTests {
    /// The header value the collector's basicauth extension checks (ADR-0007).
    @Test func BasicAuthorizationValue() {
        #expect(ReplayDelivery.basicAuthorization(projectId: "web-store", projectToken: "pt_live_9f3c") == "Basic d2ViLXN0b3JlOnB0X2xpdmVfOWYzYw==")
    }

    /// Its own `URLSession` ends with it; one it was given is the host's.
    @Test func TheSessionItMadeIsFreedWithIt() async throws {
        weak var made: URLSession?
        do {
            let t = URLSessionTransport()
            made = t.session
            #expect(made != nil)
        }
        for _ in 0..<300 where made != nil { try await Task.sleep(nanoseconds: 10_000_000) }
        #expect(made == nil)
        let given = URLSession(configuration: .ephemeral)
        do { _ = URLSessionTransport(session: given) }
        let task = given.dataTask(with: try #require(URL(string: "http://localhost:1")))
        #expect(task.state == .suspended, "an invalidated session raises here")
        given.invalidateAndCancel()
    }

    /// 0.3 and older kept screenshots for a path that is gone: they are deleted, nothing else is.
    @Test func TheRetiredReplayFilesAreDeleted() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("ouo-retired-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: dir) }
        for name in ["outbox/held/1760000000000-000001.s.0.json.gz", "open-chunk.jsonl", "outbox-otlp/a", "open-stream.json"] {
            let url = dir.appendingPathComponent(name)
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try Data("x".utf8).write(to: url)
        }
        ReplayFolder.removeRetiredFiles(in: dir)
        #expect(try FileManager.default.contentsOfDirectory(atPath: dir.path).sorted() == ["open-stream.json", "outbox-otlp"])
    }
}

/// Never answers: the request stays in flight (a process killed mid-upload).
final class HungTransport: ChunkTransport {
    private let lock = NSLock()
    private var n = 0
    func send(_ request: URLRequest, completion: @escaping (Result<ChunkResponse, Error>) -> Void) {
        lock.lock(); n += 1; lock.unlock()
    }
    var count: Int { lock.lock(); defer { lock.unlock() }; return n }
}

/// Values appended from any thread.
final class Recorded<T>: @unchecked Sendable {
    private let lock = NSLock()
    private var items: [T] = []
    func append(_ v: T) { lock.lock(); items.append(v); lock.unlock() }
    var values: [T] { lock.lock(); defer { lock.unlock() }; return items }
}
