import Foundation

/// `ouo.replay.mode` (spec 9.1).
public enum ReplayCaptureMode: String, Codable, Sendable {
    /// Every chunk is sent as it closes.
    case session
    /// Chunks wait in a memory ring until `capture(trigger:)`; from then on as `session`.
    case buffer
}

/// `ouo.replay.end_reason` (spec 11.5), without the web-only `pagehide`.
public enum ReplayEndReason: String, Sendable {
    case sessionEnd = "session_end"
    case stop
    case consent
    case backgroundKill = "background_kill"
    case crash
    case maxSize = "max_size"
    case error
}

/// `ouo.replay.trigger` (spec 11.3).
public enum ReplayTrigger: String, Codable, Sendable, CaseIterable {
    case error, crash, anr, hang, manual
}

public struct ReplayStreamConfig: Sendable {
    /// RPL-10, RPL-11: no chunk body is larger than this, whatever `chunkMaxBytes` says.
    public static let hardLimitBytes = 1 << 20

    public var mode: ReplayCaptureMode
    /// SMP-10: the ring holds at least this much.
    public var bufferSeconds: Double
    /// RPL-9: a new segment and keyframe at least this often.
    public var keyframeIntervalMs: Int64
    /// RPL-10: a chunk closes when its compressed body reaches this.
    public var chunkMaxBytes: Int
    /// RPL-10: a chunk closes this long after its first event.
    public var chunkMaxMs: Int64
    /// ERR-9: the ring's compressed bytes. Beyond it the oldest whole segments go early.
    public var ringMaxBytes: Int
    /// ERR-9: an event larger than this is refused (the adapter misbehaves).
    public var maxEventBytes: Int
    /// ERR-6: internal errors after which the stream ends with reason `error`.
    public var selfDisableThreshold: Int

    public init(mode: ReplayCaptureMode = .session, bufferSeconds: Double = 60, keyframeIntervalMs: Int64 = 300_000, chunkMaxBytes: Int = 256 * 1024, chunkMaxMs: Int64 = 5000, ringMaxBytes: Int = 16 << 20, maxEventBytes: Int = 8 << 20, selfDisableThreshold: Int = 20) {
        self.mode = mode
        self.bufferSeconds = bufferSeconds.isFinite ? min(max(bufferSeconds, 1), 3600) : 60
        self.keyframeIntervalMs = min(max(keyframeIntervalMs, 1000), 86_400_000)
        self.chunkMaxBytes = min(max(chunkMaxBytes, 1024), Self.hardLimitBytes)
        self.chunkMaxMs = min(max(chunkMaxMs, 100), 600_000)
        self.ringMaxBytes = max(ringMaxBytes, 1 << 16)
        self.maxEventBytes = max(maxEventBytes, 1024)
        self.selfDisableThreshold = max(selfDisableThreshold, 1)
    }

    /// How often a segment starts while the ring buffers: a quarter of the window, so the ring
    /// holds between `bufferSeconds` and five quarters of it.
    var ringSegmentMs: Int64 {
        min(keyframeIntervalMs, max(1000, Int64(bufferSeconds * 250)))
    }
}

/// Where a finished record goes: the replay disk queue (`ReplayDelivery`). `request` is the final
/// protobuf request body; `sequence` is nil for the end record. False: the record could not be
/// stored (RPL-18).
public protocol ReplaySink: AnyObject {
    func put(_ request: Data, streamId: String, sequence: Int?) -> Bool
}

/// What the next launch needs to end a stream a kill left open (RPL-20).
public struct ReplayStreamState: Codable, Equatable, Sendable {
    public var sessionId: String
    public var replayId: String
    public var streamId: String
    /// Highest sequence produced, nil when none.
    public var lastSequence: Int?
    public var partial: Bool
    public var scope: ReplayScope
    /// A triggered buffer: its trigger and the last segment sent, for the chunks of the ring that a
    /// kill in the middle of `capture` left in the store without a number.
    public var trigger: ReplayTrigger?
    public var segmentIndex: Int?
}

