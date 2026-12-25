import Foundation
import OuoReplayCore

/// Why a session ended (`ouo.session.end_reason`, docs/specs/session-lifecycle.md).
enum EndReason: String, Codable {
    case inactivity, max_duration, background, crash, terminated, manual, shutdown
    /// Written by 0.3 only: a user change no longer ends a session.
    case user_change
}

/// A session as persisted (`session.json`). Times are epoch ms.
struct SessionRecord: Codable, Equatable {
    var id: String
    var startedAt: Double
    var lastActivity: Double
    var userId: String?
    /// `service.version` the session ran on, so a `session.end` sent after an update names it.
    var serviceVersion: String?
    var previousId: String?
    /// Set while the app is in the background.
    var backgroundAt: Double?
    var endedAt: Double?
    var endReason: EndReason?
    /// The sampling decision, made once (SMP-1).
    var sampled: Bool?
}

/// The user the app set. An `anonymous` one was made up by 0.3 and is ignored (PRV-13).
struct UserRecord: Codable, Equatable {
    var id: String
    var anonymous: Bool?
    var attributes: Attributes?
}

/// Everything the session manager keeps across launches, in one small file.
struct PersistedSession: Codable, Equatable {
    var session: SessionRecord?
    var user: UserRecord?
}

/// What the file holds. `unreadable` is not `missing`: before the first unlock after a reboot (a
/// background launch: a push, a fetch, a location event) it exists and cannot be read.
enum StoredSession: Equatable {
    case missing
    case unreadable
    case state(PersistedSession)

    static func load(_ url: URL) -> StoredSession {
        guard FileManager.default.fileExists(atPath: url.path) else { return .missing }
        guard let data = try? Data(contentsOf: url) else { return .unreadable }
        guard let state = try? JSONDecoder().decode(PersistedSession.self, from: data) else { return .missing }
        return .state(state)
    }
}

/// The previous run's crash or termination report, as far as sessions care: which session died, when.
struct CrashMarker: Equatable {
    var sessionId: String
    var at: Double
    /// The crashed session's start (`session_started_ms`, N52), when the report has it.
    var startedAt: Double?
}

/// A random 128-bit id as 32 lowercase hex characters, the only form Muninn accepts for a session.
func newId() -> String { UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased() }

/// The mobile session state machine (docs/specs/session-lifecycle.md), the rules and defaults of
/// `@ouo11y/react-native`'s `SessionManager`. Activity (`touch`) starts sessions; telemetry never
/// does (`active`). `begin` makes the session at once; `adopt` ends what the previous run left, once
/// its file was read. Nothing is saved before `adopt`, which would overwrite it.
/// Not thread-safe: its owner serialises calls.
final class SessionManager {
    struct Timeouts: Equatable {
        var inactivity: Double = 30 * 60 * 1000
        var maxDuration: Double = 4 * 60 * 60 * 1000
        var background: Double = 15 * 60 * 1000
    }

    /// Activity is persisted at most this often.
    static let persistThrottleMs: Double = 5000

    private let now: () -> Double
    private let timeouts: Timeouts
    private let serviceVersion: String
    private let sampleRate: Double
    /// `session.start` / `session.end`: name, attributes, timestamp, and whether an earlier run's.
    private let emit: (String, Attributes, Double, Bool) -> Void
    /// A new session is current (after its `session.start`).
    private let onRotate: (SessionRecord) -> Void
    private let save: (PersistedSession) -> Void

    private(set) var current: SessionRecord?
    private(set) var lastEnded: SessionRecord?
    private(set) var user: UserRecord?
    /// `setUser` or `clearUser` was called in this run: the stored user is not taken.
    private(set) var userDecided = false
    private var inBackground = false
    private var adopted = false
    private var suspended = false
    private var orphan: String?
    private var lastPersist: Double = -.infinity

    init(now: @escaping () -> Double, timeouts: Timeouts = Timeouts(), serviceVersion: String, sampleRate: Double = 1,
         emit: @escaping (String, Attributes, Double, Bool) -> Void, onRotate: @escaping (SessionRecord) -> Void, save: @escaping (PersistedSession) -> Void) {
        self.now = now
        self.timeouts = timeouts
        self.serviceVersion = serviceVersion
        self.sampleRate = sampleRate
        self.emit = emit
        self.onRotate = onRotate
        self.save = save
    }

