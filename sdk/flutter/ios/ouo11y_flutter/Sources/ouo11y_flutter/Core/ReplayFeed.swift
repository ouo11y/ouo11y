import Foundation

/// The replay of this process: finished pictures from Dart go into one `ReplayStream` (`ouo-frames/3`)
/// and on to the disk queue of `ReplayDelivery`. What `OTLPReplayRecorder` (sdk/ios) does around its
/// capture loop, without the capture.
///
/// Called on the main thread. The stream, the encoder and the disk are only touched on `queue`, in the
/// order of the calls; the main thread reads published state (`isActive`, `stats`) and never waits.
final class ReplayFeed {
    /// One stream and what the main thread knows about its frames.
    private final class Live {
        let stream: ReplayStream
        /// A dropped keyframe is still owed. Main thread.
        var owesKeyframe = false
        private let lock = NSLock()
        private var waiting = 0
        private var isDiscarded = false

        init(_ stream: ReplayStream) { self.stream = stream }

        /// At most one frame waits for the queue, beside the one being encoded.
        func takeSlot() -> Bool {
            lock.withLock {
                guard waiting == 0 else { return false }
                waiting = 1
                return true
            }
        }

        func freeSlot() { lock.withLock { waiting = 0 } }

        /// Consent withdrawn: what is still queued for this stream is not encoded any more.
        var discarded: Bool {
            get { lock.withLock { isDiscarded } }
            set { lock.withLock { isDiscarded = newValue } }
        }
    }

    typealias MakeDelivery = (_ logsUrl: URL, _ authorization: String, _ directory: URL, _ logger: ReplayLogger) -> ReplayDelivery

    private let queue = DispatchQueue(label: "dev.ouo.replay.otlp", qos: .utility)
    private let directory: URL
    private let makeDelivery: MakeDelivery

    private var live: Live?
    private var makeStream: ((_ sessionId: String, ReplayDelivery) -> ReplayStream)?
    /// One per process: two on one folder would send the same files. Its URL and credential stay.
    private var delivery: ReplayDelivery?
    private var timer: Timer?
    private var logger = ReplayLogger(enabled: false)

    /// Counters outlive their stream, so what Dart reads only grows.
    private let countLock = NSLock()
    private var counters: [String: Int] = [:]
    private var counted: [ReplayStream] = []

    /// Default folder: that of the native recorders, `Library/Application Support/ouo/replay`.
    init(
        directory: URL = ReplayDelivery.defaultDirectory.deletingLastPathComponent(),
        makeDelivery: @escaping MakeDelivery = { ReplayDelivery(logsUrl: $0, authorization: $1, directory: $2, logger: $3) }
    ) {
        self.directory = directory
        self.makeDelivery = makeDelivery
    }

    private var outbox: URL { directory.appendingPathComponent(ReplayDelivery.defaultDirectory.lastPathComponent, isDirectory: true) }
    private var store: FileReplayStateStore { FileReplayStateStore(url: directory.appendingPathComponent(FileReplayStateStore.defaultURL.lastPathComponent)) }

    // MARK: lifecycle