/// A chunk that was not handed to the sink yet: the open one, and those the ring holds. A crash runs
/// no code of ours that could send them, so they are kept as they grow and the next launch sends them.
public struct ReplayUnsentChunk: Codable, Equatable, Sendable {
    /// `sequence` and `segmentIndex` are final, except in a buffer without a trigger.
    public var meta: ReplayChunkMeta
    public var scope: ReplayScope
    /// Compressed.
    public var body: Data
}

public protocol ReplayStateStore: AnyObject {
    /// False when the state could not be written.
    func save(_ state: ReplayStreamState) -> Bool
    func load() -> ReplayStreamState?
    /// `slot` rises with every chunk of the stream; the same slot again replaces what it held.
    func keep(_ chunk: ReplayUnsentChunk, slot: Int) -> Bool
    func release(slot: Int)
    /// In the order of their slots.
    func unsent() -> [ReplayUnsentChunk]
    /// The state and every chunk.
    func clear()
}

/// The open stream in one small JSON file, and its unsent chunks in a folder next to it, all written
/// atomically.
public final class FileReplayStateStore: ReplayStateStore {
    public let url: URL
    private let chunks: URL

    /// Default file: `Library/Application Support/ouo/replay/open-stream.json`.
    public static var defaultURL: URL {
        ReplayFolder.defaultURL.appendingPathComponent("open-stream.json")
    }

    public init(url: URL = FileReplayStateStore.defaultURL) {
        self.url = url
        chunks = url.deletingPathExtension()
    }

    public func save(_ state: ReplayStreamState) -> Bool {
        do {
            try DiskQueue.prepare(url.deletingLastPathComponent())
            try DiskQueue.write(try JSONEncoder().encode(state), to: url)
            return true
        } catch {
            return false
        }
    }

    public func load() -> ReplayStreamState? {
        guard let data = try? Data(contentsOf: url) else { return nil }
        guard let state = try? JSONDecoder().decode(ReplayStreamState.self, from: data) else {
            // Unreadable: nothing can be said about that stream; do not trip over it again.
            clear()
            return nil
        }
        return state
    }

    private func file(_ slot: Int) -> URL { chunks.appendingPathComponent(DiskQueue.pad(Int64(slot), 9)) }

    public func keep(_ chunk: ReplayUnsentChunk, slot: Int) -> Bool {
        do {
            try DiskQueue.prepare(chunks)
            let encoder = PropertyListEncoder()
            encoder.outputFormat = .binary
            try DiskQueue.write(try encoder.encode(chunk), to: file(slot))
            return true
        } catch {
            return false
        }
    }

    public func release(slot: Int) {
        try? FileManager.default.removeItem(at: file(slot))
    }

    public func unsent() -> [ReplayUnsentChunk] {
        let files = (try? FileManager.default.contentsOfDirectory(at: chunks, includingPropertiesForKeys: nil)) ?? []
        return files.sorted { $0.lastPathComponent < $1.lastPathComponent }
            .compactMap { try? PropertyListDecoder().decode(ReplayUnsentChunk.self, from: Data(contentsOf: $0)) }
    }

    public func clear() {
        try? FileManager.default.removeItem(at: url)
        try? FileManager.default.removeItem(at: chunks)
    }
}

/// Counters of one stream (ERR-7: everything dropped is counted, by reason).
public struct ReplayStreamStats: Equatable, Sendable {
    /// Looks the adapter refused (masking or encoding failed).
    public var framesDropped = 0
    /// Events left out: before the keyframe of a new segment, or malformed.
    public var eventsDropped = 0
    /// Internal errors (ERR-6 counts these).
    public var errors = 0
    /// Chunks given a sequence.
    public var chunks = 0
    /// Chunks cut again because their body passed the hard limit.
    public var splits = 0
    /// Segments the ring let go (never sent, never numbered).
    public var ringEvictedSegments = 0
    /// Records the sink refused.
    public var refused = 0
    /// Chunks of this stream the queue lost after taking them (evicted or rejected).
    public var lost = 0
    /// Writes of the open stream's state or unsent chunks that failed.
    public var stateFailures = 0
}

