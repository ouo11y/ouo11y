import Foundation

/// A span of the span API and of the URLSession hook. It carries the session's attributes from its
/// start; `end()` sends it once. Thread-safe. Before `Ouo.start` a span works and goes nowhere.
@objc(OuoSpan)
public final class OuoSpan: NSObject, @unchecked Sendable {
    @objc public let traceId: String
    @objc public let spanId: String
    /// Whether this span is sent: its session is in the sample.
    @objc public let isSampled: Bool
    private let lock = NSLock()
    private var record: SpanRecord
    private var ended = false
    private weak var core: Core?

    /// The innermost `withSpan` span: requests, logs, errors and spans started inside join its trace.
    /// Follows `async` code across threads.
    @TaskLocal static var active: OuoSpan?

    init(core: Core?, name: String, kind: SpanRecord.Kind, attributes: Attributes, parent: Trace?, start: Double) {
        self.core = core
        let stamp = core?.spanStart() ?? (attributes: [:], sampled: false)
        isSampled = stamp.sampled
        traceId = parent?.traceId ?? Ids.trace()
        spanId = Ids.span()
        let a = stamp.attributes.merging(attributes) { _, own in own }
        record = SpanRecord(traceId: traceId, spanId: spanId, parentSpanId: parent?.spanId, name: name, kind: kind, startMs: start, endMs: start, attributes: a, error: nil)
        super.init()
    }

    /// The W3C header that continues this trace elsewhere: another OpenTelemetry SDK, a request the
    /// SDK does not see.
    @objc public var traceparent: String { Trace(traceId: traceId, spanId: spanId).header(sampled: isSampled) }

    var trace: Trace { Trace(traceId: traceId, spanId: spanId) }

    /// Sets an attribute (a string, a finite number or a boolean). Names of the SDK are refused.
    @objc public func setAttribute(_ key: String, value: Any) {
        guard let core else { return }
        core.guardian.run("span") { for (k, v) in core.accept([key: value]) { set(k, v) } }
    }

    func set(_ key: String, _ v: AttributeValue) {
        lock.withLock { if !ended { record.attributes[key] = v } }
    }

    /// Marks the span failed (status error) with `message`.
    @objc public func setError(_ message: String) {
        lock.withLock { if !ended { record.error = cutUtf8(message, Limits.string) } }
    }

    /// Ends the span now; later calls do nothing.
    @objc public func end() {
        guard let core else { return }
        core.guardian.run("span") {
            let now = core.now()
            let done: SpanRecord? = lock.withLock {
                guard !ended else { return nil }
                ended = true
                record.endMs = max(record.startMs, now)
                return record
            }
            if let done { core.export(done, sampled: isSampled) }
        }
    }
}

/// A position in a trace, and its W3C `traceparent` form.
struct Trace: Equatable, Sendable {
    var traceId: String
    var spanId: String

    init(traceId: String, spanId: String) { (self.traceId, self.spanId) = (traceId, spanId) }

    /// Nil for anything that is not a valid `traceparent`.
    init?(header: String) {
        let p = header.trimmingCharacters(in: .whitespaces).split(separator: "-", omittingEmptySubsequences: false)
        func hex(_ s: Substring, _ n: Int) -> Bool { s.utf8.count == n && s.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) } }
        guard p.count >= 4, hex(p[0], 2), p[0] != "ff", p[0] != "00" || p.count == 4, hex(p[1], 32), hex(p[2], 16), hex(p[3], 2),
              p[1].contains(where: { $0 != "0" }), p[2].contains(where: { $0 != "0" }) else { return nil }
        self.init(traceId: String(p[1]), spanId: String(p[2]))
    }

    func header(sampled: Bool) -> String { "00-\(traceId)-\(spanId)-\(sampled ? "01" : "00")" }
}
