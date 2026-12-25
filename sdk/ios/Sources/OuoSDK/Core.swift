import Foundation
import OuoReplayCore
import OuoReplayObjC
import OuoVitals

/// The SDK for one process: the session, the records and where they go (ADR-0034). Every entry point is
/// safe from any thread.
///
/// State lives under one lock. A record is stamped with its session there and handled after the lock is
/// released, on the thread that made it (`deliver`): URLs, `beforeSend`, sizes, last events, sampling,
/// batch. So app code never runs under the lock, and the crash context holds a step before the call
/// that recorded it returns. Files are read and written on `io` only.
///
/// The gate: records wait in memory (`waiting`) until telemetry is allowed and the previous run's files
/// were read, then flow (`open`). `denied` and `closed` record nothing.
///
/// The platform (UIKit, OuoCrash, OuoVitals, OuoReplay, the URLSession hook) is wired by `Runtime`
/// through `Hooks`, so this class runs in tests on macOS.
final class Core: @unchecked Sendable {
    struct Hooks {
        var now: () -> Double = SteadyClock.nowMs
        /// Made at the first send: the first `URLSession` of a process costs about 8 ms.
        var transport: ChunkTransport = LazyTransport()
        /// Display link counters, the next frame and timers for the vitals.
        var frameStats: () -> FrameStats? = { nil }
        var nextFrame: (@escaping (Double) -> Void) -> Void = { _ in }
        var after: (Double, @escaping () -> Void) -> () -> Void = { ms, block in
            let item = DispatchWorkItem(block: block)
            DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + ms / 1000, execute: item)
            return { item.cancel() }
        }
        /// Memory and network type now, for an exception's context.
        var deviceContext: () -> Attributes = { [:] }
        /// A new session is current. Called without the lock, in order: a change older than one already
        /// reported is skipped.
        var sessionChanged: (SessionRecord) -> Void = { _ in }
        /// Writes the screen context; injectable so tests can hold the write.
        var saveContext: ((ScreenContext, URL) -> Void)?
        /// The same context, encoded, for the crash handler. Called on the thread that changed it.
        var crashContext: (Data) -> Void = { _ in }
        /// The previous run's files were read; whether it crashed.
        var opened: (Bool) -> Void = { _ in }
        /// A screen is showing: its path and `ouo.view.id`.
        var screenChanged: (String, String) -> Void = { _, _ in }
        /// An error of the bypass set happened (`error`, `crash`, `hang`): a buffered replay is sent.
        var unhandled: (String) -> Void = { _ in }
        /// What replay dropped since the last call, by reason.
        var replayDrops: () -> [(reason: String, count: Int)] = { [] }
        /// Consent as it now is: telemetry, replay (nil: not asked yet).
        var consentChanged: (Bool, Bool?) -> Void = { _, _ in }
        /// The SDK turned itself off: remove every hook.
        var disabled: () -> Void = {}
    }

    /// Left when the SDK that ran before in this process sent its last: two on one folder would adopt
    /// a session that is still ending and send the same files.
    private let before: DispatchGroup

    private enum Gate { case waiting, open, denied, closed }

    /// A stamped record on its way through `deliver`.
    fileprivate struct Staged {
        enum Body { case log(LogRecord), span(SpanRecord) }
        var body: Body
        var sampled: Bool
        /// Made before the stored user was known.
        var wantsUser: Bool
        /// `withdrawals` when it was made.
        var era = 0
    }

    static let platform = "mobile"
    /// Longest `message` attribute of a log line (the Sentry bridge's cut).
    static let maxLogMessage = 1024
    static let maxHeld = 1000
    static let bypassCap = 10
    static let dropReportDelayMs: Double = 1000

    /// Every file of every `Core` of the process, in order: what a closing one writes is there before
    /// the next one reads.
    static let io = DispatchQueue(label: "dev.ouo.io", qos: .utility, autoreleaseFrequency: .workItem)

    let settings: Settings
    let log: Log
    let guardian: Guard
    let drops = Drops()
    let exporter: Exporter
    let resource: Attributes
    /// The SDK's own requests, never recorded.
    let ingestPrefixes: [String]
    private var hooks: Hooks
    private let sessionURL: URL
    private let contextURL: URL
    private let locale: String?
    private let lock = NSLock()

    // Under `lock`.
    private var gate = Gate.waiting
    private var telemetry: Bool?
    private var replayConsent: Bool?
    /// Counts consent changes: a read that started before one is thrown away.
    private var epoch = 0
    /// Counts consent withdrawn: a record made before one is never sent.
    private var withdrawals = 0
    private var reading = false
    /// The gate is open and what waited is being delivered, on `io`: what is recorded meanwhile lines up behind it.
    private var catchingUp = false
    private var readReport: () -> NativeReport? = { nil }
    private var held: [Staged] = []
    private var staged: [Staged] = []
    private var started = false
    /// Made at its first use, under the lock: a call from another thread can come before `start`.
    private lazy var session = SessionManager(
        now: hooks.now, timeouts: settings.timeouts, serviceVersion: settings.serviceVersion, sampleRate: settings.sampleRate,
        emit: { [unowned self] name, attrs, at, earlier in self.emitLocked(name, attrs, at: at, earlierRun: earlier) },
        onRotate: { [unowned self] rec in
            self.generation += 1
            self.pendingRotation = (self.generation, rec)
        },
        save: { [unowned self] state in self.save(state) }
    )
    private var vitals: Vitals?
    private var recent = RecentEvents()
    private var frustration = Frustration()
    private var limiter = RateLimiter()
    private var bypassed: (session: String, count: Int) = ("", 0)
    private var globals: Attributes = [:]
    private var appAttributes: Attributes = [:]
    private var screen = ""
    private var path: String?
    private var viewId: String?
    private var lifecycle: String?
    private var inBackground = false
    private var savedContext: ScreenContext?
    private var contextTimer = false
    private var wakeAt: Double?
    private var cancelWake: (() -> Void)?
    /// Effects of a locked section that run after the lock is released.
    private var generation = 0
    private var pendingRotation: (Int, SessionRecord)?
    private var contextSeq = 0
    private var pendingContext: (Int, ScreenContext)?

    private var writtenSeq = 0 // `io` only
    private let rotations = InOrder<SessionRecord>()
    private let crashOrder = InOrder<Data>()
    private let dropLock = NSLock()
    private var dropArmed = false

    init(settings: Settings, directory: URL, hooks: Hooks = Hooks(), after before: DispatchGroup = DispatchGroup()) {
        self.settings = settings
        self.before = before
        self.hooks = hooks
        self.sessionURL = directory.appendingPathComponent("session.json")
        self.contextURL = directory.appendingPathComponent("context.json")
        self.log = Log(enabled: settings.debug)
        self.guardian = Guard(threshold: settings.selfDisableThreshold, log: log)
        self.locale = Core.deviceLocale()
        self.resource = Core.resource(settings)
        self.exporter = Exporter(
            endpoint: settings.endpoint,
            authorization: ReplayDelivery.basicAuthorization(projectId: settings.projectId, projectToken: settings.projectToken),
            directory: directory.appendingPathComponent("otlp", isDirectory: true),
            resource: resource, transport: hooks.transport, log: log, drops: drops,
            maxRequestBytes: settings.maxRequestBytes, config: Exporter.outbox(maxBytes: settings.offlineMaxBytes)
        )
        self.ingestPrefixes = [exporter.logsURL.absoluteString, exporter.tracesURL.absoluteString]
        if !settings.consentRequired { (telemetry, replayConsent) = (true, true) }
        guardian.onDisable { [weak self] in self?.disable() }
        drops.onCount { [weak self] in self?.armDropReport() }
    }

    /// Sets the hooks that need this `Core`. Before `start`.
    func connect(_ set: (inout Hooks) -> Void) { set(&hooks) }

    // MARK: - start

    /// The launch. A session exists when this returns (unless it is one in the background); the
    /// previous run's files are read on `io`, then its session ends, with its crash or termination
    /// when `report` finds one, sent as the fatal `exception` of the crashed session.
    func start(background: Bool, appStart: AppStartInfo? = nil, report: @escaping () -> NativeReport? = { nil }) {
        locked {
            inBackground = background
            // The launch's own state is no change: the first `app.lifecycle` is the first change.
            lifecycle = background ? "background" : "foreground"
            readReport = report
            started = true
            if let user = settings.userId, !user.isEmpty, !session.userDecided { session.setUser(user, attributes: nil) }
            if settings.vitals { vitals = Vitals(deps: vitalsDeps(), appStart: appStart, launchedInForeground: !background) }
            session.begin(background: background)
            vitals?.sessionReady()
        }
        openWhenAllowed()
    }

    /// Reads the previous run's files once telemetry is allowed, then lets the waiting records go.
    /// `force`: the app is on screen, so the device is unlocked; a file that still cannot be read is broken.
    private func openWhenAllowed(force: Bool = false) {
        let epoch: Int? = locked(nil) {
            guard gate == .waiting, telemetry == true, !reading, started else { return nil }
            reading = true
            return self.epoch
        }
        guard let epoch else { return }
        before.notify(qos: .userInitiated, flags: .enforceQoS, queue: Self.io) { [self] in
            // Failed or off: the next foreground may try again.
            if !guardian.run("open", { self.open(epoch, force: force) }) { lock.withLock { (catchingUp, reading) = (false, false) } }
        }
    }

    /// On `io`.
    private func open(_ epoch: Int, force: Bool) {
        var state: PersistedSession?
        switch StoredSession.load(sessionURL) {
        case .state(let s): state = s
        case .missing: break
        case .unreadable where force:
            log.warn("the session file cannot be read, starting over")
            try? FileManager.default.removeItem(at: sessionURL)
        case .unreadable:
            // Before the first unlock after a reboot: `protectedDataAvailable` or the next foreground
            // tries again. Until then nothing is written over the file.
            locked { reading = false }
            return
        }
        let read = locked({ nil }) { readReport }
        let report = read()
        // The context the crash handler wrote wins; a termination (no handler ran) has the file.
        let context = report.flatMap { $0.screenContext ?? ScreenContext.load(contextURL) }
        let stale: Bool = locked(false) {
            guard gate == .waiting, self.epoch == epoch else {
                reading = false
                return true
            }
            gate = .open
            catchingUp = true
            let waiting = held
            held = []
            let first = session.lastEnded == nil ? session.current?.id : nil
            let previous = session.adopt(state, crash: report?.crashMarker)
            if let report { emitPreviousReportLocked(report, context) }
            let user = userAttributes(state?.user)
            staged += waiting.map { s in
                var s = s
                let wantsUser = s.wantsUser
                s.edit { a in
                    if let previous, let first, a["session.id"] == .string(first), a["session.previous_id"] == nil { a["session.previous_id"] = .string(previous) }
                    if wantsUser { a.merge(user) { own, _ in own } }
                }
                return s
            }
            persistContextLocked()
            return false
        }
        if stale { return openWhenAllowed() }
        // An error made now must not overtake the steps before it: it reads its last events when delivered.
        while locked(false, {
            guard !held.isEmpty else {
                (catchingUp, reading) = (false, false)
                return false
            }
            (staged, held) = (held, [])
            return true
        }) {}
        lock.withLock { (catchingUp, reading) = (false, false) }
        hooks.opened(report.map { $0.mechanism != "termination" } ?? false)
        // A crash on every launch must still report itself: not after a batch's second.
        if report != nil { exporter.flush() }
        exporter.drain()
        log.log("session \(sessionId ?? "none yet")")
    }

    private func emitPreviousReportLocked(_ r: NativeReport, _ ctx: ScreenContext?) {
        var a = r.attributes
        let crashed = r.session_id ?? ""
        if let ctx, crashed.isEmpty || ctx.sessionId == crashed { a.merge(ctx.attributes) { own, _ in own } }
        if let locale { a["ouo.device.locale"] = .string(locale) }
        if crashed.isEmpty, let ended = session.lastEnded { a["session.id"] = .string(ended.id) }
        if let ended = session.lastEnded, a["session.id"] == .string(ended.id) {
            if let v = ended.serviceVersion { a["service.version"] = .string(v) }
            if let u = ended.userId, !u.isEmpty { a["user.id"] = .string(u) }
        }
        emitLocked("exception", a, severity: .error, at: r.timestamp_ms, earlierRun: true)
        log.warn("native \(r.mechanism) of the previous run reported: \(a["exception.message"]?.text ?? "")")
    }

    // MARK: - consent (PRV-1 to PRV-4)

    /// Nil leaves one as it is. Telemetry denied: recording stops at once, and what was not sent, the
    /// session and the user are deleted. Granted: what waited is sent, or a new session starts.
    func setConsent(telemetry t: Bool?, replay r: Bool?) {
        let changed: (telemetry: Bool, replay: Bool?, withdrawn: Bool, again: Bool)? = locked(nil) {
            guard gate != .closed else { return nil }
            let before = telemetry
            if let r { replayConsent = r }
            if let t, t != before {
                telemetry = t
                epoch += 1
                if !t {
                    gate = .denied
                    withdrawals += 1
                    (held, staged) = ([], [])
                    session.forget()
                    recent = RecentEvents()
                    frustration = Frustration()
                    (appAttributes, savedContext, pendingContext, pendingRotation) = ([:], nil, nil, nil)
                    _ = drops.take()
                } else if gate == .denied {
                    gate = .waiting
                    session.resume()
                    if !inBackground { session.touch() }
                }
            }
            return (telemetry == true, replayAllowedLocked, t == false && before != false, t == true && before == false)
        }
        guard let changed else { return }
        if changed.withdrawn {
            exporter.pause()
            before.notify(queue: Self.io) { [self] in
                exporter.discard()
                for url in [sessionURL, contextURL] { try? FileManager.default.removeItem(at: url) }
            }
        } else if changed.again {
            exporter.resume()
        }
        hooks.consentChanged(changed.telemetry, changed.replay)
        openWhenAllowed()
    }

    var consentDenied: Bool { locked(false) { gate == .denied } }
    /// Nil: not asked yet.
    var replayAllowed: Bool? { locked(nil) { replayAllowedLocked } }
    var allowsReplay: Bool { replayAllowed == true }
    private var replayAllowedLocked: Bool? {
        if telemetry == false || replayConsent == false { return false }
        return telemetry == true && replayConsent == true ? true : nil
    }

    // MARK: - records

    /// An event of the SDK (`event.name`) on the current session.
    func event(_ name: String, _ attrs: Attributes, severity: OuoLogLevel = .info, at: Double? = nil, body: String? = nil, trace: Trace? = nil) {
        locked { emitLocked(name, attrs, severity: severity, at: at ?? hooks.now(), body: body, trace: trace) }
    }

    /// `recordEvent`: a name of the app, never one of the SDK's namespaces.
    func customEvent(_ name: String, _ attrs: [String: Any]?, body: String?) {
        let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty else { return drops.count("log", DropReason.invalid) }
        guard !AppAttributes.reserved(name) else {
            log.warn("recordEvent: the name \(name) is reserved, nothing sent")
            return drops.count("log", DropReason.reservedName)
        }
        var a = accept(attrs)
        a["ouo.event.custom"] = true
        event(name, a, body: body, trace: OuoSpan.active?.trace)
    }

    /// The app's attributes, checked: a reserved name or a value that is no scalar is dropped and counted.
    func accept(_ raw: [String: Any]?, also allowed: Set<String> = []) -> Attributes {
        AppAttributes.accept(raw, also: allowed) { drops.count("attribute", $0) }
    }

    /// `log`: the message as body and `message`, the active span's trace.
    func logLine(_ severity: OuoLogLevel, _ message: String, _ attrs: Attributes) {
        var a = attrs
        a["message"] = .string(String(message.prefix(Self.maxLogMessage)))
        event("log", a, severity: severity, body: message, trace: OuoSpan.active?.trace)
    }

    /// An `exception` with its context: the screen and last events before it, the locale, the memory
    /// and network now; `own` wins.
    func exception(_ own: Attributes, at: Double? = nil, trace: Trace? = nil) {
        let device = hooks.deviceContext()
        let unhandled = own["ouo.exception.handled"] == false
        // Before the record, as the React Native SDK does: the ring then ends at the error.
        if unhandled { hooks.unhandled(own["ouo.exception.kind"] == "hang" ? "hang" : own["ouo.exception.fatal"] == true ? "crash" : "error") }
        locked {
            var a: Attributes = screen.isEmpty ? [:] : ["app.screen.name": .string(screen)]
            if let locale { a["ouo.device.locale"] = .string(locale) }
            a.merge(device) { _, d in d }
            a.merge(own) { _, o in o }
            emitLocked("exception", a, severity: .error, at: at ?? hooks.now(), trace: trace)
            if unhandled, let f = frustration.errored(at: hooks.now()) { emitLocked(Frustration.name, f.attributes, at: f.at) }
        }
    }

    /// An error the app reports, with the stack of the call.
    func recordException(type: String, message: String, attrs: [String: Any]?, stack: (frames: [NativeReport.Frame], images: [NativeReport.Image])) {
        var a: Attributes = [
            "exception.type": .string(type),
            "exception.message": .string(message),
            "exception.stacktrace": .string(Stack.format(type: type, message: message, frames: stack.frames, images: stack.images, arch: Core.arch, threadMain: Thread.isMainThread, verb: "captured")),
            "ouo.exception.fatal": false,
            "ouo.exception.handled": true,
            "ouo.exception.kind": "captured",
            "ouo.exception.source": "manual",
            "ouo.crash.arch": .string(Core.arch),
        ]
        a.merge(Stack.symbolication(frames: stack.frames, images: stack.images)) { _, b in b }
        a.merge(accept(attrs, also: ["ouo.exception.handled"])) { _, app in app }
        exception(a, trace: OuoSpan.active?.trace)
    }

    /// A main-thread hang is over: a non-fatal `hang` exception of the current session.
    func hang(_ report: String) {
        guard let r = NativeReport.parse(report), r.mechanism == "hang" else { return log.warn("unreadable hang report dropped") }
        exception(r.attributes, at: r.timestamp_ms)
    }

    /// A screen is showing: one `navigation` per change. `startedAt`: when it started to appear
    /// (UIKit's `viewWillAppear`), the start of its TTID; default now.
    func trackScreen(_ name: String, attributes: Attributes = [:], startedAt: Double? = nil) {
        let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty else { return }
        // A deep link's path can carry a query.
        let p = clean(url: name.hasPrefix("/") ? name : "/" + name)
        let shown: String? = locked(nil) {
            guard p != path else { return nil }
            var a = attributes
            a["url.path"] = .string(p)
            a["ouo.navigation.kind"] = "screen"
            a["ouo.navigation.from"] = .string(path ?? "")
            path = p
            screen = String(p[(p.lastIndex(of: "/").map(p.index(after:)) ?? p.startIndex)...])
            let id = newId()
            viewId = id
            session.touch()
            emitLocked("navigation", a, at: hooks.now(), body: p)
            vitals?.navigated(screen, at: startedAt)
            return id
        }
        if let shown { hooks.screenChanged(p, shown) }
    }

    /// The current screen's name ("" before the first): a tap records the screen it started on.
    var screenName: String { locked("") { screen } }

    /// `ui.tap`, stamped at the touch start, on the screen it started on. A tap is activity.
    func tap(target: String, path: String?, viewType: String?, gesture: String, at: Double, screen: String) {
        guard !target.isEmpty else { return }
        var a: Attributes = ["ouo.ui.target": .string(target), "ouo.ui.gesture": .string(gesture)]
        if let path, path != target { a["ouo.ui.path"] = .string(path) }
        if let viewType { a["ouo.ui.view_type"] = .string(viewType) }
        if !screen.isEmpty { a["app.screen.name"] = .string(screen) }
        let body = TapRules.step(gesture: gesture, target: target, viewType: viewType, screen: screen)
        locked {
            session.touch()
            emitLocked("ui.tap", a, at: at, body: body)
            guard gesture == "tap" else { return }
            let (ended, burst) = frustration.tapped("\(path ?? target)|\(screen)", a, at: at)
            if let ended { emitLocked(Frustration.name, ended.attributes, at: ended.at) }
            guard let burst else { return }
            _ = hooks.after(Frustration.burstMs + 50) { [weak self] in
                self?.locked { if let r = self?.frustration.burstOver(burst) { self?.emitLocked(Frustration.name, r.attributes, at: r.at) } }
            }
        }
    }

    /// `feedback`: returns its id, nil for an empty message. The record carries the session's last events.
    func feedback(message: String, contact: String?, screenshot: Bool) -> String? {
        let id = UUID().uuidString.lowercased()
        guard var a = Feedback.attributes(message: message, contact: contact, id: id) else {
            log.warn("feedback: empty message, nothing sent")
            return nil
        }
        if screenshot { a["ouo.feedback.screenshot"] = true }
        locked {
            // After an idle timeout this rotates, so the record lands on the session it is about.
            session.touch()
            emitLocked("feedback", a, at: hooks.now(), body: a["ouo.feedback.message"]?.text)
        }
        return id
    }

    /// `ouo.replay.hidden`: a stretch of the session is not in the replay.
    func replayHidden(_ reason: String) { event("ouo.replay.hidden", ["ouo.replay.hidden_reason": .string(reason)]) }

    func now() -> Double { hooks.now() }
    func reportFullyDisplayed() { locked { vitals?.fullyDisplayed() } }
    /// Activity: a touch, a scroll; not a request.
    func activity() { locked { session.touch() } }
    /// The first frame after launch (app start).
    func firstFrame(_ at: Double) { locked { vitals?.firstFrame(at) } }

    // MARK: - lifecycle

    func willResignActive() { locked { lifecycleLocked("inactive") } }

    /// The event first, then one flush that writes everything to disk and tries to send it;
    /// `completion` once the outbox is empty or the collector could not be reached (the host ends its
    /// background task there).
    func didEnterBackground(completion: @escaping () -> Void = {}) {
        locked {
            lifecycleLocked("background")
            inBackground = true
            vitals?.background()
            session.background()
        }
        flush(completion: completion)
    }

    /// The device was unlocked for the first time after a reboot.
    func protectedDataAvailable() { openWhenAllowed() }

    /// Back from the background the session may rotate first, so the event lands in the new one.
    func didBecomeActive() {
        let wasBackground: Bool = locked(false) {
            let was = inBackground
            if was {
                inBackground = false
                session.foreground()
                vitals?.foreground()
            }
            lifecycleLocked("foreground")
            return was
        }
        openWhenAllowed(force: true)
        // The network may be back too.
        if wasBackground { exporter.drain() }
    }

    private func lifecycleLocked(_ state: String) {
        guard state != lifecycle else { return }
        lifecycle = state
        guard settings.lifecycleEvents else { return }
        emitLocked("app.lifecycle", ["ouo.app.state": .string(state)], at: hooks.now(), body: "app \(state)")
    }

    // MARK: - session and user

    /// The valid session's id; nil when none is (a background launch, consent denied, ended and idle).
    var sessionId: String? { locked(nil) { session.active()?.id } }
    var userId: String? { locked(nil) { session.user?.id } }

    func setUser(_ id: String, attributes: [String: Any]?) {
        let id = id.trimmingCharacters(in: .whitespacesAndNewlines)
        locked {
            guard gate != .denied, gate != .closed else { return }
            guard !id.isEmpty else { return session.clearUser() }
            var a: Attributes?
            if let attributes {
                var set: Attributes = [:]
                AppAttributes.merge(attributes, into: &set, other: appAttributes) { drops.count("attribute", $0) }
                a = set
            } else if session.user?.id == id {
                a = session.user?.attributes
            }
            session.setUser(String(id.prefix(256)), attributes: a)
        }
    }

    func clearUser() { locked { session.clearUser() } }
    func restartSession() { locked { session.restart() } }
    func setGlobalAttributes(_ raw: [String: Any]) {
        let a = accept(raw)
        locked { globals = a }
    }

    /// `ouo.attr.<key>` on everything recorded from now on, in this run.
    func setAttributes(_ raw: [String: Any]) {
        locked {
            guard gate != .denied else { return }
            AppAttributes.merge(raw, into: &appAttributes, other: session.user?.attributes ?? [:]) { drops.count("attribute", $0) }
        }
    }

    func removeAttribute(_ key: String) { locked { appAttributes[key] = nil } }

    // MARK: - spans

    /// What a span carries from its start, and whether its session is in the sample. Without a session
    /// the span is not sent (SES-10).
    func spanStart() -> (attributes: Attributes, sampled: Bool) {
        locked(([:], false)) {
            var a: Attributes = [:]
            guard gate == .open || gate == .waiting, let sampled = stampLocked(&a, bypass: false, earlierRun: false) else { return ([:], false) }
            return (a, sampled)
        }
    }

    func export(_ span: SpanRecord, sampled: Bool) {
        locked {
            guard gate == .open || gate == .waiting else { return }
            guard span.attributes["session.id"] != nil else { return drops.count("span", DropReason.noSession) }
            stageLocked(Staged(body: .span(span), sampled: sampled, wantsUser: !session.userDecided && span.attributes["user.id"] == nil))
        }
    }

    // MARK: - delivery

    /// Writes the session, the context and every pending record to disk, then tries to send them;
    /// `completion` once the outbox is empty or its oldest request failed again.
    func flush(completion: @escaping () -> Void) {
        reportDrops()
        locked {
            session.persistNow()
            persistContextLocked()
        }
        // On `io`: after the writes queued above, and after the previous run's report.
        before.notify(queue: Self.io) { [self] in
            // Consent pending: nothing is written or sent.
            guard locked(false, { gate == .open || gate == .closed }) else { return completion() }
            exporter.flush()
            // After the files the launch read or the records just sent asked for.
            exporter.drain { Self.io.async(execute: completion) }
        }
    }

    /// Ends the session (`shutdown`), sends what it can and stops. `completion` when no more is sent.
    func shutdown(completion: @escaping () -> Void = {}) {
        guard !guardian.disabled else { return completion() }
        // The previous run is being read: behind that, so what waits for it is sent.
        if locked(false, { reading }) { return before.notify(queue: Self.io) { self.shutdown(completion: completion) } }
        reportDrops()
        let wasOpen: Bool = locked(false) {
            let open = gate == .open
            vitals?.background()
            session.shutdown()
            persistContextLocked()
            gate = .closed
            held = []
            cancelWake?()
            return open
        }
        close(send: wasOpen, completion: completion)
    }

    /// After too many internal errors: one `ouo.sdk.disabled` record, what was recorded before it, and
    /// nothing more in this process.
    private func disable() {
        let last: LogRecord? = locked(nil) {
            defer {
                gate = .closed
                (held, staged) = ([], [])
                cancelWake?()
            }
            guard gate == .open, let s = session.current ?? session.lastEnded, session.sampled(s.id) else { return nil }
            return LogRecord(timeMs: hooks.now(), severity: .warn, body: "ouo.sdk.disabled", attributes: [
                "event.name": "ouo.sdk.disabled", "session.id": .string(s.id), "ouo.platform": .string(Self.platform),
                "service.version": .string(settings.serviceVersion), "ouo.sdk.error_count": .int(Int64(guardian.errorCount)),
            ])
        }
        hooks.disabled()
        if let last { exporter.add(last) }
        close(send: last != nil) {}
    }

    private func close(send: Bool, completion: @escaping () -> Void) {
        // On `io`, so after every file write already asked for.
        Self.io.async { [self] in
            guard send else {
                exporter.queue.close()
                return completion()
            }
            exporter.close(deadline: settings.shutdownDeadline, completion: completion)
        }
    }

    /// One report a second at most, however many drops.
    private func armDropReport() {
        let arm = dropLock.withLock { () -> Bool in
            defer { dropArmed = true }
            return !dropArmed
        }
        guard arm else { return }
        _ = hooks.after(Self.dropReportDelayMs) { [weak self] in
            guard let self else { return }
            self.dropLock.withLock { self.dropArmed = false }
            self.guardian.run("drops") { self.reportDrops() }
        }
    }

    /// `ouo.sdk.dropped`, one per signal and reason; kept while there is no session to report them on.
    private func reportDrops() {
        for d in hooks.replayDrops() { drops.count("replay", d.reason, d.count) }
        locked {
            guard gate == .open, session.active() != nil else { return }
            for d in drops.take() {
                emitLocked("ouo.sdk.dropped", ["ouo.sdk.drop.reason": .string(d.key.reason), "ouo.sdk.drop.signal": .string(d.key.signal), "ouo.sdk.drop.count": .int(Int64(d.count))], at: hooks.now())
            }
        }
    }

    // MARK: - the pipeline

    /// Under the lock: stamps the record and stages it for `deliver`.
    private func emitLocked(_ name: String, _ attrs: Attributes, severity: OuoLogLevel = .info, at: Double, body: String? = nil, trace: Trace? = nil, earlierRun: Bool = false) {
        guard gate == .open || gate == .waiting else { return }
        guard earlierRun || limiter.allows(name, now: hooks.now()) else { return drops.count("log", DropReason.rateLimited) }
        var a = attrs
        a["event.name"] = .string(name)
        var r = LogRecord(timeMs: at, severity: severity, body: body ?? name, attributes: a, traceId: trace?.traceId, spanId: trace?.spanId)
        guard let sampled = stampLocked(&r.attributes, bypass: r.bypass, earlierRun: earlierRun) else {
            if !name.hasPrefix("ouo.sdk.") { drops.count("log", DropReason.noSession) }
            return
        }
        stageLocked(Staged(body: .log(r), sampled: sampled, wantsUser: !earlierRun && !session.userDecided && r.attributes["user.id"] == nil))
    }

    private func stageLocked(_ s: Staged) {
        var s = s
        s.era = withdrawals
        // What `beforeSend` itself records goes straight on, to be dropped in `clean`: it would never end.
        let waits = gate == .waiting || (catchingUp && Thread.current.threadDictionary[Self.inHook] == nil)
        guard waits else { return staged.append(s) }
        if held.count >= Self.maxHeld {
            // Not a session's start or end: the readers need them.
            let i = held.firstIndex { !$0.isSessionRecord } ?? 0
            drops.count(held.remove(at: i).signal, DropReason.queueFull)
        }
        held.append(s)
    }

    /// The session's attributes on every record and span. A record that names its session
    /// (`session.start`, `session.end`, a previous run's crash) keeps it. Returns whether the session is
    /// in the sample; nil without one, but for an error, which goes on the last (SES-10).
    private func stampLocked(_ a: inout Attributes, bypass: Bool, earlierRun: Bool) -> Bool? {
        func set(_ k: String, _ v: AttributeValue) { if a[k] == nil { a[k] = v } }
        let id: String
        if case .string(let named)? = a["session.id"] {
            id = named
            if let c = session.current, c.id == named, let p = c.previousId { set("session.previous_id", .string(p)) }
        } else if let s = session.active() {
            id = s.id
            if let p = s.previousId { set("session.previous_id", .string(p)) }
        } else if bypass {
            id = session.lastId()
            set("ouo.session.expired", true)
        } else {
            return nil
        }
        a["session.id"] = .string(id)
        set("ouo.platform", .string(Self.platform))
        set("service.version", .string(settings.serviceVersion))
        // Another run's records are not this run's user's, screen's or app state's.
        guard !earlierRun else {
            if a["user.id"] != nil { set("ouo.user.anonymous", false) }
            return session.sampled(id)
        }
        for (k, v) in userAttributes(session.user) { set(k, v) }
        if let viewId { set("ouo.view.id", .string(viewId)) }
        for (k, v) in appAttributes { a[AppAttributes.prefix + k] = v }
        for (k, v) in globals { set(k, v) }
        return session.sampled(id)
    }

    private func userAttributes(_ user: UserRecord?) -> Attributes {
        guard let user, user.anonymous != true, !user.id.isEmpty else { return [:] }
        var a: Attributes = ["user.id": .string(user.id), "ouo.user.anonymous": false]
        for (k, v) in user.attributes ?? [:] { a[AppAttributes.prefix + k] = v }
        return a
    }

    /// Set while `beforeSend` runs on this thread: what it records itself is dropped, not looped.
    private static let inHook = "dev.ouo.before-send"

    /// Without the lock, on the thread that made the records.
    private func deliver(_ records: [Staged]) {
        for var s in records {
            // The steps before it: read here, so a record that waited has those that waited before it.
            if s.signal == "log", s.name == "exception" || s.name == "feedback", s.attributes["ouo.last_events"] == nil, case .string(let id)? = s.attributes["session.id"] {
                let steps = locked(nil) { RecentEvents.attribute(recent.read(id)) }
                s.edit { $0["ouo.last_events"] = steps }
            }
            guard clean(&s) else {
                drops.count(s.signal, DropReason.beforeSend)
                continue
            }
            // Under the lock with the consent it was made under: withdrawn while `beforeSend` ran, it
            // is dropped here, or added before `setConsent` empties the exporter.
            let unsampled: Bool = locked(false) {
                guard s.era == withdrawals else { return false }
                switch s.body {
                case .span(let span):
                    guard s.sampled else { return true }
                    exporter.add(span)
                case .log(var r):
                    recent.add(r)
                    contextChangedLocked(r.eventName ?? "log")
                    let bypass = s.sampled ? false : bypassLocked(r)
                    if bypass { r.attributes["ouo.sampling.bypass"] = true }
                    guard s.sampled || bypass else { return r.eventName != "ouo.sdk.dropped" }
                    exporter.add(r)
                }
                return false
            }
            if unsampled { drops.count(s.signal, DropReason.sampling) }
        }
    }

    /// URLs, the app's `beforeSend`, the limits. False: the app dropped it.
    private func clean(_ s: inout Staged) -> Bool {
        let name = s.name
        if name == "exception" {
            s.edit { a in
                for k in ["exception.message", "exception.stacktrace"] {
                    if case .string(let t)? = a[k] { a[k] = .string(clean(text: t)) }
                }
            }
        }
        if let hook = settings.beforeSend, !name.hasPrefix("ouo.sdk.") {
            let thread = Thread.current.threadDictionary
            guard thread[Self.inHook] == nil else { return false }
            thread[Self.inHook] = true
            defer { thread[Self.inHook] = nil }
            var answer: OuoRecord?
            let given = OuoRecord(isSpan: s.signal == "span", name: name, body: s.text, attributes: s.attributes.mapValues(\.any))
            // An exception in it: dropped, because what it would have removed is not known.
            guard guardian.host("beforeSend", { answer = hook(given) }), let answer else { return false }
            let session = s.attributes["session.id"]
            let event = s.signal == "log"
            s.text = answer.body
            s.edit { a in
                a = Attributes(app: answer.attributes)
                a["session.id"] = session
                if event { a["event.name"] = .string(name) }
            }
        }
        var removed: [String] = []
        s.edit { removed = Limits.apply(&$0) }
        if s.text.utf8.count > Limits.string { s.text = cutUtf8(s.text, Limits.string) }
        if !removed.isEmpty { drops.count("attribute", DropReason.tooLarge, removed.count) }
        return true
    }

    /// The app's `sanitizeUrl` may raise: then nothing of the URL is kept.
    func clean(url: String) -> String {
        var out = URLSanitizer.redacted
        _ = guardian.host("sanitizeUrl") { out = settings.sanitizer.clean(url) }
        return out
    }

    private func clean(text: String) -> String {
        var out = URLSanitizer.redacted
        _ = guardian.host("sanitizeUrl") { out = settings.sanitizer.cleanText(text) }
        return out
    }

    /// SMP-5: an unsampled session still sends its unhandled errors, `bypassCap` of them, and what
    /// ends the process always.
    private func bypassLocked(_ r: LogRecord) -> Bool {
        guard r.bypass, case .string(let id)? = r.attributes["session.id"] else { return false }
        if r.attributes["ouo.exception.kind"] == "native" || r.attributes["ouo.exception.kind"] == "termination" { return true }
        if bypassed.session != id { bypassed = (id, 0) }
        bypassed.count += 1
        return bypassed.count <= Self.bypassCap
    }

    // MARK: - the screen context

    private func contextChangedLocked(_ name: String) {
        if ScreenContext.persistAtOnce.contains(name) {
            persistContextLocked()
        } else if !contextTimer {
            contextTimer = true
            _ = hooks.after(ScreenContext.persistDelayMs) { [weak self] in
                self?.locked {
                    self?.contextTimer = false
                    self?.persistContextLocked()
                }
            }
        }
    }

    /// Snapshots the context; `locked` writes it after the lock is released.
    private func persistContextLocked() {
        guard gate == .open, let id = session.current?.id else { return }
        let c = ScreenContext(sessionId: id, screen: screen, events: recent.read(id))
        guard c != savedContext else { return }
        savedContext = c
        contextSeq += 1
        pendingContext = (contextSeq, c)
    }

    private func save(_ state: PersistedSession) {
        let epoch = self.epoch
        Self.io.async { [self] in
            guard locked(false, { self.epoch == epoch }), let data = try? JSONEncoder().encode(state) else { return }
            write(data, sessionURL)
        }
    }

    private func write(_ data: Data, _ url: URL) {
        do {
            try DiskQueue.prepare(url.deletingLastPathComponent())
            try DiskQueue.write(data, to: url)
        } catch {
            log.warn("could not write \(url.lastPathComponent): \(error)")
        }
    }

    private func vitalsDeps() -> Vitals.Deps {
        Vitals.Deps(
            now: hooks.now,
            frameStats: hooks.frameStats,
            // Frame and timer callbacks come back on other threads: under the lock again.
            nextFrame: { [weak self] cb in self?.hooks.nextFrame { at in self?.locked { cb(at) } } },
            after: { [weak self] ms, block in self?.hooks.after(ms) { self?.locked { block() } } ?? {} },
            emit: { [weak self] name, attrs, at in self?.emitLocked(name, attrs, at: at, body: "") },
            log: { [log] in log.log($0) }
        )
    }

    // MARK: - the lock

    private func locked(_ body: () -> Void) { locked((), body) }

    /// Runs `body` under the lock, then, released, what it caused: the records it made, the context, the
    /// session change, the timer of the session's end. An Objective-C exception in `body` is counted and
    /// `fallback` returned. Not reentrant.
    @discardableResult
    private func locked<T>(_ fallback: T, _ body: () -> T) -> T {
        var result = fallback
        lock.lock()
        let raised = OuoReplayCatch {
            Guard.inject?("locked")
            result = body()
        }
        let records = staged
        let rotation = pendingRotation
        let context = pendingContext
        let era = withdrawals
        staged = []
        pendingRotation = nil
        pendingContext = nil
        let wake = wakeLocked()
        lock.unlock()
        if let raised { guardian.failed("locked", raised) }
        if let (gen, rec) = rotation { rotations.deliver(gen, rec, hooks.sessionChanged) }
        if let (seq, c) = context { persist(seq, c, era: era) }
        if !records.isEmpty { deliver(records) }
        if let wake { arm(wake) }
        return result
    }

    private func persist(_ seq: Int, _ c: ScreenContext, era: Int) {
        guard let data = try? JSONEncoder().encode(c) else { return }
        // In order across threads, like the file below: an older context never lands last.
        crashOrder.deliver(seq, data, hooks.crashContext)
        Self.io.async { [self] in
            guard seq > writtenSeq, locked(false, { withdrawals == era && (gate == .open || gate == .closed) }) else { return }
            writtenSeq = seq
            if let save = hooks.saveContext { save(c, contextURL) } else { write(data, contextURL) }
        }
    }

    /// The delay to the session's next deadline when no timer covers it yet.
    private func wakeLocked() -> Double? {
        guard gate != .closed, let at = session.deadline, at < wakeAt ?? .infinity else { return nil }
        wakeAt = at
        return max(0, at - hooks.now()) + 5
    }

    private func arm(_ delay: Double) {
        let cancel = hooks.after(delay) { [weak self] in
            self?.guardian.run("session timer") {
                self?.locked {
                    self?.wakeAt = nil
                    _ = self?.session.active()
                }
            }
        }
        let old = lock.withLock { () -> (() -> Void)? in
            defer { cancelWake = cancel }
            return cancelWake
        }
        old?()
    }

    // MARK: - device

    static var arch: String {
        #if arch(arm64)
        return "arm64"
        #elseif arch(x86_64)
        return "x86_64"
        #else
        return "unknown"
        #endif
    }

    /// BCP 47 (`en-US`).
    static func deviceLocale() -> String? {
        let id: String
        if #available(iOS 16, macOS 13, *) {
            id = Locale.current.identifier(.bcp47)
        } else {
            id = Locale.current.identifier.replacingOccurrences(of: "_", with: "-")
        }
        return id.isEmpty ? nil : id
    }

    /// Resource attributes; the app's extra ones lose on a clash.
    static func resource(_ c: Settings) -> Attributes {
        var a = c.resourceAttributes
        let v = ProcessInfo.processInfo.operatingSystemVersion
        let simulatorModel = ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"]
        let model = simulatorModel ?? machine()
        a.merge([
            "service.name": .string(c.serviceName),
            "service.version": .string(c.serviceVersion),
            "deployment.environment.name": .string(c.environment),
            "ouo.platform": .string(platform),
            "ouo.sdk.name": .string(Ouo.sdkName),
            "ouo.sdk.version": .string(Ouo.sdkVersion),
            "os.name": .string(osName(model: model)),
            "os.version": .string("\(v.majorVersion).\(v.minorVersion).\(v.patchVersion)"),
            "device.manufacturer": "Apple",
            "device.model.identifier": .string(model),
        ]) { _, sdk in sdk }
        if let build = Bundle.main.infoDictionary?["CFBundleVersion"] as? String, !build.isEmpty { a["app.build_id"] = .string(build) }
        if simulatorModel != nil { a["ouo.device.simulator"] = true }
        return a
    }

    private static func osName(model: String) -> String {
        #if os(iOS)
        return ProcessInfo.processInfo.isiOSAppOnMac ? "macOS" : (model.hasPrefix("iPad") ? "iPadOS" : "iOS")
        #elseif os(macOS)
        return "macOS"
        #else
        return "unknown"
        #endif
    }

    /// `hw.machine`: `iPhone17,1`.
    private static func machine() -> String {
        var info = utsname()
        uname(&info)
        return withUnsafeBytes(of: &info.machine) { raw in String(decoding: raw.prefix { $0 != 0 }, as: UTF8.self) }
    }
}