/// One stream of one replay (spec 11.1): turns the events of a format adapter into numbered
/// chunks, each wrapped in its OTLP request and handed to the sink, and ends with
/// `ouo.replay.ended`. Nothing here depends on the format (RPL-23).
///
/// - **Segments** (RPL-6, RPL-8, RPL-9): a segment starts with a keyframe: at the start, after a
///   gap or a local loss, on the return to the foreground and every `keyframeIntervalMs`. Until
///   the adapter delivers that keyframe, other events are dropped.
/// - **Chunks** (RPL-4, RPL-10, RPL-11): a chunk closes at `chunkMaxBytes` compressed,
///   `chunkMaxMs`, the end of the stream or the background. A body over the hard limit is cut in
///   two, between lines where it can, inside a line where it must: the pieces still concatenate
///   to the same bytes (RPL-7). The sequence rises by one per chunk and never resets.
/// - **Buffer mode** (SMP-10 to SMP-12): until `capture(trigger:)` closed chunks wait unnumbered
///   in a ring of whole segments covering at least `bufferSeconds`; only whole segments leave it.
///   The trigger numbers them from 0 and sends them, and the stream goes on as in session mode.
/// - **Crash**: chunks not sent yet are also in the store, the open one as of its last look or tick,
///   so `endOpenStream` in the next process sends them. A buffer nobody triggered is sent only when
///   the process crashed: that is its trigger (SMP-12).
/// - **Partial** (RPL-17, RPL-18, RPL-21): a chunk the queue lost or refused marks the stream
///   partial and starts a new segment; a refusal also ends the stream (`max_size`).
///
/// Thread-safe: one lock around everything, the adapter included. That lock is held across
/// encoding and disk writes, so it is never taken by the state a caller reads (`isActive`,
/// `isPartial`, `stats`, `producedChunks`): those are a copy published under a lock of their own,
/// held only to copy a few integers, so a main-thread read never waits for an encode (ERR-4).
public final class ReplayStream {
    public let sessionId: String
    public let replayId: String
    public let streamId: String
    public let config: ReplayStreamConfig

    private let scope: ReplayScope
    private let adapter: ReplayFormatAdapter
    private let sink: ReplaySink
    private let store: ReplayStateStore?
    private let now: () -> EpochMillis
    private let logger: ReplayLogger
    private let lock = NSLock()

    private struct Pending {
        var body: Data
        var start: EpochMillis
        var end: EpochMillis
        var keyframe: Bool
        var viewId: String?
        var slot: Int
    }

    private struct Open {
        var data = Data()
        var start: EpochMillis
        var end: EpochMillis
        var keyframe: Bool
        var viewId: String?
        /// Uncompressed bytes at which the body is compressed to see how large it is.
        var nextTrialAt: Int
        var slot: Int
        /// Changed since the store has it.
        var dirty = true
    }

    private struct RingSegment {
        var startedAt: EpochMillis
        var chunks: [Pending] = []
    }

    private var open: Open?
    private var ring: [RingSegment] = []
    private var ringBytes = 0
    private var needSegment = true
    private var segmentStartedAt: EpochMillis = 0
    private var segmentIndex = -1
    private var nextSlot = 0
    private var nextSequence = 0 { didSet { publish { $0.nextSequence = nextSequence } } }
    private var partial = false { didSet { publish { $0.partial = partial } } }
    private var ended = false { didSet { publish { $0.ended = ended } } }
    private var triggered = false
    private var trigger: ReplayTrigger?
    private var viewId: String?
    private var counters = ReplayStreamStats() { didSet { publish { $0.stats = counters } } }

    /// What readers see, changed only together with the fields above (under `lock`).
    private struct Published {
        var ended = false
        var partial = false
        var nextSequence = 0
        var stats = ReplayStreamStats()
    }

    private let publishedLock = NSLock()
    private var published = Published()

    private func publish(_ change: (inout Published) -> Void) {
        publishedLock.withLock { change(&published) }
    }

