import Foundation
import OuoReplay
import OuoReplayCore

/// What `ReplayControl` drives; the live one is `OuoReplay`.
protocol ReplayDriver {
    func start(_ config: OuoReplayConfig)
    func recover(_ config: OuoReplayConfig)
    func stop(_ reason: ReplayEndReason)
    func pause()
    func resume()
    func rotate(to id: String)
    func capture(_ trigger: String)
    func setViewId(_ id: String)
    func screenDidChange()
    func frameForFeedback()
    func flush(completion: @escaping () -> Void)
    func discardPending()
    var isRecording: Bool { get }
    var diagnostics: [String: Int] { get }
}

struct LiveReplay: ReplayDriver {
    func start(_ config: OuoReplayConfig) { OuoReplay.start(config) }
    func recover(_ config: OuoReplayConfig) { OuoReplay.recover(config) }
    func stop(_ reason: ReplayEndReason) { OuoReplay.stop(reason: reason) }
    func pause() { OuoReplay.pause() }
    func resume() { OuoReplay.resume() }
    func rotate(to id: String) { OuoReplay.sessionDidRotate(newId: id) }
    func capture(_ trigger: String) { OuoReplay.capture(trigger: trigger) }
    func setViewId(_ id: String) { OuoReplay.setViewId(id) }
    func screenDidChange() { OuoReplay.screenDidChange() }
    func frameForFeedback() { OuoReplay.frameForFeedback() }
    func flush(completion: @escaping () -> Void) { OuoReplay.flush(completion: completion) }
    func discardPending() { OuoReplay.discardPending() }
    var isRecording: Bool { OuoReplay.isRecording }
    var diagnostics: [String: Int] { OuoReplay.diagnostics() }
}

/// Which sessions record and how, consent and never-record screens: a port of the React Native SDK's
/// `replay.ts`. A session records from its start (its replay sample), keeps a buffer that its first
/// unhandled error sends (the on-error sample), or does not record. Nothing records before the
/// previous run's files were read and while consent is missing.
///
/// State is on the main thread. A call from another thread is queued there, in order with the others.
final class ReplayControl: @unchecked Sendable {
    enum Plan { case session, buffer }
    /// Capture stays off this long after a hidden screen was left: the transition still shows it.
    static let showDelayMs: Double = 500

    private let settings: Settings.Replay
    private let config: OuoReplayConfig
    private let driver: ReplayDriver
    private let after: (Double, @escaping () -> Void) -> () -> Void
    private let onHidden: (String) -> Void
    private let guardian: Guard

    private let lock = NSLock()
    private var ops: [() -> Void] = []
    private var lastDrops: [String: Int] = [:]
    private var box = ""

    // Main thread.
    private var active: Plan?
    private var captured = false
    private var current: SessionRecord?
    private var pendingStart: SessionRecord?
    private var allowed = false
    private var opened = false
    private var previousExit = ReplayEndReason.backgroundKill
    private var recovered = false
    private var viewId = ""
    private var userPaused = false
    private var screenHidden = false
    private var manualHidden = false
    private var showing: (() -> Void)?
    private var ended = false

    init?(_ c: Settings, resource: Attributes, logsURL: URL, guardian: Guard, driver: ReplayDriver = LiveReplay(),
          after: @escaping (Double, @escaping () -> Void) -> () -> Void, onHidden: @escaping (String) -> Void) {
        guard let r = c.replay else { return nil }
        settings = r
        self.driver = driver
        self.after = after
        self.onHidden = onHidden
        self.guardian = guardian
        let attributes = resource.keys.sorted().map { k -> ReplayAttribute in
            switch resource[k]! {
            case .string(let v): return ReplayAttribute(k, .string(v))
            case .int(let v): return ReplayAttribute(k, .int(v))
            case .double(let v): return ReplayAttribute(k, .double(v))
            case .bool(let v): return ReplayAttribute(k, .bool(v))
            }
        }
        config = OuoReplayConfig(
            projectId: c.projectId, projectToken: c.projectToken, sessionId: { "" },
            otlp: ReplayOTLPOptions(
                logsUrl: logsURL,
                scope: ReplayScope(resource: attributes, scopeVersion: Ouo.sdkVersion, schemaUrl: "https://opentelemetry.io/schemas/client-side-dev/0.1.0-dev"),
                recorder: r.mode, cadence: r.cadence
            ),
            frameInterval: r.frameInterval, maskText: r.maskText, maskInputs: r.maskInputs, maskImages: r.maskImages, maskWebViews: r.maskWebViews, debug: c.debug
        )
    }

