#if canImport(UIKit)
import UIKit
import OuoReplayCore
import OuoReplayObjC
import OuoReplaySentryCore

/// The pixel recorders over OTLP (ADR-0021 decision 5, client SDK spec 11), picked by
/// `replay.mode`:
///
/// - `pixel/frames` (`ouo-frames/3`): "when to look" is the main run-loop
///   observer's and the `CapturePacer`'s; each look is a `PixelLook` for `PixelFormatAdapter`.
/// - `pixel/video` (`ouo-video/1`): sentry-cocoa's recorder core (`SentryCoreRecorder`) paces,
///   renders and encodes 5 s H.264 segments; its masking is ours (`ReplayMaskPlanner`, the same
///   plan as frames). Each finished segment, with the touches made during it, is one `VideoLook`
///   for `VideoFormatAdapter`, so one chunk and one segment (RPL-25).
///
/// Numbering, chunking, the buffer ring and the end record are `ReplayStream`'s; the disk queue is
/// `ReplayDelivery`'s. Host mask overrides come from `ReplayMaskRegistry`, which does not depend
/// on this recorder.
///
/// Main thread: the pacer, the view walk, the masking plan and the render.
/// `queue`: everything else. Failure isolation (ERR-1): UIKit calls that can raise run inside
/// `OuoReplayCatch`; a look that fails is dropped and counted; after `faultLimit` faults on the
/// main thread, or the stream's own limit, capture stops and the stream ends with reason `error`.
final class OTLPReplayRecorder {
    /// `.workItem`, as on every queue of the SDK: by default a queue may keep what its blocks autoreleased for
    /// as long as another block is waiting.
    static let queue = DispatchQueue(label: "dev.ouo.replay.otlp", qos: .utility, autoreleaseFrequency: .workItem)
    private static let faultLimit = 20

    private let config: OuoReplayConfig
    private let options: ReplayOTLPOptions
    private let rules: RedactionRules
    private let logger: ReplayLogger
    private let capturer: ScreenCapturer
    private let delivery: ReplayDelivery
    private let store: FileReplayStateStore
    private let touchObserver = TouchObserver.make()
    let mode: ReplayMode
    var kind: ReplayRecorderKind { video == nil ? .frames : .sentryVideo }
    /// `pixel/video`: the core that captures, masks (with our plan) and encodes. Nil for frames.
    private let video: SentryCoreRecorder?
    private let videoPlanner: ReplayMaskPlanner?
    /// Touches waiting for the video segment they were made in (any thread).
    private let touchLock = NSLock()
    private var pendingTouches: [Touch] = []

    /// Main thread from here on. The stream itself is thread-safe; the reference changes on a
    /// session rotation.
    private var stream: ReplayStream {
        didSet { shared.withLock { sharedStream = stream } }
    }
    private var pacer: CapturePacer
    private var captureInFlight = false
    private var agreement = MaskAgreement()
    /// What the last frame masked.
    private var lastAreas: [RedactionPlanner.Area] = []
    private var runLoopObserver: CFRunLoopObserver?
    private var keepAlive: Timer?
    private var wakeTimer: Timer?
    private var observers: [NSObjectProtocol] = []
    private var attachedWindow: UIWindow?
    private var pausedByHost = false
    private var stopped = false

    /// What other threads read (`isRecording`, `diagnostics()`, from the JavaScript thread without
    /// a hop to the main thread): written on the main thread, under a lock held only to copy.
    private let shared = NSLock()
    private var sharedRecording = false
    private var sharedStream: ReplayStream
    private var sharedFaults = 0
    private var sharedMaskDrops = 0
    private(set) var isRecording: Bool {
        get { shared.withLock { sharedRecording } }
        set { shared.withLock { sharedRecording = newValue } }
    }
    private var faults: Int {
        get { shared.withLock { sharedFaults } }
        set { shared.withLock { sharedFaults = newValue } }
    }
    private var maskDrops: Int {
        get { shared.withLock { sharedMaskDrops } }
        set { shared.withLock { sharedMaskDrops = newValue } }
    }