    /// `replayId`: 32 lowercase hex characters from the caller, or nil (or anything else) for a
    /// fresh one. The stream id is always fresh: one per process lifetime (RPL-5).
    public init(
        sessionId: String,
        replayId: String? = nil,
        scope: ReplayScope,
        config: ReplayStreamConfig = ReplayStreamConfig(),
        adapter: ReplayFormatAdapter,
        sink: ReplaySink,
        store: ReplayStateStore? = nil,
        logger: ReplayLogger = ReplayLogger(enabled: false),
        now: @escaping () -> EpochMillis = { Clock.nowMillis() }
    ) {
        self.sessionId = sessionId
        self.replayId = replayId.flatMap { Self.isValidId($0) ? $0 : nil } ?? Self.randomId()
        self.streamId = Self.randomId()
        self.scope = scope
        self.config = config
        self.adapter = adapter
        self.sink = sink
        self.store = store
        self.logger = logger
        self.now = now
    }

    /// 128 random bits as 32 lowercase hex characters.
    public static func randomId() -> String {
        var generator = SystemRandomNumberGenerator()
        var bytes = Data(count: 16)
        for i in 0..<16 { bytes[i] = UInt8.random(in: 0...255, using: &generator) }
        return ReplayEnvelope.hex(bytes)
    }

    public static func isValidId(_ id: String) -> Bool {
        id.utf8.count == 32 && id.utf8.allSatisfy { ($0 >= 48 && $0 <= 57) || ($0 >= 97 && $0 <= 102) } && id.utf8.contains { $0 != 48 }
    }

    // MARK: state

    /// False once the stream ended (stopped, refused by the store, or disabled by its own errors).
    /// Never waits for an encode or a write in progress.
    public var isActive: Bool { publishedLock.withLock { !published.ended } }
    public var isPartial: Bool { publishedLock.withLock { published.partial } }
    public var stats: ReplayStreamStats { publishedLock.withLock { published.stats } }
    /// Chunks waiting in the ring (buffer mode before its trigger). Waits for the stream's lock.
    public var bufferedChunks: Int { lock.withLock { ring.reduce(0) { $0 + $1.chunks.count } } }
    /// The next sequence: the number of chunks produced so far.
    public var producedChunks: Int { publishedLock.withLock { published.nextSequence } }

    private var buffering: Bool { config.mode == .buffer && !triggered }

    // MARK: input

    /// One look at the screen. The adapter masks and encodes it; a look it refuses is dropped. False when it
    /// was the same as the one before.
    @discardableResult
    public func look(_ look: ReplayLook, at t: EpochMillis) -> Bool {
        lock.withLock {
            guard !ended else { return true }
            if needSegment || segmentDue(t) {
                needSegment = true
                adapter.requestKeyframe()
            }
            let events: [ReplayEvent]
            do {
                events = try adapter.events(for: look, at: t)
            } catch {
                counters.framesDropped += 1
                logger.warn("frame dropped: \(error)")
                // A masking failure is the format doing its job (PRV-8), not an SDK error.
                if (error as? ReplayFormatError) != .maskingFailed { noteError() }
                return true
            }
            if adapter.selfContainedSegments {
                appendSegment(events)
            } else {
                append(events)
                keepOpen()
            }
            return !events.isEmpty
        }
    }

    public func touch(_ touch: Touch) {
        lock.withLock {
            guard !ended, let event = adapter.touchEvent(touch) else { return }
            append([event])
        }
    }

    /// Call about once a second: closes a chunk that is old enough and lets the ring go of what
    /// it no longer needs.
    public func tick(now t: EpochMillis) {
        lock.withLock {
            guard !ended else { return }
            closeIfOld(t)
            keepOpen()
            if buffering { evictRing(now: t) }
        }
    }

    /// Closes the open chunk now (a host flush).
    public func flush() {
        lock.withLock { closeChunk() }
    }

    /// The app left the foreground (or capture paused): the chunk closes and whatever comes next
    /// starts a new segment with a keyframe (RPL-9, RPL-10).
    public func background() {
        lock.withLock {
            closeChunk()
            needSegment = true
        }
    }