    /// Runs `op` on the main thread after every one given before it.
    private func onMain(_ op: @escaping () -> Void) {
        lock.withLock { ops.append(op) }
        if Thread.isMainThread { drain() } else { DispatchQueue.main.async { self.drain() } }
    }

    private func drain() {
        while let op = lock.withLock({ ops.isEmpty ? nil : ops.removeFirst() }) {
            guardian.run("replay", op)
        }
    }

    // MARK: - what the SDK tells it

    func sessionChanged(_ rec: SessionRecord) { onMain { self.rotated(rec) } }

    /// The previous run's files were read. `crashed`: it ended with a crash.
    func open(crashed: Bool) {
        onMain {
            self.previousExit = crashed ? .crash : .backgroundKill
            self.opened = true
            self.ready()
        }
    }

    /// Nil: not asked yet, so what the previous run left waits. False also when it was never true:
    /// that run's replay is deleted.
    func setAllowed(_ next: Bool?) {
        onMain {
            let was = self.allowed
            self.allowed = next == true
            guard !self.allowed else { return self.ready() }
            guard was || next == false else { return }
            // Deleted, without an end record: nothing more may be sent (PRV-4).
            if self.active != nil { self.pendingStart = self.current }
            self.active = nil
            self.driver.discardPending()
        }
    }

    func screenChanged(path: String, viewId: String) {
        onMain {
            self.setHidden(screen: Self.excluded(self.settings.excludeScreens, path), manual: self.manualHidden, "screen")
            self.viewId = viewId
            guard self.active != nil else { return }
            self.driver.setViewId(viewId)
            if !self.hidden { self.driver.screenDidChange() }
        }
    }

    func capture(_ trigger: String) {
        onMain {
            guard self.active == .buffer, !self.captured else { return }
            self.captured = true
            self.driver.capture(trigger)
        }
    }

    func frameForFeedback() { onMain { self.driver.frameForFeedback() } }
    func hideScreen() { onMain { self.setHidden(screen: self.screenHidden, manual: true, "manual") } }
    func showScreen() { onMain { self.setHidden(screen: self.screenHidden, manual: false, "manual") } }

    func pause() {
        onMain {
            self.userPaused = true
            if self.active != nil, !self.hidden { self.driver.pause() }
        }
    }

    func resume() {
        onMain {
            self.userPaused = false
            if self.active != nil, !self.hidden { self.driver.resume() }
        }
    }

    var isRecording: Bool { driver.isRecording }

    func flush(completion: @escaping () -> Void) {
        // `completion` is the app's: it runs once, also when the SDK is off or the recorder raised.
        let once = OnceFlag()
        let end = { once.once(completion) }
        DispatchQueue.main.async { [self] in
            let ok = guardian.run("replay") { active == nil ? end() : driver.flush(completion: end) }
            if !ok { end() }
        }
    }

    /// The SDK stops: the stream ends with its session.
    func end() {
        onMain {
            self.ended = true
            self.showing?()
            self.showing = nil
            self.pendingStart = nil
            self.stop()
        }
    }