    init(config: OuoReplayConfig, delivery: ReplayDelivery, store: FileReplayStateStore) {
        var rules = config.redactionRules
        rules.strict = true
        let logger = ReplayLogger(enabled: config.debug)
        self.config = config
        let options = config.otlp
        self.options = options
        self.rules = rules
        self.logger = logger
        self.delivery = delivery
        self.store = store
        // The video core looks at its own pace (1 frame/s while the screen changes): a session.
        let mode = options.recorder == .pixelVideo ? .session : options.cadence.resolved(physicalMemory: ProcessInfo.processInfo.physicalMemory)
        self.mode = mode
        self.pacer = CapturePacer(mode: mode, interval: config.frameInterval)
        self.capturer = ScreenCapturer(rules: rules, maxLongestSide: config.maxLongestSide, logger: logger)
        let stream = Self.makeStream(sessionId: config.sessionId(), replayId: options.replayId, config: config, options: options, rules: rules, delivery: delivery, store: store, logger: logger)
        self.stream = stream
        self.sharedStream = stream
        if options.recorder == .pixelVideo {
            let planner = ReplayMaskPlanner(rules: rules)
            let core = SentryCoreRecorder(options: .init(
                directory: config.directory.appendingPathComponent("video-frames", isDirectory: true),
                plan: { planner.plan($0) },
                confirm: { planner.confirm($0) }
            ))
            if config.debug {
                OuoSentryCoreLog.minimum = .debug
                OuoSentryCoreLog.sink = { level, message in logger.log("video core \(level): \(message)") }
            }
            video = core
            videoPlanner = planner
            core.onCapture = { timing in OuoReplay.captureStats.record(millis: timing.mainThread * 1000) }
            core.onDrop = { [weak self] in self?.maskDrops += 1 }
            core.onSegment = { [weak self] segment in self?.ship(segment) }
        } else {
            video = nil
            videoPlanner = nil
        }
    }

    private static func makeStream(sessionId: String, replayId: String?, config: OuoReplayConfig, options: ReplayOTLPOptions, rules: RedactionRules, delivery: ReplayDelivery, store: FileReplayStateStore, logger: ReplayLogger) -> ReplayStream {
        // Secure fields are masked whatever the options say, so masking always ran on a frame.
        let adapter: ReplayFormatAdapter = options.recorder == .pixelVideo
            ? VideoFormatAdapter(masked: true)
            : PixelFormatAdapter(jpegQuality: config.jpegQuality, masked: true)
        return ReplayStream(sessionId: sessionId, replayId: replayId, scope: options.scope, config: options.streamConfig, adapter: adapter, sink: delivery, store: store, logger: logger)
    }

    // MARK: streams still ending (main thread)

    /// Streams whose end waits for the video core's last segment (`end`). A new recorder starts
    /// only once none is left: they share the one open-stream file, and a start before their end
    /// read it as a stream a kill left open and sent a false `partial` end for it (RPL-20). A
    /// consent withdrawal abandons them, so their end record is never sent (PRV-4).
    private static var ending: [ReplayStream] = []
    private static var afterEnding: [() -> Void] = []

    private static func whenNoneEnding(_ then: @escaping () -> Void) {
        if ending.isEmpty { then() } else { afterEnding.append(then) }
    }

    private static func runAfterEndingIfIdle() {
        guard ending.isEmpty, !afterEnding.isEmpty else { return }
        let waiting = afterEnding
        afterEnding = []
        waiting.forEach { $0() }
    }

    /// Consent withdrawn: every stream still ending ends without a record. On the queue, so before
    /// anything the caller queues next.
    static func abandonEnding() {
        let streams = ending
        ending = []
        if !streams.isEmpty { queue.async { streams.forEach { $0.abandon() } } }
        runAfterEndingIfIdle()
    }

    // MARK: lifecycle

    func start() {
        Self.whenNoneEnding { [weak self] in self?.begin() }
    }