    /// Starts a stream; one that is open ends first with reason `stop`. False when the options cannot be used.
    func start(_ args: [String: Any]) -> Bool {
        end(.stop)
        guard let sessionId = Args.string(args["sessionId"]), !sessionId.isEmpty else {
            // `session.id` is required on every chunk (RPL-13).
            count("replay.no_session")
            return false
        }
        guard let project = Args.string(args["projectId"]), !project.isEmpty,
              let token = Args.string(args["projectToken"]), !token.isEmpty else {
            count("replay.option_problems")
            return false
        }
        var otlp: [String: Any] = [:]
        for key in ["logsUrl", "resource", "schemaUrl", "scopeVersion", "previousExit"] { otlp[key] = args[key] }
        var raw: [String: Any] = ["otlp": otlp]
        if let seconds = args["bufferSeconds"], !(seconds is NSNull) { raw["buffer"] = ["seconds": seconds] }
        let logger = ReplayLogger(enabled: Args.bool(args["debug"]) ?? false)
        self.logger = logger

        let options: ReplayOTLPOptions
        switch ReplayOTLPOptions.parse(raw) {
        case .otlp(let parsed, let problems):
            note(problems)
            options = parsed
        case .off(let problems):
            note(problems)
            return false
        case .legacy:
            return false
        }

        let delivery = self.delivery ?? makeDelivery(options.logsUrl, ChunkUploader.basicAuthorization(projectId: project, projectToken: token), outbox, logger)
        self.delivery = delivery
        let store = self.store
        let previousExit = options.previousExit
        // The stream a kill left open ends first (RPL-20), then what earlier runs queued is sent. On
        // the queue, so before any chunk of this stream and after the end of the one before it.
        queue.async {
            ReplayStream.endOpenStream(store: store, sink: delivery, reason: previousExit)
            delivery.drain {}
        }
        delivery.onLoss = { [weak self] streamId in
            // The reference on the main thread, the stream's lock on the queue.
            DispatchQueue.main.async {
                guard let self, let stream = self.live?.stream else { return }
                self.queue.async { stream.chunkLost(streamId: streamId) }
            }
        }
        makeStream = { session, delivery in
            ReplayStream(
                sessionId: session, scope: options.scope, config: options.streamConfig,
                adapter: PixelFormatAdapter(jpegQuality: 0.5, masked: true),
                sink: delivery, store: store, logger: logger
            )
        }
        open(sessionId, delivery)
        return true
    }

    /// Ends the stream with `ouo.replay.ended`.
    func end(_ reason: ReplayEndReason) {
        stopTicking()
        guard let live else { return }
        self.live = nil
        finish(live.stream, reason)
    }

    /// A new session is a new replay (spec 11.1): the stream ends with `session_end` and a new one starts.
    func rotate(to sessionId: String) {
        guard let old = live?.stream, let delivery, !sessionId.isEmpty, sessionId != old.sessionId else { return }
        open(sessionId, delivery)
        finish(old, .sessionEnd)
    }

    /// Consent withdrawn (PRV-4): no end record, and everything not yet accepted is deleted.
    func discard(completion: @escaping () -> Void) {
        stopTicking()
        let live = self.live
        self.live = nil
        live?.discarded = true
        queue.async { [delivery, outbox, store] in
            live?.stream.abandon()
            if let delivery { delivery.discardPending() } else { ReplayDelivery.discardPending(in: outbox) }
            store.clear()
            if let live { self.retire(live.stream) }
            completion()
        }
    }

    // MARK: input

    /// False when no stream records (it ended on its own, or none was started): Dart stops capturing.
    func frame(_ picture: Picture) -> Bool {
        guard let live = recording() else { return false }
        startTicking()
        // The screen of a user's feedback is rare and wanted: it does not need the slot.
        let slot = picture.reason != .feedback
        guard !slot || live.takeSlot() else {
            count("replay.frames_dropped")
            if picture.keyframe { live.owesKeyframe = true }
            return true
        }
        let keyframe = picture.keyframe || live.owesKeyframe
        live.owesKeyframe = false
        queue.async {
            if slot { live.freeSlot() }
            guard !live.discarded else { return }
            if keyframe { live.stream.markGap() }
            autoreleasepool {
                if let look = picture.look() {
                    live.stream.look(look, at: picture.at)
                } else {
                    self.count("replay.frames_dropped")
                }
            }
        }
        return true
    }

    func touch(_ touch: Touch) {
        onStream { $0.touch(touch) }
    }

    /// Capture paused: the chunk closes and what comes next starts a new segment (RPL-8, RPL-9).
    func gap() {
        stopTicking()
        onStream(drain: true) { $0.background() }
    }

    func capture(trigger: String) {
        let known = ReplayTrigger(rawValue: trigger)
        if known == nil { count("replay.unknown_trigger") }
        onStream(drain: true) { $0.capture(trigger: known ?? .manual) }
    }

