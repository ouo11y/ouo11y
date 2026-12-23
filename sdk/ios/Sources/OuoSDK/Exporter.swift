import Foundation
import OuoReplayCore

/// OTLP/HTTP JSON delivery for logs and traces (ADR-0034, client SDK spec section 8): records are
/// batched in memory for at most a second (or 64 of a kind), then each batch is written to the outbox,
/// a `DiskQueue` folder, before it is sent gzip with the project credential. The outbox keeps what the
/// collector has not accepted across outages, kills and launches: 5 MB and 500 requests, the oldest
/// first and requests with an error last. Network errors, 429, 502, 503 and 504 are retried with full
/// jitter from 1 s to 300 s, or after `Retry-After`; any other answer is final. At least once.
/// Everything that is lost is counted in `drops`.
///
/// Never touches the disk on the caller's thread. Lost without a count: the records of the last
/// second before a crash or a kill (an exception does not wait for its batch).
final class Exporter {
    static let maxBatch = 64
    static let batchDelay: TimeInterval = 1
    /// Records kept in memory waiting for a batch.
    static let maxPendingLogs = 2048
    static let maxPendingSpans = 1024

    static func outbox(maxBytes: Int = 5 * 1024 * 1024) -> DiskQueue.Config {
        var c = DiskQueue.Config(maxBytes: maxBytes, maxEntries: 500, retryDelay: ReplayDelivery.fullJitter())
        c.retryAfterCap = 300
        c.protected = { Tag($0)?.bypass ?? false }
        return c
    }

    /// `logs.<records>[.b].json`: how many records a request holds, and whether one is an error.
    struct Tag {
        var logs: Bool
        var records: Int
        var bypass: Bool

        init(logs: Bool, records: Int, bypass: Bool) { (self.logs, self.records, self.bypass) = (logs, records, bypass) }

        init?(_ tag: String) {
            let p = tag.split(separator: ".")
            guard p.count >= 2, p.last == "json", p[0] == "logs" || p[0] == "traces" else { return nil }
            // 0.3 wrote `logs.json`.
            self.init(logs: p[0] == "logs", records: p.count > 2 ? Int(p[1]) ?? 1 : 1, bypass: p.contains("b"))
        }

        var text: String { "\(logs ? "logs" : "traces").\(records)\(bypass ? ".b" : "").json" }
    }

    let logsURL: URL
    let tracesURL: URL
    let queue: DiskQueue
    private let resource: Attributes
    private let maxRequestBytes: Int
    private let drops: Drops
    private let now: () -> Double
    private let lock = NSLock()
    private let flushLock = NSLock()
    private var logs: [LogRecord] = []
    private var spans: [SpanRecord] = []
    private var scheduled = false
    private var closed = false
    private let work = DispatchQueue(label: "dev.ouo.export", qos: .utility)

    init(endpoint: URL, authorization: String, directory: URL, resource: Attributes, transport: ChunkTransport, log: Log, drops: Drops = Drops(),
         maxRequestBytes: Int = 1024 * 1024, paused: Bool = false, config: DiskQueue.Config = Exporter.outbox(), now: @escaping () -> Double = SteadyClock.nowMs) {
        let base = Exporter.trim(endpoint)
        let logsURL = URL(string: base + "/v1/logs") ?? endpoint
        let tracesURL = URL(string: base + "/v1/traces") ?? endpoint
        let headers = ["Authorization": authorization, "content-type": "application/json"]
        self.logsURL = logsURL
        self.tracesURL = tracesURL
        self.resource = resource
        self.maxRequestBytes = maxRequestBytes
        self.drops = drops
        self.now = now
        self.queue = DiskQueue(directory: directory, config: config, transport: transport, logger: ReplayLogger(enabled: log.enabled), paused: paused) { entry, body in
            Tag(entry.tag).map { Exporter.request($0.logs ? logsURL : tracesURL, headers, body) }
        }
        queue.onOutcome = { [drops] entry, outcome in
            guard let tag = Tag(entry.tag) else { return }
            let signal = tag.logs ? "log" : "span"
            switch outcome {
            case .sent(let r): drops.count(signal, DropReason.partialRejected, Exporter.rejected(r.body))
            case .rejected: drops.count(signal, DropReason.rejectedStatus, tag.records)
            case .dropped(let why): drops.count(signal, why == DiskQueue.notStored ? DropReason.persistenceFailed : DropReason.evicted, tag.records)
            }
        }
    }

    static func trim(_ url: URL) -> String {
        var s = url.absoluteString
        while s.hasSuffix("/") { s.removeLast() }
        return s
    }

    /// `partialSuccess.rejectedLogRecords` or `rejectedSpans` of an answer (int64 as text or a number).
    static func rejected(_ body: Data?) -> Int {
        guard let body, !body.isEmpty, body.count < 64 * 1024,
              let o = try? JSONSerialization.jsonObject(with: body) as? [String: Any], let p = o["partialSuccess"] as? [String: Any] else { return 0 }
        let v = p["rejectedLogRecords"] ?? p["rejectedSpans"]
        return max(0, (v as? String).flatMap { Int($0) } ?? (v as? Int) ?? 0)
    }