    /// The stream a kill left open ends first (RPL-20), then what earlier runs queued is sent.
    /// On the queue, so before any chunk of this process.
    static func recover(_ config: OuoReplayConfig, delivery: ReplayDelivery, store: FileReplayStateStore) {
        let previousExit = config.otlp.previousExit
        let directory = config.directory
        queue.async {
            ReplayFolder.removeRetiredFiles(in: directory)
            ReplayStream.endOpenStream(store: store, sink: delivery, reason: previousExit)
            delivery.drain {}
        }
    }

    private func begin() {
        guard !stopped else { return }
        Self.recover(config, delivery: delivery, store: store)
        delivery.onLoss = { [weak self] streamId in
            // The reference on the main thread, the stream's lock on the queue.
            DispatchQueue.main.async {
                guard let stream = self?.stream else { return }
                Self.queue.async { stream.chunkLost(streamId: streamId) }
            }
        }
        guard !stream.sessionId.isEmpty else {
            // `session.id` is required on every chunk (RPL-13): without one nothing is recorded.
            logger.warn("no session id: replay not started")
            OuoReplay.count("replay.no_session")
            stopped = true
            return
        }
        let center = NotificationCenter.default
        observers = [
            center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
                guard let self, !self.stopped else { return }
                self.stopCapture()
                self.closeForGap()
            },
            center.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
                guard let self, !self.pausedByHost, !self.stopped else { return }
                self.resumeCapture()
            },
        ]
        pausedByHost = false
        resumeCapture()
        logger.log("started otlp logs=\(options.logsUrl.absoluteString) mode=\(options.recorder.rawValue) cadence=\(mode.rawValue) buffer=\(options.bufferSeconds.map { "\($0)s" } ?? "off") replay=\(stream.replayId) stream=\(stream.streamId)")
    }

    func pause() {
        pausedByHost = true
        stopCapture()
        closeForGap()
    }

    func resume() {
        pausedByHost = false
        guard !stopped else { return }
        resumeCapture()
    }

    func stop() {
        end(.stop)
    }

    /// Stops capture and ends the stream with `ouo.replay.ended`.
    func end(_ reason: ReplayEndReason) {
        stopCapture()
        stopped = true
        observers.forEach { NotificationCenter.default.removeObserver($0) }
        observers = []
        detachTouchObserver()
        let stream = self.stream
        Self.ending.append(stream)
        afterVideoSegment { [delivery] in
            // Gone from the list: consent was withdrawn meanwhile, the stream ends without a record.
            if Self.ending.contains(where: { $0 === stream }) {
                Self.ending.removeAll { $0 === stream }
                Self.queue.async {
                    stream.end(reason: reason)
                    delivery.drain {}
                }
            }
            Self.runAfterEndingIfIdle()
        }
    }

    /// Runs `then` (main thread) once the video core handed over the segment it had open, so a
    /// stream ends or rotates after its last chunk. At once for frames.
    private func afterVideoSegment(_ then: @escaping () -> Void) {
        guard let video else { return then() }
        video.flush(completion: then)
    }

    /// Consent withdrawn (PRV-4): capture stops, nothing further is sent (no end record either, not
    /// even of a stream still ending) and what is queued is deleted.
    func discard(completion: (() -> Void)?) {
        stopCapture()
        stopped = true
        observers.forEach { NotificationCenter.default.removeObserver($0) }
        observers = []
        detachTouchObserver()
        Self.abandonEnding()
        let stream = self.stream
        Self.queue.async { [delivery] in
            stream.abandon()
            delivery.discardPending()
            completion?()
        }
    }

    func flush(completion: (() -> Void)?) {
        let stream = self.stream
        Self.queue.async { [delivery] in
            stream.flush()
            delivery.drain { DispatchQueue.main.async { completion?() } }
        }
    }

    /// A new session is a new replay (spec 11.1): the stream ends with `session_end` and a new
    /// replay and stream start for `newId`. A buffer starts over untriggered.
    func sessionDidRotate(newId: String) {
        guard !stopped, !newId.isEmpty, newId != stream.sessionId else { return }
        // The open video segment belongs to the old session: cut it first.
        afterVideoSegment { [weak self] in self?.rotate(to: newId) }
    }

    private func rotate(to newId: String) {
        guard !stopped, newId != stream.sessionId else { return }
        let old = stream
        stream = Self.makeStream(sessionId: newId, replayId: nil, config: config, options: options, rules: rules, delivery: delivery, store: store, logger: logger)
        Self.queue.async { [delivery] in
            old.end(reason: .sessionEnd)
            delivery.drain {}
        }
        logger.log("session rotated -> \(newId): replay=\(stream.replayId) stream=\(stream.streamId)")
    }

    func screenDidChange() {
        guard isRecording, video == nil else { return }
        let now = ProcessInfo.processInfo.systemUptime
        pacer.screenDidChange(now: now)
        scheduleWake(now: now)
    }

    /// The screen at a feedback, kept even when nothing changed: a keyframe (and so a segment).
    func frameForFeedback() {
        guard isRecording, video == nil else { return }
        // On the queue: the stream's lock is held while it encodes, the main thread never takes it.
        let stream = self.stream
        Self.queue.async { stream.markGap() }
        let now = ProcessInfo.processInfo.systemUptime
        pacer.requestFrame(.feedback, at: now)
        scheduleWake(now: now)
    }

    func capture(trigger: ReplayTrigger) {
        let stream = self.stream
        Self.queue.async { [delivery] in
            stream.capture(trigger: trigger)
            delivery.drain {}
        }
    }

    func setViewId(_ id: String) {
        let stream = self.stream
        Self.queue.async { stream.setViewId(id) }
    }

    /// Any thread: published values only, never the main thread's state.
    func diagnostics() -> [String: Int] {
        let (stream, faults, maskDrops) = shared.withLock { (sharedStream, sharedFaults, sharedMaskDrops) }
        let s = stream.stats
        let d = delivery.stats
        return [
            "replay.frames_dropped": s.framesDropped + maskDrops,
            "replay.events_dropped": s.eventsDropped,
            "replay.errors": s.errors + faults,
            "replay.chunks": s.chunks,
            "replay.chunk_splits": s.splits,
            "replay.ring_evicted_segments": s.ringEvictedSegments,
            "replay.store_refused": s.refused,
            "replay.chunks_lost": s.lost,
            "replay.state_failures": s.stateFailures,
            "replay.accepted": d.accepted,
            "replay.partial_rejected": d.partialRejected,
            "replay.rejected_status": d.rejectedStatus,
            "replay.evicted": d.evicted,
        ]
    }

    // MARK: capture loop

    /// Closes the chunk; what is captured next starts a new segment (RPL-8, RPL-9).
    private func closeForGap() {
        let stream = self.stream
        Self.queue.async { [delivery] in
            stream.background()
            delivery.drain {}
        }
    }

    private func resumeCapture() {
        guard !isRecording, !stopped else { return }
        isRecording = true
        if let video {
            if let window = ScreenCapturer.keyWindow() { attachTouchObserverIfNeeded(window) }
            video.start()
            let timer = Timer(timeInterval: 1, repeats: true) { [weak self] _ in self?.tick() }
            RunLoop.main.add(timer, forMode: .common)
            keepAlive = timer
            return
        }
        let now = ProcessInfo.processInfo.systemUptime
        pacer.requestFrame(.resume, at: now)
        let observer = CFRunLoopObserverCreateWithHandler(nil, CFRunLoopActivity.beforeWaiting.rawValue, true, CFIndex.max) { [weak self] _, _ in
            self?.captureIfDue()
        }
        CFRunLoopAddObserver(CFRunLoopGetMain(), observer, .commonModes)
        runLoopObserver = observer
        let timer = Timer(timeInterval: min(config.frameInterval, 1), repeats: true) { [weak self] _ in self?.tick() }
        RunLoop.main.add(timer, forMode: .common)
        keepAlive = timer
        scheduleWake(now: now)
    }

    private func stopCapture() {
        if let observer = runLoopObserver {
            CFRunLoopRemoveObserver(CFRunLoopGetMain(), observer, .commonModes)
            runLoopObserver = nil
        }
        keepAlive?.invalidate()
        keepAlive = nil
        wakeTimer?.invalidate()
        wakeTimer = nil
        // Cuts the open segment; it still reaches the stream (`ship`).
        if isRecording { video?.pause() }
        isRecording = false
        agreement.reset()
        videoPlanner?.reset()
    }

    /// The stream ended on its own (the store refused a chunk, or too many errors): stop looking.
    /// `isActive` is published state: it never waits for an encode on `queue`.
    private func stopIfEnded() -> Bool {
        guard !stream.isActive else { return false }
        if isRecording {
            logger.warn("replay stream ended: capture stops")
            stopCapture()
            stopped = true
            detachTouchObserver()
        }
        return true
    }

    private func fault(_ what: String, _ reason: String?) {
        faults += 1
        logger.warn("\(what) failed: \(reason ?? "unknown")")
        if faults >= Self.faultLimit, !stopped {
            logger.warn("replay disabled after \(faults) faults")
            end(.error)
        }
    }

    private func tick() {
        guard isRecording, !stopIfEnded() else { return }
        if let window = ScreenCapturer.keyWindow() { attachTouchObserverIfNeeded(window) }
        let stream = self.stream
        Self.queue.async { stream.tick(now: Clock.nowMillis()) }
    }

    private func handle(_ touch: Touch) {
        guard isRecording else { return }
        if video != nil {
            touchLock.withLock {
                pendingTouches.append(touch)
                if pendingTouches.count > 2000 { pendingTouches.removeFirst(pendingTouches.count - 2000) }
            }
            return
        }
        pacer.touched()
        let stream = self.stream
        Self.queue.async { stream.touch(touch) }
    }

    private func captureIfDue() {
        guard isRecording, !stopIfEnded(), let window = ScreenCapturer.keyWindow() else { return }
        let start = ProcessInfo.processInfo.systemUptime
        defer { scheduleWake(now: start) }
        if ReplayMaskPlanner.isTransitioning(window.rootViewController) {
            agreement.reset()
            pacer.motion(now: start)
            return
        }
        guard !captureInFlight, pacer.isDue(now: start) else { return agreement.reset() }
        if attachedWindow !== window { agreement.reset() }
        attachTouchObserverIfNeeded(window)
        let ts = Clock.nowMillis()
        let detail = ViewTreeBuilder.Detail(masks: ReplayMaskRegistry.shared.snapshot())
        var walked: ViewTreeBuilder.Walk?
        let walkFault = OuoReplayCatch { walked = ViewTreeBuilder.walk(window, detail: detail) }
        guard let walk = walked, walkFault == nil else {
            // The tree is not known, so neither is what must be masked: no frame (PRV-8).
            agreement.reset()
            pacer.spent(ProcessInfo.processInfo.systemUptime - start, now: start)
            fault("view walk", walkFault)
            return
        }
        let bounds = window.bounds
        let areas = capturer.areas(walk.tree, bounds: bounds)
        if agreement.wakeAt == nil, pacer.isStill(now: start), let areas, MaskAgreement.same(areas, lastAreas) {
            pacer.skipped(now: start)
            pacer.spent(ProcessInfo.processInfo.systemUptime - start, now: start)
            return
        }
        let answer = agreement.look(areas, now: start)
        if answer == .again {
            pacer.spent(ProcessInfo.processInfo.systemUptime - start, now: start)
            return
        }
        guard case .capture(let reason) = pacer.decide(now: start, animations: walk.animations) else {
            pacer.spent(ProcessInfo.processInfo.systemUptime - start, now: start)
            return
        }
        // Masking fails closed before the render: a screen that is not at rest drops the frame.
        guard case .mask(let rects) = answer else {
            pacer.spent(ProcessInfo.processInfo.systemUptime - start, now: start)
            pacer.dropped(reason, now: start)
            maskDrops += 1
            logger.log("look \(reason.rawValue) dropped: a masked view is moving (\(maskDrops) so far)")
            return
        }
        var snapshot: ScreenCapturer.Snapshot?
        var holds = false
        let renderFault = OuoReplayCatch {
            snapshot = self.capturer.snapshot(window: window, rects: rects)
            // Once more, now that it is drawn: something may have begun to move meanwhile, and be beside its mask.
            ReplayMaskPlanner.renewPresentation()
            holds = self.capturer.areas(ViewTreeBuilder.walk(window, detail: detail).tree, bounds: bounds).map { MaskAgreement.same($0, areas ?? []) } ?? false
        }
        if !holds, renderFault == nil {
            maskDrops += 1
            logger.log("look \(reason.rawValue) dropped: a masked view moved while it was drawn (\(maskDrops) so far)")
        }
        guard holds, let snap = snapshot, renderFault == nil else {
            pacer.spent(ProcessInfo.processInfo.systemUptime - start, now: start)
            pacer.dropped(reason, now: start)
            if renderFault != nil { fault("render", renderFault) }
            return
        }
        let look = PixelLook(image: snap.image, rects: snap.rects, width: Double(bounds.width), height: Double(bounds.height), scale: Double(snap.scale), reason: reason)
        let mainSeconds = ProcessInfo.processInfo.systemUptime - start
        pacer.spent(mainSeconds, now: start)
        OuoReplay.captureStats.record(millis: mainSeconds * 1000)
        captureInFlight = true
        lastAreas = areas ?? []
        let stream = self.stream
        let logger = self.logger
        let handedAt = ProcessInfo.processInfo.systemUptime
        Self.queue.async { [weak self] in
            let queuedAt = ProcessInfo.processInfo.systemUptime
            let changed = stream.look(look, at: ts)
            // What one look cost: on the main thread (counted against the time bank) and on the queue.
            logger.log(String(format: "look %@: main %.0f ms, waited %.0f ms, encode %.0f ms", reason.rawValue, mainSeconds * 1000, (queuedAt - handedAt) * 1000, (ProcessInfo.processInfo.systemUptime - queuedAt) * 1000))
            DispatchQueue.main.async {
                guard let self else { return }
                self.captureInFlight = false
                self.pacer.drawn(changed: changed)
                self.scheduleWake(now: ProcessInfo.processInfo.systemUptime)
            }
        }
    }

    /// The core's processing queue: one finished segment becomes one look, with the touches made
    /// during it. On to the main thread for the current stream (a rotation waits for this segment),
    /// then to the stream's queue.
    private func ship(_ segment: OuoReplaySegment) {
        let start = EpochMillis((segment.start.timeIntervalSince1970 * 1000).rounded())
        let end = EpochMillis((segment.end.timeIntervalSince1970 * 1000).rounded())
        let touches: [Touch] = touchLock.withLock {
            // [start, end) (docs/specs/mobile-replay.md): a touch before the segment is dropped.
            let taken = pendingTouches.filter { $0.ts >= start && $0.ts < end }
            pendingTouches.removeAll { $0.ts < end }
            return taken
        }
        // The core renders one pixel per point.
        let look = VideoLook(mp4: segment.mp4, start: start, end: end, width: segment.width, height: segment.height, scale: 1, frameCount: segment.frameCount, frameRate: segment.frameRate, touches: touches)
        logger.log("video segment \(segment.frameCount) frames \(segment.width)x\(segment.height) \(segment.mp4.count) bytes")
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            let stream = self.stream
            Self.queue.async { [delivery] in
                stream.look(look, at: start)
                delivery.drain {}
            }
        }
    }

    private func scheduleWake(now: TimeInterval) {
        guard isRecording, let at = agreement.wakeAt ?? pacer.wakeAt(now: now), at > now else { return }
        let fire = Date(timeIntervalSinceNow: at - now)
        if let t = wakeTimer, t.isValid, t.fireDate <= fire, t.fireDate > Date() { return }
        wakeTimer?.invalidate()
        let t = Timer(fire: fire, interval: 0, repeats: false) { _ in }
        RunLoop.main.add(t, forMode: .common)
        wakeTimer = t
    }

    private func attachTouchObserverIfNeeded(_ window: UIWindow) {
        if attachedWindow === window { return }
        detachTouchObserver()
        touchObserver.onTouch = { [weak self] touch in self?.handle(touch) }
        window.addGestureRecognizer(touchObserver)
        attachedWindow = window
    }

    private func detachTouchObserver() {
        attachedWindow?.removeGestureRecognizer(touchObserver)
        attachedWindow = nil
    }
}
#endif