fileprivate extension Core.Staged {
    var signal: String { if case .span = body { return "span" } else { return "log" } }
    var name: String { if case .span(let s) = body { return s.name } else if case .log(let r) = body { return r.eventName ?? "log" } else { return "" } }
    var isSessionRecord: Bool { signal == "log" && name.hasPrefix("session.") }
    var attributes: Attributes {
        switch body {
        case .log(let r): return r.attributes
        case .span(let s): return s.attributes
        }
    }

    var text: String {
        get { if case .log(let r) = body { return r.body } else { return "" } }
        set {
            guard case .log(var r) = body else { return }
            r.body = newValue
            body = .log(r)
        }
    }

    mutating func edit(_ change: (inout Attributes) -> Void) {
        switch body {
        case .log(var r):
            change(&r.attributes)
            body = .log(r)
        case .span(var s):
            change(&s.attributes)
            body = .span(s)
        }
    }
}

/// Delivers values in the order they were made, across threads: one older than one already delivered
/// is skipped (a session change reported after a newer one would leave OuoCrash and replay on an
/// ended session).
final class InOrder<T> {
    private let lock = NSRecursiveLock()
    private var delivered = 0

    func deliver(_ generation: Int, _ value: T, _ call: (T) -> Void) {
        lock.lock()
        defer { lock.unlock() }
        guard generation > delivered else { return }
        delivered = generation
        call(value)
    }
}

/// A `URLSessionTransport` made when the first request is sent.
final class LazyTransport: ChunkTransport {
    private let lock = NSLock()
    private var inner: URLSessionTransport?

    func send(_ request: URLRequest, completion: @escaping (Result<ChunkResponse, Swift.Error>) -> Void) {
        let t: URLSessionTransport = lock.withLock {
            if let inner { return inner }
            let made = URLSessionTransport()
            inner = made
            return made
        }
        t.send(request, completion: completion)
    }
}