    /// What replay dropped since the last call. A counter that went down started over.
    func takeDrops() -> [(reason: String, count: Int)] {
        let now = driver.diagnostics
        return lock.withLock {
            DropReason.replay.compactMap { counter, reason in
                guard let v = now[counter] else { return nil }
                let before = lastDrops[counter] ?? 0
                lastDrops[counter] = v
                let n = v >= before ? v - before : v
                return n > 0 ? (reason, n) : nil
            }
        }
    }

    /// `excludeScreens`: the path or its last component, exactly or as a prefix with a trailing `*`.
    static func excluded(_ patterns: [String], _ path: String) -> Bool {
        let name = path.split(separator: "/").last.map(String.init) ?? path
        return patterns.contains { p in
            [path, name].contains { p.hasSuffix("*") ? $0.hasPrefix(p.dropLast()) : $0 == p }
        }
    }

    // MARK: - main thread

    private var hidden: Bool { screenHidden || manualHidden || showing != nil }

    private func plan(_ s: SessionRecord) -> Plan? {
        guard s.sampled ?? false else { return nil }
        if Sampling.sampled(s.id, rate: settings.sampleRate, salt: Sampling.replay) { return .session }
        return Sampling.sampled(s.id, rate: settings.onErrorSampleRate, salt: Sampling.replayOnError) ? .buffer : nil
    }

    /// What the previous run left goes out also when no session of this one records.
    private func ready() {
        if allowed, opened, !recovered {
            recovered = true
            var c = config
            c.otlp.previousExit = previousExit
            driver.recover(c)
        }
        startPending()
    }

    private func startPending() {
        if active == nil, let s = pendingStart ?? current { start(s) }
    }

    private func start(_ s: SessionRecord) {
        guard active == nil, !ended, let plan = plan(s) else { return }
        guard allowed, opened else {
            pendingStart = s
            return
        }
        // The start takes a frame at once: on a hidden screen it waits until that is left.
        if hidden {
            if pendingStart?.id != s.id, !userPaused { onHidden(screenHidden ? "screen" : "manual") }
            pendingStart = s
            return
        }
        pendingStart = nil
        var c = config
        c.sessionId = { s.id }
        c.otlp.previousExit = previousExit
        if plan == .buffer { c.otlp.bufferSeconds = settings.bufferSeconds }
        driver.start(c)
        active = plan
        captured = false
        if !viewId.isEmpty { driver.setViewId(viewId) }
        if userPaused { driver.pause() }
    }

    private func stop() {
        guard active != nil else { return }
        active = nil
        driver.stop(.sessionEnd)
    }

    private func rotated(_ s: SessionRecord) {
        guard s.id != current?.id else { return }
        current = s
        guard let active else {
            pendingStart = nil
            return start(s)
        }
        if active == .session, plan(s) == .session {
            driver.rotate(to: s.id)
            if !viewId.isEmpty { driver.setViewId(viewId) }
            if hidden, !userPaused { onHidden(screenHidden ? "screen" : "manual") }
            return
        }
        // Recorded differently, or a buffer (one per session): end this one, start as planned.
        stop()
        start(s)
    }

    /// One stretch of hidden screens, the delay after it included, is one `ouo.replay.hidden`.
    private func setHidden(screen: Bool, manual: Bool, _ reason: String) {
        let was = screenHidden || manualHidden
        screenHidden = screen
        manualHidden = manual
        guard was != (screen || manual) else { return }
        guard screen || manual else {
            var cancelled = false
            let cancel = after(Self.showDelayMs) { [weak self] in
                self?.onMain {
                    guard let self, !cancelled else { return }
                    self.showing = nil
                    self.show()
                }
            }
            showing = {
                cancelled = true
                cancel()
            }
            return
        }
        if let showing {
            showing()
            self.showing = nil
            return
        }
        guard active != nil, !userPaused else { return }
        driver.pause()
        onHidden(reason)
    }

    private func show() {
        guard !hidden else { return }
        guard active != nil else { return startPending() }
        if !userPaused { driver.resume() }
    }
}