    /// Capture lost something (a dropped event, a stall): the next look starts a new segment.
    public func markGap() {
        lock.withLock { needSegment = true }
    }

    /// The queue lost a chunk of `streamId` after taking it (evicted by its bound, rejected by the
    /// collector). Ignored for another stream's chunk.
    public func chunkLost(streamId: String) {
        lock.withLock {
            guard streamId == self.streamId, !ended else { return }
            counters.lost += 1
            partial = true
            needSegment = true
            persist()
        }
    }

    public func setViewId(_ id: String?) {
        lock.withLock { viewId = id.flatMap { $0.isEmpty ? nil : String($0.prefix(256)) } }
    }

    /// Buffer mode: sends the ring and goes on as session mode (SMP-12). Returns the number of
    /// chunks flushed, nil when there was nothing to trigger (session mode, already triggered,
    /// ended).
    @discardableResult
    public func capture(trigger: ReplayTrigger) -> Int? {
        lock.withLock {
            guard !ended, buffering else { return nil }
            closeChunk()
            triggered = true
            self.trigger = trigger
            // Before the first chunk: a kill from here on still finds the trigger.
            persist()
            var flushed = 0
            let segments = ring
            ring = []
            ringBytes = 0
            var lastHadChunks = false
            for segment in segments {
                lastHadChunks = !segment.chunks.isEmpty
                guard lastHadChunks else { continue }
                segmentIndex += 1
                for chunk in segment.chunks where !ended {
                    emit(chunk)
                    flushed += 1
                }
            }
            // The segment in progress goes on; with nothing in it the next look starts one.
            if !lastHadChunks { needSegment = true }
            persist()
            logger.log("buffer triggered (\(trigger.rawValue)): \(flushed) chunks flushed")
            return flushed
        }
    }

    /// Ends the stream: closes the chunk and sends `ouo.replay.ended`. A buffer that was never
    /// triggered sent nothing, so it ends without a record. Later calls do nothing.
    public func end(reason: ReplayEndReason) {
        lock.withLock { finish(reason) }
    }

    /// Ends the stream without a record and forgets its state (consent withdrawn, PRV-4: nothing
    /// further is emitted). What it buffered is dropped.
    public func abandon() {
        lock.withLock {
            ended = true
            open = nil
            ring = []
            ringBytes = 0
            store?.clear()
        }
    }

    /// Ends the stream a kill left open in an earlier process (RPL-20): sends the chunks it had not
    /// sent, then `ouo.replay.ended` with `partial`. Call before this process's stream produces a
    /// chunk. True when a record was sent.
    @discardableResult
    public static func endOpenStream(store: ReplayStateStore, sink: ReplaySink, reason: ReplayEndReason = .backgroundKill, now: EpochMillis = Clock.nowMillis()) -> Bool {
        var state = store.load()
        var segment = state?.segmentIndex ?? -1
        let trigger = state?.trigger ?? .crash
        for var chunk in store.unsent() where state == nil || state?.streamId == chunk.meta.streamId {
            let next = (state?.lastSequence ?? -1) + 1
            if chunk.meta.mode == ReplayCaptureMode.buffer.rawValue, chunk.meta.trigger == nil {
                // Nobody asked for this buffer, unless the crash did.
                guard state != nil || reason == .crash else { break }
                if chunk.meta.keyframe { segment += 1 }
                chunk.meta.trigger = trigger.rawValue
                chunk.meta.sequence = next
                chunk.meta.segmentIndex = max(0, segment)
            }
            // Below: sent, and killed before the store heard of it.
            guard chunk.meta.sequence >= next else { continue }
            guard sink.put(ReplayEnvelope.chunkRequest(scope: chunk.scope, meta: chunk.meta, body: chunk.body, observedTime: now), streamId: chunk.meta.streamId, sequence: chunk.meta.sequence) else { break }
            let sent = ReplayStreamState(sessionId: chunk.meta.sessionId, replayId: chunk.meta.replayId, streamId: chunk.meta.streamId, lastSequence: chunk.meta.sequence, partial: true, scope: chunk.scope, trigger: state?.trigger, segmentIndex: chunk.meta.segmentIndex)
            state = sent
            _ = store.save(sent)
        }
        guard let state else {
            store.clear()
            return false
        }
        let ended = ReplayEnded(sessionId: state.sessionId, replayId: state.replayId, streamId: state.streamId, endState: "partial", lastSequence: state.lastSequence, endReason: reason.rawValue)
        guard sink.put(ReplayEnvelope.endedRequest(scope: state.scope, ended: ended, time: now), streamId: state.streamId, sequence: nil) else { return false }
        store.clear()
        return true
    }