    /// POST with `content-encoding: gzip` (the stored body is the JSON; it is compressed when sent).
    static func request(_ url: URL, _ headers: [String: String], _ json: Data) -> URLRequest {
        var r = URLRequest(url: url)
        r.httpMethod = "POST"
        for (k, v) in headers { r.setValue(v, forHTTPHeaderField: k) }
        if let gz = try? Gzip.compress(json) {
            r.setValue("gzip", forHTTPHeaderField: "content-encoding")
            r.httpBody = gz
        } else {
            r.httpBody = json
        }
        return r
    }

    func add(_ record: LogRecord) {
        let urgent = record.eventName == "exception"
        let (go, full): (Bool, Bool) = lock.withLock {
            guard !closed else { return (false, false) }
            var full = false
            if logs.count >= Self.maxPendingLogs {
                logs.remove(at: logs.firstIndex { !$0.bypass } ?? 0)
                full = true
            }
            logs.append(record)
            return (urgent || logs.count >= Self.maxBatch, full)
        }
        if full { drops.count("log", DropReason.queueFull) }
        schedule(now: go)
    }

    func add(_ span: SpanRecord) {
        let (go, full): (Bool, Bool) = lock.withLock {
            guard !closed else { return (false, false) }
            let full = spans.count >= Self.maxPendingSpans
            if full { spans.removeFirst() }
            spans.append(span)
            return (spans.count >= Self.maxBatch, full)
        }
        if full { drops.count("span", DropReason.queueFull) }
        schedule(now: go)
    }

    /// Writes every pending record to the outbox before returning; never call it on the main thread. A
    /// batch the disk refuses (full, or protected before the first unlock) is sent once from memory.
    /// Flushes run one at a time: one that a timer started holds the records it took until they are on
    /// disk, so a caller's flush returns only after those too.
    func flush() {
        flushLock.lock()
        defer { flushLock.unlock() }
        let (l, s): ([LogRecord], [SpanRecord]) = lock.withLock {
            defer { logs = []; spans = [] }
            return (logs, spans)
        }
        let observed = now()
        for i in stride(from: 0, to: l.count, by: Self.maxBatch) {
            write(l[i..<min(i + Self.maxBatch, l.count)], "log", bypass: { $0.contains(where: \.bypass) }) { [resource] in OTLP.logsBody(Array($0), resource: resource, observedMs: observed) }
        }
        for i in stride(from: 0, to: s.count, by: Self.maxBatch) {
            write(s[i..<min(i + Self.maxBatch, s.count)], "span", bypass: { _ in false }) { [resource] in OTLP.tracesBody(Array($0), resource: resource) }
        }
    }

    /// One request, or halves of it while it is longer than `maxRequestBytes`.
    private func write<T>(_ batch: ArraySlice<T>, _ signal: String, bypass: (ArraySlice<T>) -> Bool, _ encode: (ArraySlice<T>) -> Data) {
        guard !batch.isEmpty else { return }
        let body = encode(batch)
        guard body.count > maxRequestBytes else {
            if !body.isEmpty { queue.put(body, tag: Tag(logs: signal == "log", records: batch.count, bypass: bypass(batch)).text) }
            return
        }
        guard batch.count > 1 else {
            drops.count(signal, DropReason.tooLarge)
            return
        }
        let mid = batch.startIndex + batch.count / 2
        write(batch[..<mid], signal, bypass: bypass, encode)
        write(batch[mid...], signal, bypass: bypass, encode)
    }

    /// Sends what the outbox holds; `completion` once it is empty or its oldest request failed again.
    func drain(completion: @escaping () -> Void = {}) { queue.drain(completion: completion) }

    func pause() { queue.pause() }
    func resume() { queue.resume() }

    /// Consent withdrawn: nothing pending is kept, in memory or on disk.
    func discard() {
        lock.withLock { logs = []; spans = [] }
        flushLock.lock()
        defer { flushLock.unlock() }
        queue.removeAll()
    }

    /// The last flush: sends what it can for `deadline` seconds, then stops. What is left stays on disk.
    func close(deadline: TimeInterval, completion: @escaping () -> Void = {}) {
        let once = OnceFlag()
        let end = { [self] in once.once { queue.close(); completion() } }
        work.async { [self] in
            lock.withLock { closed = true }
            flush()
            drain(completion: end)
            work.asyncAfter(deadline: .now() + deadline, execute: end)
        }
    }

    private func schedule(now: Bool) {
        let go: Bool = lock.withLock {
            if closed || (scheduled && !now) { return false }
            scheduled = true
            return true
        }
        guard go else { return }
        work.asyncAfter(deadline: .now() + (now ? 0 : Self.batchDelay)) { [weak self] in
            guard let self else { return }
            self.lock.withLock { self.scheduled = false }
            self.flush()
        }
    }
}