    // MARK: - start

    /// The launch: a session at once, none for a launch in the background (LIF-13).
    func begin(background: Bool) {
        inBackground = background
        if !background { create(at: now()) }
    }

    /// The previous run's file and crash report were read: its session ends (`crash` when the report
    /// names it, else the deadline it passed, else `terminated`), and so does one a report names that
    /// the file never saw (a crash in its first second, N52). Returns the id the first session of
    /// this run has as its previous one.
    @discardableResult
    func adopt(_ persisted: PersistedSession?, crash: CrashMarker?) -> String? {
        let t = min(now(), current?.startedAt ?? .infinity)
        let mine = lastEnded == nil ? current?.id : nil
        adopted = true
        if !userDecided, let u = persisted?.user, u.anonymous != true, !u.id.isEmpty {
            user = u
            current?.userId = u.id
        }
        var previous: String?
        if let p = persisted?.session, p.id != current?.id {
            if p.endedAt == nil {
                let reason = coldStartReason(p, crash: crash)
                finish(p, reason, at: coldStartEndedAt(p, reason, crash: crash, now: t), earlierRun: true)
            } else if lastEnded == nil {
                lastEnded = p
            }
            previous = p.id
        }
        if let crash, !crash.sessionId.isEmpty, crash.sessionId != persisted?.session?.id, crash.sessionId != current?.id {
            let at = min(crash.at, t)
            let lost = SessionRecord(id: crash.sessionId, startedAt: crash.startedAt.map { min($0, at) } ?? at, lastActivity: at, userId: user?.id, serviceVersion: serviceVersion)
            finish(lost, .crash, at: at, earlierRun: true)
            previous = lost.id
        }
        if let mine, current?.id == mine { current?.previousId = previous }
        persist(force: true)
        return previous
    }

    // MARK: - the session

    /// The valid session, without starting one; an expired one ends here.
    func active() -> SessionRecord? {
        guard let c = current else { return nil }
        guard let reason = expiredReason(c, now: now()) else { return c }
        expire(c, reason)
        return current
    }

    /// The id for a record of the bypass set when no session is valid (SES-10).
    func lastId() -> String {
        if let id = current?.id ?? lastEnded?.id { return id }
        let id = orphan ?? newId()
        orphan = id
        return id
    }

    /// Whether `id` is in the session sample.
    func sampled(_ id: String) -> Bool {
        for s in [current, lastEnded] where s?.id == id { if let d = s?.sampled { return d } }
        return Sampling.sampled(id, rate: sampleRate, salt: Sampling.session)
    }

    /// Activity: starts a session when there is none.
    func touch() {
        guard !suspended else { return }
        if active() == nil { create(at: now()) }
        current?.lastActivity = now()
        persist(force: false)
    }

    func background() {
        inBackground = true
        guard current != nil, current?.backgroundAt == nil else { return }
        current?.backgroundAt = now()
        persist(force: true)
    }

    /// The app is active: the session ends when the stay in the background (or another deadline)
    /// passed. A foreground is activity.
    func foreground() {
        inBackground = false
        guard !suspended else { return }
        if active() != nil { current?.backgroundAt = nil }
        touch()
    }

    /// The earliest moment the session can end by itself, for the owner's timer.
    var deadline: Double? { current.map { firstDeadline($0).1 } }

    func restart() {
        guard !suspended else { return }
        if let c = current { finish(c, .manual, at: now()) }
        create(at: now())
    }

    func shutdown() {
        if let c = current { finish(c, .shutdown, at: now()) }
    }

    /// Consent withdrawn (PRV-4): forgotten without a `session.end`; none starts until `resume`.
    func forget() {
        suspended = true
        current = nil
        lastEnded = nil
        orphan = nil
        user = nil
        userDecided = false
        adopted = false
    }

    func resume() { suspended = false }

    // MARK: - the user