    // MARK: internals (under `lock`)

    /// `to - from`, saturating: a clock can hand over any pair of times.
    private static func elapsed(from: EpochMillis, to: EpochMillis) -> Int64 {
        let (value, overflow) = to.subtractingReportingOverflow(from)
        return overflow ? (to > from ? .max : .min) : value
    }

    private func segmentDue(_ t: EpochMillis) -> Bool {
        let interval = buffering ? config.ringSegmentMs : config.keyframeIntervalMs
        return t < segmentStartedAt || Self.elapsed(from: segmentStartedAt, to: t) >= interval
    }

    private func noteError() {
        counters.errors += 1
        if counters.errors >= config.selfDisableThreshold, !ended {
            logger.warn("replay disabled after \(counters.errors) internal errors")
            finish(.error)
        }
    }

    private func valid(_ event: ReplayEvent) -> Bool {
        let json = event.json
        guard json.count >= 2, json.count <= config.maxEventBytes,
              json.first == UInt8(ascii: "{"), json.last == UInt8(ascii: "}") else { return false }
        return !json.contains(UInt8(ascii: "\n"))
    }

    private func append(_ events: [ReplayEvent]) {
        for event in events {
            guard !ended else { return }
            guard valid(event) else {
                // What the adapter thinks it sent is not in the payload: later events may build on it.
                counters.eventsDropped += 1
                needSegment = true
                adapter.requestKeyframe()
                noteError()
                continue
            }
            if needSegment {
                guard event.keyframe else {
                    counters.eventsDropped += 1
                    continue
                }
                closeChunk()
                guard !ended else { return }
                if buffering {
                    ring.append(RingSegment(startedAt: event.t))
                } else {
                    segmentIndex += 1
                }
                needSegment = false
                segmentStartedAt = event.t
                open = newChunk(event, keyframe: true)
            }
            if open == nil {
                open = newChunk(event, keyframe: false)
            }
            open?.data.append(event.json)
            open?.data.append(UInt8(ascii: "\n"))
            open?.dirty = true
            if let end = open?.end, event.t > end { open?.end = event.t }
            closeIfFull()
            closeIfOld(event.t)
        }
    }

    private func newChunk(_ first: ReplayEvent, keyframe: Bool) -> Open {
        Open(start: first.t, end: first.t, keyframe: keyframe, viewId: viewId, nextTrialAt: config.chunkMaxBytes, slot: takeSlot())
    }

    private func takeSlot() -> Int {
        nextSlot += 1
        return nextSlot
    }

    /// The open chunk as it is now, in the store.
    private func keepOpen() {
        guard let store, !ended, let o = open, o.dirty, !o.data.isEmpty else { return }
        open?.dirty = false
        // A body over the limit is cut when the chunk closes; one that does not compress is dropped there.
        guard let body = try? adapter.compress(o.data), !body.isEmpty, body.count <= ReplayStreamConfig.hardLimitBytes else { return }
        keep(Pending(body: body, start: o.start, end: o.end, keyframe: o.keyframe, viewId: o.viewId, slot: o.slot), in: store)
    }

    private func keep(_ chunk: Pending, in store: ReplayStateStore) {
        if !store.keep(ReplayUnsentChunk(meta: meta(chunk, sequence: buffering ? 0 : nextSequence), scope: scope, body: chunk.body), slot: chunk.slot) { counters.stateFailures += 1 }
    }

