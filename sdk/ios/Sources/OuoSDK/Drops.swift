import Foundation

/// `ouo.sdk.drop.reason` (client SDK spec ERR-7), the values of the React Native SDK.
enum DropReason {
    static let queueFull = "queue_full"
    static let evicted = "outbox_evicted"
    static let rejectedStatus = "rejected_status"
    static let partialRejected = "partial_rejected"
    static let tooLarge = "too_large"
    static let noSession = "no_session"
    static let sampling = "sampling"
    static let beforeSend = "before_send"
    static let reservedName = "reserved_name"
    static let invalid = "invalid"
    static let persistenceFailed = "persistence_failed"
    static let rateLimited = "rate_limited"

    /// The replay recorder's counters that are drops, by the reason they are reported with.
    static let replay: [(counter: String, reason: String)] = [
        ("replay.frames_dropped", "frame_dropped"),
        ("replay.events_dropped", "event_dropped"),
        ("replay.store_refused", "store_refused"),
        ("replay.rejected_status", "rejected_status"),
        ("replay.partial_rejected", "partial_rejected"),
        ("replay.evicted", "outbox_evicted"),
    ]
}

/// Counts what was not sent, by signal and reason, until a report takes it. Thread-safe.
final class Drops: @unchecked Sendable {
    struct Key: Hashable { var signal: String; var reason: String }
    private let lock = NSLock()
    private var counts: [Key: Int] = [:]
    private var totals: [Key: Int] = [:]
    private var notify: (() -> Void)?

    /// Called (any thread) when there is something to report.
    func onCount(_ body: @escaping () -> Void) { lock.withLock { notify = body } }

    func count(_ signal: String, _ reason: String, _ n: Int = 1) {
        guard n > 0 else { return }
        let tell: (() -> Void)? = lock.withLock {
            counts[Key(signal: signal, reason: reason), default: 0] += n
            totals[Key(signal: signal, reason: reason), default: 0] += n
            // Not lost, left out on purpose: said with the next report, not worth one of its own.
            return reason == DropReason.sampling ? nil : notify
        }
        tell?()
    }

    func take() -> [(key: Key, count: Int)] {
        lock.withLock {
            defer { counts = [:] }
            return counts.map { ($0.key, $0.value) }.sorted { ($0.key.signal, $0.key.reason) < ($1.key.signal, $1.key.reason) }
        }
    }

    func total(_ signal: String, _ reason: String) -> Int { lock.withLock { totals[Key(signal: signal, reason: reason)] ?? 0 } }
}

/// ERR-10: a loop that throws or logs cannot flood the network. The limits of the Android SDK.
struct RateLimiter {
    static let windowMs: Double = 10_000
    static let exceptions = 30
    static let others = 300
    private static let maxNames = 64
    private static let exempt: Set<String> = ["session.start", "session.end", "ouo.sdk.dropped", "ouo.sdk.disabled"]
    private var windows: [String: (start: Double, count: Int)] = [:]

    mutating func allows(_ name: String, now: Double) -> Bool {
        if Self.exempt.contains(name) { return true }
        // Custom names are unlimited: beyond a bound they share one window.
        let key = windows[name] != nil || windows.count < Self.maxNames ? name : "*"
        var w = windows[key] ?? (now, 0)
        if now - w.start >= Self.windowMs || now < w.start { w = (now, 0) }
        w.count += 1
        windows[key] = w
        return w.count <= (name == "exception" ? Self.exceptions : Self.others)
    }
}