    func setUser(_ id: String, attributes: Attributes?) {
        user = UserRecord(id: id, attributes: attributes.flatMap { $0.isEmpty ? nil : $0 })
        userDecided = true
        current?.userId = id
        persist(force: true)
    }

    func clearUser() {
        user = nil
        userDecided = true
        current?.userId = nil
        persist(force: true)
    }

    func persistNow() { persist(force: true) }

    // MARK: - internals

    private func create(at t: Double) {
        let id = newId()
        let rec = SessionRecord(id: id, startedAt: t, lastActivity: t, userId: user?.id, serviceVersion: serviceVersion, previousId: lastEnded?.id,
                                backgroundAt: inBackground ? t : nil, sampled: Sampling.sampled(id, rate: sampleRate, salt: Sampling.session))
        current = rec
        persist(force: true)
        var a: Attributes = ["session.id": .string(id), "ouo.session.started_at": .int(Int64(t.rounded())), "ouo.session.sample_rate": .double(sampleRate)]
        if let u = rec.userId { a["user.id"] = .string(u) }
        if let p = rec.previousId { a["session.previous_id"] = .string(p) }
        emit("session.start", a, t, false)
        onRotate(rec)
    }

    private func firstDeadline(_ rec: SessionRecord) -> (EndReason, Double) {
        var first: (EndReason, Double) = (.inactivity, rec.lastActivity + timeouts.inactivity)
        let max = rec.startedAt + timeouts.maxDuration
        if max < first.1 { first = (.max_duration, max) }
        if let b = rec.backgroundAt, b + timeouts.background < first.1 { first = (.background, b + timeouts.background) }
        return first
    }

    func expiredReason(_ rec: SessionRecord, now t: Double) -> EndReason? {
        let d = firstDeadline(rec)
        return t >= d.1 ? d.0 : nil
    }

    /// Ends at the deadline. The longest session of an app in use rolls over at once.
    private func expire(_ rec: SessionRecord, _ reason: EndReason) {
        finish(rec, reason, at: min(firstDeadline(rec).1, now()))
        if reason == .max_duration, !inBackground, !suspended { create(at: now()) }
    }

    private func coldStartReason(_ p: SessionRecord, crash: CrashMarker?) -> EndReason {
        if let crash, crash.sessionId.isEmpty || crash.sessionId == p.id { return .crash }
        return expiredReason(p, now: now()) ?? .terminated
    }

    private func coldStartEndedAt(_ p: SessionRecord, _ reason: EndReason, crash: CrashMarker?, now t: Double) -> Double {
        switch reason {
        case .crash: return max(p.startedAt, min(crash?.at ?? p.lastActivity, t))
        case .inactivity, .max_duration, .background: return firstDeadline(p).1
        default: return min(p.lastActivity, t)
        }
    }

    /// Marks `rec` ended, persists that (the next launch must not end it again), emits `session.end`.
    private func finish(_ rec: SessionRecord, _ reason: EndReason, at endedAt: Double, earlierRun: Bool = false) {
        var r = rec
        r.endedAt = endedAt
        r.endReason = reason
        r.backgroundAt = nil
        lastEnded = r
        if current?.id == r.id {
            current = nil
            persist(force: true)
        }
        var a: Attributes = [
            "session.id": .string(r.id),
            "ouo.session.end_reason": .string(reason.rawValue),
            "ouo.session.duration_ms": .int(Int64(max(0, endedAt - r.startedAt).rounded())),
            "ouo.session.started_at": .int(Int64(r.startedAt.rounded())),
            "ouo.session.ended_at": .int(Int64(endedAt.rounded())),
        ]
        if let u = r.userId, !u.isEmpty { a["user.id"] = .string(u) }
        if let v = r.serviceVersion { a["service.version"] = .string(v) }
        if let p = r.previousId { a["session.previous_id"] = .string(p) }
        emit("session.end", a, endedAt, earlierRun)
    }

    private func persist(force: Bool) {
        guard adopted, force || now() - lastPersist >= Self.persistThrottleMs else { return }
        lastPersist = now()
        save(PersistedSession(session: current ?? lastEnded, user: user))
    }
}