    /// RPL-25: one look of a self-contained format is one segment in one chunk. Nothing is added
    /// to its body and it is never cut (a cut video plays in neither half): a body over the hard
    /// limit is dropped and counted.
    private func appendSegment(_ events: [ReplayEvent]) {
        guard let event = events.first else { return }
        guard events.count == 1, event.keyframe, !event.json.isEmpty, event.json.count <= config.maxEventBytes else {
            counters.eventsDropped += 1
            noteError()
            return
        }
        closeChunk()
        guard !ended else { return }
        let body: Data
        do {
            body = try adapter.compress(event.json)
        } catch {
            counters.eventsDropped += 1
            noteError()
            return
        }
        guard !body.isEmpty, body.count <= ReplayStreamConfig.hardLimitBytes else {
            logger.warn("segment dropped: \(body.count) bytes is over the chunk limit")
            counters.framesDropped += 1
            needSegment = true
            return
        }
        let end = max(event.t, event.until ?? event.t)
        let chunk = Pending(body: body, start: event.t, end: end, keyframe: true, viewId: viewId, slot: takeSlot())
        needSegment = false
        segmentStartedAt = event.t
        if buffering {
            ring.append(RingSegment(startedAt: event.t, chunks: [chunk]))
            ringBytes += body.count
            if let store { keep(chunk, in: store) }
            evictRing(now: end)
        } else {
            segmentIndex += 1
            emit(chunk)
        }
    }

    /// The compressed size is only known by compressing: the body is tried when its uncompressed
    /// bytes reach the limit, and again once enough was added that it could have reached it.
    private func closeIfFull() {
        guard let o = open, o.data.count >= o.nextTrialAt else { return }
        do {
            let compressed = try adapter.compress(o.data)
            if compressed.count >= config.chunkMaxBytes {
                closeChunk(compressed: compressed)
            } else {
                open?.nextTrialAt = o.data.count + (config.chunkMaxBytes - compressed.count)
            }
        } catch {
            closeChunk()
        }
    }

    private func closeIfOld(_ t: EpochMillis) {
        guard let o = open else { return }
        if t < o.start || Self.elapsed(from: o.start, to: t) >= config.chunkMaxMs { closeChunk() }
    }

    private func closeChunk(compressed: Data? = nil) {
        guard let o = open else { return }
        open = nil
        guard !o.data.isEmpty, !ended else { return }
        let bodies: [Data]
        do {
            bodies = try split(o.data, compressed: compressed)
        } catch {
            // Its events are gone: nothing was numbered, so no hole, but a gap in what was seen.
            logger.warn("chunk dropped, compression failed: \(error)")
            counters.eventsDropped += 1
            needSegment = true
            store?.release(slot: o.slot)
            noteError()
            return
        }
        if bodies.count > 1 { counters.splits += bodies.count - 1 }
        for (i, body) in bodies.enumerated() where !ended {
            let chunk = Pending(body: body, start: o.start, end: o.end, keyframe: o.keyframe && i == 0, viewId: o.viewId, slot: i == 0 ? o.slot : takeSlot())
            if buffering {
                guard !ring.isEmpty else { continue }
                ring[ring.count - 1].chunks.append(chunk)
                ringBytes += body.count
                if let store { keep(chunk, in: store) }
                evictRing(now: o.end)
            } else {
                emit(chunk)
            }
        }
    }

    /// The compressed bodies of `payload`, each within the hard limit (RPL-11). A body over it is
    /// cut in two at the line break nearest its middle, or in the middle of a line when it has
    /// none, and each half is compressed on its own.
    private func split(_ payload: Data, compressed: Data? = nil) throws -> [Data] {
        let body = try compressed ?? adapter.compress(payload)
        guard !body.isEmpty else { throw ReplayFormatError.encodingFailed }
        if body.count <= ReplayStreamConfig.hardLimitBytes || payload.count < 2 { return [body] }
        let bytes = [UInt8](payload)
        let mid = bytes.count / 2
        var cut = mid
        for distance in 0..<mid {
            // A cut after a newline keeps whole lines on both sides.
            if bytes[mid + distance] == UInt8(ascii: "\n"), mid + distance + 1 < bytes.count {
                cut = mid + distance + 1
                break
            }
            if bytes[mid - distance - 1] == UInt8(ascii: "\n"), mid - distance > 0 {
                cut = mid - distance
                break
            }
        }
        return try split(Data(bytes[..<cut])) + split(Data(bytes[cut...]))
    }

