import Foundation
import Testing
@testable import OuoReplayCore

/// Deterministic clock.
final class FakeClock {
    var now: EpochMillis
    init(_ start: EpochMillis = 1_760_000_000_000) { now = start }
    func advance(ms: Int64) { now += ms }
}

func jsonObject(_ data: Data) throws -> [String: Any] {
    try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
}

/// Captures requests instead of sending them; answers with the scripted statuses in order.
final class FakeTransport: ChunkTransport {
    struct Sent { let request: URLRequest; let body: Data }
    private let lock = NSLock()
    private var stored: [Sent] = []
    var sent: [Sent] { lock.withLock { stored } }
    var responses: [Result<ChunkResponse, Error>] = []
    /// The answer once `responses` is used up.
    var otherwise: Result<ChunkResponse, Error> = .success(202)
    var onSend: (() -> Void)?

    func send(_ request: URLRequest, completion: @escaping (Result<ChunkResponse, Error>) -> Void) {
        lock.lock()
        stored.append(Sent(request: request, body: request.httpBody ?? Data()))
        let result = responses.isEmpty ? otherwise : responses.removeFirst()
        lock.unlock()
        onSend?()
        DispatchQueue.global().async { completion(result) }
    }

    var count: Int { sent.count }
}

struct TransportError: Error {}
