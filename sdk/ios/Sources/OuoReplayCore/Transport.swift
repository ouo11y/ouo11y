import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// What the receiver answered. An integer literal is a status without `Retry-After`.
public struct ChunkResponse: Equatable, ExpressibleByIntegerLiteral {
    public var status: Int
    /// `Retry-After` in seconds (the receiver sends whole seconds with 429 and 503).
    public var retryAfter: TimeInterval?
    /// The response body, when the transport kept it: the OTLP replay queue reads
    /// `partial_success` from it (`ReplayDelivery`).
    public var body: Data?

    public init(status: Int, retryAfter: TimeInterval? = nil, body: Data? = nil) {
        self.status = status
        self.retryAfter = retryAfter
        self.body = body
    }

    public init(integerLiteral status: Int) {
        self.init(status: status)
    }
}

/// Abstracts the HTTP send so tests can capture requests without a server.
public protocol ChunkTransport: AnyObject {
    /// Completes with the answer, or an error for transport failures.
    func send(_ request: URLRequest, completion: @escaping (Result<ChunkResponse, Swift.Error>) -> Void)
}

public final class URLSessionTransport: ChunkTransport {
    let session: URLSession
    private let owned: Bool

    /// Nil: a session of its own, which ends with this transport (a `URLSession` nobody invalidates
    /// stays in memory for the life of the process).
    public init(session: URLSession? = nil) {
        self.session = session ?? Self.makeSession()
        owned = session == nil
    }

    deinit {
        if owned { session.finishTasksAndInvalidate() }
    }

    public static func makeSession() -> URLSession {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 15
        config.waitsForConnectivity = false
        return URLSession(configuration: config)
    }

    public func send(_ request: URLRequest, completion: @escaping (Result<ChunkResponse, Swift.Error>) -> Void) {
        let task = session.dataTask(with: request) { data, response, error in
            if let error { completion(.failure(error)); return }
            let http = response as? HTTPURLResponse
            completion(.success(ChunkResponse(status: http?.statusCode ?? 0, retryAfter: http?.value(forHTTPHeaderField: "Retry-After").flatMap(TimeInterval.init), body: data)))
        }
        task.resume()
    }
}

/// Where replay keeps its files: `Library/Application Support/ouo/replay`.
public enum ReplayFolder {
    public static var defaultURL: URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? URL(fileURLWithPath: NSTemporaryDirectory())
        return base.appendingPathComponent("ouo/replay", isDirectory: true)
    }

    /// Deletes what SDK 0.3 and older left for `/v1/replay/chunks`, a path that is gone: screenshots
    /// must not stay on a device forever.
    public static func removeRetiredFiles(in folder: URL = defaultURL) {
        for name in ["outbox", "open-chunk.jsonl"] {
            try? FileManager.default.removeItem(at: folder.appendingPathComponent(name))
        }
    }
}