    /// Only whole segments leave the ring, and only while what stays still covers the window: the
    /// oldest goes once the one after it started `bufferSeconds` ago or earlier.
    private func evictRing(now t: EpochMillis) {
        let window = Int64(config.bufferSeconds * 1000)
        while ring.count > 1, Self.elapsed(from: ring[1].startedAt, to: t) >= window {
            dropOldestSegment()
        }
        while ring.count > 1, ringBytes > config.ringMaxBytes {
            dropOldestSegment()
        }
        if ringBytes > config.ringMaxBytes {
            // One segment alone is over the bound: it goes whole, and capture starts over.
            dropOldestSegment()
            if let o = open { store?.release(slot: o.slot) }
            open = nil
            needSegment = true
        }
    }

    private func dropOldestSegment() {
        guard let first = ring.first else { return }
        ringBytes -= first.chunks.reduce(0) { $0 + $1.body.count }
        ring.removeFirst()
        first.chunks.forEach { store?.release(slot: $0.slot) }
        counters.ringEvictedSegments += 1
    }

    private func emit(_ chunk: Pending) {
        guard !ended else { return }
        let sequence = nextSequence
        nextSequence += 1
        counters.chunks += 1
        let request = ReplayEnvelope.chunkRequest(scope: scope, meta: meta(chunk, sequence: sequence), body: chunk.body, observedTime: now())
        if sink.put(request, streamId: streamId, sequence: sequence) {
            persist()
            store?.release(slot: chunk.slot)
            return
        }
        // RPL-18: the store cannot take more. The sequence is spent, so the stream has a hole.
        counters.refused += 1
        partial = true
        persist()
        logger.warn("replay store refused chunk \(sequence): capture stops")
        finish(.maxSize)
    }

    private func meta(_ chunk: Pending, sequence: Int) -> ReplayChunkMeta {
        ReplayChunkMeta(
            sessionId: sessionId, replayId: replayId, streamId: streamId,
            segmentIndex: max(0, segmentIndex), sequence: sequence, keyframe: chunk.keyframe,
            startTime: chunk.start, endTime: max(chunk.start, chunk.end),
            format: adapter.formatId, encoding: adapter.encoding, masked: adapter.masked,
            mode: config.mode.rawValue, trigger: config.mode == .buffer && triggered ? (trigger ?? .manual).rawValue : nil,
            viewId: chunk.viewId
        )
    }

    private func persist() {
        guard let store, !ended, !buffering else { return }
        let state = ReplayStreamState(sessionId: sessionId, replayId: replayId, streamId: streamId, lastSequence: nextSequence > 0 ? nextSequence - 1 : nil, partial: partial, scope: scope, trigger: trigger, segmentIndex: trigger == nil ? nil : segmentIndex)
        if !store.save(state) { counters.stateFailures += 1 }
    }

    private func finish(_ reason: ReplayEndReason) {
        guard !ended else { return }
        if buffering {
            ended = true
            open = nil
            ring = []
            ringBytes = 0
            store?.clear()
            return
        }
        closeChunk()
        guard !ended else { return }
        ended = true
        let record = ReplayEnded(
            sessionId: sessionId, replayId: replayId, streamId: streamId,
            endState: partial ? "partial" : "complete",
            lastSequence: nextSequence > 0 ? nextSequence - 1 : nil,
            endReason: reason.rawValue
        )
        if sink.put(ReplayEnvelope.endedRequest(scope: scope, ended: record, time: now()), streamId: streamId, sequence: nil) {
            store?.clear()
        } else {
            // The state stays: the next launch ends the stream (as partial).
            counters.refused += 1
        }
        logger.log("stream \(streamId) ended: \(record.endState), \(reason.rawValue), \(nextSequence) chunks")
    }
}