    func setViewId(_ id: String) {
        onStream { $0.setViewId(id) }
    }

    /// `completion` runs, on another thread, once the open chunk was cut and a send was tried.
    func flush(completion: @escaping () -> Void) {
        let stream = live?.stream
        queue.async { [delivery] in
            stream?.flush()
            if let delivery { delivery.drain(completion: completion) } else { completion() }
        }
    }

    // MARK: diagnostics

    /// The counters of `replayDiagnostics()` in the native recorders, under the same names.
    func diagnostics() -> [String: Int] {
        var (out, streams) = countLock.withLock { (counters, counted) }
        for stream in streams { Self.add(stream.stats, to: &out) }
        if streams.isEmpty { Self.add(ReplayStreamStats(), to: &out) }
        let sent = delivery?.stats ?? ReplayDelivery.Stats()
        out["replay.accepted"] = sent.accepted
        out["replay.partial_rejected"] = sent.partialRejected
        out["replay.rejected_status"] = sent.rejectedStatus
        out["replay.evicted"] = sent.evicted
        return out
    }

    private static func add(_ s: ReplayStreamStats, to out: inout [String: Int]) {
        out["replay.frames_dropped", default: 0] += s.framesDropped
        out["replay.events_dropped", default: 0] += s.eventsDropped
        out["replay.errors", default: 0] += s.errors
        out["replay.chunks", default: 0] += s.chunks
        out["replay.chunk_splits", default: 0] += s.splits
        out["replay.ring_evicted_segments", default: 0] += s.ringEvictedSegments
        out["replay.store_refused", default: 0] += s.refused
        out["replay.chunks_lost", default: 0] += s.lost
        out["replay.state_failures", default: 0] += s.stateFailures
    }

    private func count(_ key: String, _ n: Int = 1) {
        countLock.withLock { counters[key, default: 0] += n }
    }

    private func note(_ problems: [String]) {
        guard !problems.isEmpty else { return }
        count("replay.option_problems", problems.count)
        problems.forEach { logger.warn("option: \($0)") }
    }

    // MARK: internals

    private func open(_ sessionId: String, _ delivery: ReplayDelivery) {
        guard let stream = makeStream?(sessionId, delivery) else { return }
        countLock.withLock { counted.append(stream) }
        live = Live(stream)
        startTicking()
        logger.log("replay started: session=\(sessionId) replay=\(stream.replayId) stream=\(stream.streamId)")
    }

    private func finish(_ stream: ReplayStream, _ reason: ReplayEndReason) {
        queue.async { [delivery] in
            stream.end(reason: reason)
            delivery?.drain {}
            self.retire(stream)
        }
    }

    /// The stream produces nothing more: its numbers move into the totals.
    private func retire(_ stream: ReplayStream) {
        countLock.withLock {
            guard let i = counted.firstIndex(where: { $0 === stream }) else { return }
            counted.remove(at: i)
            Self.add(stream.stats, to: &counters)
        }
    }

    /// The stream that records. One that ended on its own (the store refused a chunk, too many errors) is let go.
    private func recording() -> Live? {
        guard let live else { return nil }
        if live.stream.isActive { return live }
        logger.warn("replay stream ended: capture stops")
        stopTicking()
        self.live = nil
        retire(live.stream)
        return nil
    }

    private func onStream(drain: Bool = false, _ body: @escaping (ReplayStream) -> Void) {
        guard let live = recording() else { return }
        queue.async { [delivery] in
            guard !live.discarded else { return }
            body(live.stream)
            if drain { delivery?.drain {} }
        }
    }

    /// Once a second while frames come (`gap` stops it): closes a chunk that is old enough.
    private func startTicking() {
        guard timer == nil else { return }
        let timer = Timer(timeInterval: 1, repeats: true) { [weak self] _ in
            self?.onStream { $0.tick(now: Clock.nowMillis()) }
        }
        RunLoop.main.add(timer, forMode: .common)
        self.timer = timer
    }

    private func stopTicking() {
        timer?.invalidate()
        timer = nil
    }
}
