import Foundation
import Testing
@testable import OuoSDK

/// docs/specs/session-lifecycle.md "Test cases every SDK must cover", mobile rules, and C1.
@Suite struct SessionManagerTests {
    static let start = 1_760_000_000_000.0

    final class Run {
        let clock: TestClock
        /// What the disk holds.
        var state: PersistedSession?
        var saves = 0
        var events: [(name: String, attrs: Attributes, at: Double, earlier: Bool)] = []
        var rotations: [String] = []
        let sampleRate: Double
        lazy var manager = SessionManager(now: { [clock] in clock.now }, serviceVersion: "1.0.0", sampleRate: sampleRate,
                                          emit: { [unowned self] n, a, t, e in self.events.append((n, a, t, e)) },
                                          onRotate: { [unowned self] r in self.rotations.append(r.id) },
                                          save: { [unowned self] s in self.state = s; self.saves += 1 })
        init(clock: TestClock = TestClock(), state: PersistedSession? = nil, sampleRate: Double = 1) {
            self.clock = clock
            self.state = state
            self.sampleRate = sampleRate
        }

        /// The launch: a session at once, then what the disk had.
        @discardableResult
        func launch(crash: CrashMarker? = nil, background: Bool = false) -> Run {
            let disk = state
            manager.begin(background: background)
            manager.adopt(disk, crash: crash)
            return self
        }

        func named(_ n: String) -> [(name: String, attrs: Attributes, at: Double, earlier: Bool)] { events.filter { $0.name == n } }
        var id: String { manager.current!.id }
    }

    /// The next launch on the same disk.
    private func relaunch(_ r: Run, after ms: Double = 1000, crash: CrashMarker? = nil, background: Bool = false) -> Run {
        r.clock.advance(ms)
        return Run(clock: r.clock, state: r.state).launch(crash: crash, background: background)
    }

    @Test func FreshStartEmitsSessionStart() {
        let r = Run().launch()
        let s = r.named("session.start")
        #expect(s.count == 1)
        #expect(s[0].attrs["session.id"] == .string(r.id))
        #expect(r.id.count == 32 && r.id.allSatisfy { $0.isHexDigit && !$0.isUppercase }, "Muninn takes no other form")
        #expect(s[0].attrs["session.previous_id"] == nil)
        #expect(s[0].attrs["ouo.session.started_at"] == .int(1_760_000_000_000))
        #expect(s[0].attrs["ouo.session.sample_rate"] == .double(1))
        #expect(s[0].attrs["device.id"] == nil, "no device id (PRV-13)")
        #expect(r.rotations == [r.id])
        #expect(r.state?.session?.id == r.id, "persisted at once")
    }

    /// Before the previous run's file was read nothing is written over it.
    @Test func NothingIsSavedBeforeTheFileWasRead() {
        let r = Run()
        r.manager.begin(background: false)
        r.manager.touch()
        r.manager.setUser("u", attributes: nil)
        r.manager.persistNow()
        #expect(r.saves == 0)
        r.manager.adopt(nil, crash: nil)
        #expect(r.saves == 1)
    }

    @Test func ColdStartEndsThePreviousSessionTerminated() {
        let first = Run().launch()
        first.clock.advance(5000)
        first.manager.touch()
        let old = first.manager.current!
        let next = relaunch(first, after: 10_000)
        let end = next.named("session.end")
        #expect(end.count == 1)
        #expect(end[0].attrs["session.id"] == .string(old.id))
        #expect(end[0].attrs["ouo.session.end_reason"] == "terminated")
        #expect(end[0].at == old.lastActivity, "ended at its last known activity")
        #expect(end[0].attrs["ouo.session.duration_ms"] == .int(5000))
        #expect(end[0].earlier)
        #expect(next.manager.current!.previousId == old.id)
    }

    @Test func ColdStartAfterInactivityEndsWithInactivity() {
        let first = Run().launch()
        let old = first.manager.current!
        let next = relaunch(first, after: 31 * 60 * 1000)
        let end = next.named("session.end")[0]
        #expect(end.attrs["ouo.session.end_reason"] == "inactivity")
        #expect(end.at == old.lastActivity + 30 * 60 * 1000)
    }

    @Test func ActivityAfterMaxDurationRotates() {
        let r = Run().launch()
        let first = r.id
        for _ in 0..<17 {
            r.clock.advance(15 * 60 * 1000)
            r.manager.touch()
        }
        let end = r.named("session.end")
        #expect(end.count == 1)
        #expect(end[0].attrs["ouo.session.end_reason"] == "max_duration")
        #expect(end[0].at == Self.start + 4 * 3600 * 1000)
        #expect(r.manager.current!.previousId == first)
    }

    /// C1.1: background longer than the timeout, then foreground: two sessions linked by previous_id.
    @Test func BackgroundLongerThanTheTimeoutRotates() {
        let r = Run().launch()
        let first = r.id
        r.manager.background()
        #expect(r.state?.session?.backgroundAt != nil, "persisted at once")
        r.clock.advance(15 * 60_000 + 1000)
        r.manager.foreground()
        let end = r.named("session.end")
        #expect(end.count == 1)
        #expect(end[0].attrs["ouo.session.end_reason"] == "background")
        #expect(end[0].at == Self.start + 15 * 60_000)
        let start = r.named("session.start")
        #expect(start.count == 2)
        #expect(start[1].attrs["session.previous_id"] == .string(first))
        #expect(r.rotations.count == 2)
    }

    @Test func ShortBackgroundKeepsTheSession() {
        let r = Run().launch()
        let id = r.id
        r.manager.background()
        r.clock.advance(14 * 60_000)
        r.manager.foreground()
        #expect(r.id == id)
        #expect(r.manager.current!.backgroundAt == nil)
        #expect(r.named("session.end").isEmpty)
    }

    /// LIF-13: a process launched in the background (a push, a fetch) has no session until the app is used.
    @Test func ABackgroundLaunchHasNoSessionUntilTheAppIsUsed() {
        let r = Run().launch(background: true)
        #expect(r.manager.current == nil)
        #expect(r.manager.active() == nil, "telemetry starts none")
        #expect(r.events.isEmpty)
        r.clock.advance(60_000)
        r.manager.foreground()
        #expect(r.named("session.start").count == 1)
        #expect(r.manager.current!.backgroundAt == nil)
        #expect(r.manager.current!.startedAt == r.clock.now)
    }

    /// Telemetry does not keep a session alive nor start one; it ends at its deadline.
    @Test func TelemetryNeitherExtendsNorStartsASession() {
        let r = Run().launch()
        r.clock.advance(29 * 60_000)
        #expect(r.manager.active() != nil)
        r.clock.advance(2 * 60_000)
        #expect(r.manager.active() == nil)
        #expect(r.named("session.end").map(\.at) == [Self.start + 30 * 60_000])
        #expect(r.named("session.start").count == 1)
    }

    /// A session created while in the background (the app counts a push as activity) is marked so, and
    /// does not run on into the foreground.
    @Test func ASessionCreatedInTheBackgroundIsMarkedSo() {
        let r = Run().launch()
        r.manager.background()
        r.clock.advance(16 * 60_000)
        r.manager.touch()
        #expect(r.manager.current!.backgroundAt == r.clock.now)
    }

    /// Spec case 6 and C2.2: the crash report names the persisted session: it ends with `crash` at the crash.
    @Test func ACrashReportEndsTheSessionAtTheCrash() {
        let first = Run().launch()
        let old = first.manager.current!
        let crashAt = first.clock.now + 3000
        let next = relaunch(first, after: 60_000, crash: CrashMarker(sessionId: old.id, at: crashAt, startedAt: old.startedAt))
        let end = next.named("session.end")[0]
        #expect(end.attrs["ouo.session.end_reason"] == "crash")
        #expect(end.at == crashAt)
        #expect(end.attrs["ouo.session.started_at"] == .int(Int64(old.startedAt)))
    }

    /// C2.3 / N52: a crash in the first second, before the session file was written.
    @Test func ACrashOfASessionTheFileNeverSawStillEndsFromItsStart() {
        let r = Run(state: PersistedSession(session: nil, user: UserRecord(id: "u1")))
        r.clock.advance(10_000)
        r.launch(crash: CrashMarker(sessionId: "lost", at: Self.start + 200, startedAt: Self.start))
        let end = r.named("session.end")
        #expect(end.count == 1)
        #expect(end[0].attrs["session.id"] == "lost")
        #expect(end[0].attrs["ouo.session.end_reason"] == "crash")
        #expect(end[0].attrs["ouo.session.started_at"] == .int(1_760_000_000_000))
        #expect(end[0].at == Self.start + 200)
        #expect(end[0].attrs["user.id"] == "u1")
        #expect(r.manager.current!.previousId == "lost")
    }

    /// Both: the file's session ended normally earlier, the crash names a later one.
    @Test func APersistedEndedSessionAndALostCrashedOne() {
        let first = Run().launch()
        first.manager.shutdown()
        let next = relaunch(first, crash: CrashMarker(sessionId: "lost", at: first.clock.now - 10, startedAt: nil))
        #expect(next.named("session.end").map { $0.attrs["session.id"] } == ["lost"])
        #expect(next.manager.current!.previousId == "lost")
    }

    /// A report without a session id (the crash came before the first session was set).
    @Test func ACrashReportWithoutSessionIdBlamesThePersistedSession() {
        let first = Run().launch()
        let next = relaunch(first, crash: CrashMarker(sessionId: "", at: first.clock.now, startedAt: nil))
        #expect(next.named("session.end")[0].attrs["ouo.session.end_reason"] == "crash")
    }

    /// Spec case 8 as the published SDKs do it: a user change keeps the session.
    @Test func UserChangeRules() {
        let r = Run().launch()
        let first = r.id
        #expect(r.manager.user == nil, "no made-up user (PRV-13)")
        r.manager.setUser("alice", attributes: nil)
        #expect(r.manager.current!.userId == "alice")
        r.manager.setUser("bob", attributes: ["plan": "pro"])
        #expect(r.manager.current!.userId == "bob")
        #expect(r.manager.user?.attributes == ["plan": "pro"])
        r.manager.clearUser()
        #expect(r.manager.user == nil)
        #expect(r.manager.current!.userId == nil)
        #expect(r.id == first)
        #expect(r.named("session.end").isEmpty)
    }

    /// Spec case 9.
    @Test func RestartIsManualAndStartsANewOneAtOnce() {
        let r = Run().launch()
        let first = r.id
        r.manager.restart()
        #expect(r.named("session.end")[0].attrs["ouo.session.end_reason"] == "manual")
        #expect(r.manager.current!.previousId == first)
        #expect(r.named("session.start").count == 2)
    }

    @Test func ShutdownEndsTheSessionOnce() {
        let r = Run().launch()
        r.manager.shutdown()
        r.manager.shutdown()
        #expect(r.named("session.end").map { $0.attrs["ouo.session.end_reason"] } == ["shutdown"])
        #expect(r.manager.current == nil)
        let next = relaunch(r)
        #expect(next.named("session.end").isEmpty, "the next launch does not end it again")
    }

    @Test func TheUserPersistsAcrossLaunches() {
        let r = Run().launch()
        r.manager.setUser("carol", attributes: ["plan": "pro"])
        let next = relaunch(r)
        #expect(next.manager.user == UserRecord(id: "carol", attributes: ["plan": "pro"]))
        #expect(next.manager.current!.userId == "carol")
        next.manager.clearUser()
        #expect(relaunch(next).manager.user == nil)
    }

    /// The user 0.3 made up is not taken over.
    @Test func AnAnonymousUserOf03IsIgnored() {
        let r = Run(state: PersistedSession(session: nil, user: UserRecord(id: "anon", anonymous: true))).launch()
        #expect(r.manager.user == nil)
        #expect(r.manager.current!.userId == nil)
    }

    @Test func ActivityIsPersistedAtMostOncePerFiveSeconds() {
        let r = Run().launch()
        let saves = r.saves
        for _ in 0..<50 {
            r.clock.advance(100)
            r.manager.touch()
        }
        #expect(r.saves - saves == 1)
        #expect(r.manager.current!.lastActivity == r.clock.now)
    }

    /// A clock set back during the run: no negative duration.
    @Test func NoNegativeDuration() {
        let r = Run().launch()
        r.clock.advance(-3_600_000)
        r.manager.restart()
        #expect(r.named("session.end")[0].attrs["ouo.session.duration_ms"] == .int(0))
    }

    /// The device clock was set back between two runs: the old session ends no later than this one starts.
    @Test func AClockSetBackBetweenRuns() {
        let first = Run().launch()
        first.clock.advance(60_000)
        first.manager.touch()
        first.manager.persistNow()
        let next = relaunch(first, after: -3_600_000)
        let end = next.named("session.end")[0]
        #expect(end.at <= next.manager.current!.startedAt)
        #expect(end.attrs["ouo.session.duration_ms"] == .int(0))
    }

    /// SMP-1: decided once; a changed rate at the next launch does not change the stored session's.
    @Test func SamplingIsDecidedOnce() {
        let off = Run(sampleRate: 0).launch()
        let old = off.id
        #expect(!off.manager.sampled(old))
        let on = Run(clock: off.clock, state: off.state, sampleRate: 1).launch()
        #expect(!on.manager.sampled(old), "its end follows its own decision")
        #expect(on.manager.sampled(on.id))
    }

    /// PRV-4: forgotten without an end; nothing starts one until consent is back.
    @Test func ForgetAndResume() {
        let r = Run().launch()
        r.manager.setUser("u", attributes: nil)
        r.manager.forget()
        r.manager.touch()
        r.manager.foreground()
        r.manager.restart()
        #expect(r.manager.current == nil && r.manager.user == nil)
        #expect(r.named("session.end").isEmpty)
        r.manager.resume()
        r.manager.touch()
        #expect(r.manager.current!.previousId == nil)
    }

    /// The timer's deadline is the first of the three.
    @Test func TheDeadline() {
        let r = Run().launch()
        #expect(r.manager.deadline == Self.start + 30 * 60_000)
        r.manager.background()
        #expect(r.manager.deadline == Self.start + 15 * 60_000)
        r.manager.shutdown()
        #expect(r.manager.deadline == nil)
    }
}

/// The session file through `Core`: corrupt, and locked before the first unlock.
@Suite struct SessionFileTests {
    @Test func ACorruptFileIsAFreshStart() async throws {
        let h = Harness()
        try FileManager.default.createDirectory(at: h.dir, withIntermediateDirectories: true)
        let url = h.dir.appendingPathComponent("session.json")
        try Data("{not json".utf8).write(to: url)
        try Data("nor this".utf8).write(to: h.dir.appendingPathComponent("context.json"))
        let c = h.core()
        c.start(background: false)
        await flush(c)
        #expect(h.sink.logs.map(\.name) == ["session.start"])
        guard case .state(let saved) = StoredSession.load(url) else { Issue.record("not saved"); return }
        #expect(saved.session?.id == c.sessionId, "a corrupt file is replaced")
    }

    /// B2: before the first unlock the file exists and cannot be read (`chmod 000` stands in for data
    /// protection). It is not a fresh install: nothing is written over it, records wait, and once it
    /// can be read the previous session ends as a cold start would end it, and the user stays.
    @Test func AFileThatCannotBeReadYetIsAdoptedOnceItCan() async throws {
        let first = Harness()
        let c1 = first.core()
        c1.start(background: false)
        c1.setUser("alice", attributes: nil)
        let old = c1.sessionId
        await flush(c1)
        let url = first.dir.appendingPathComponent("session.json")
        let before = try Data(contentsOf: url)
        try FileManager.default.setAttributes([.posixPermissions: 0o000], ofItemAtPath: url.path)
        defer { try? FileManager.default.setAttributes([.posixPermissions: 0o644], ofItemAtPath: url.path) }
        #expect(StoredSession.load(url) == .unreadable)

        first.clock.advance(60_000)
        let second = Harness(dir: first.dir, clock: first.clock)
        let c2 = second.core()
        c2.start(background: true)
        c2.activity()
        c2.event("early", [:])
        settle(c2)
        #expect(second.sink.count == 0, "waits in memory")

        try FileManager.default.setAttributes([.posixPermissions: 0o644], ofItemAtPath: url.path)
        #expect(try Data(contentsOf: url) == before, "never written over while unreadable")
        c2.protectedDataAvailable()
        await flush(c2)
        let end = try #require(second.sink.events("session.end").first)
        #expect(end.s("session.id") == old)
        #expect(end.s("ouo.session.end_reason") == "terminated")
        let early = try #require(second.sink.events("early").first)
        #expect(early.s("session.previous_id") == old, "what waited learns the previous session")
        #expect(early.s("user.id") == "alice", "and the stored user")
        #expect(c2.userId == "alice")
    }

    /// On screen the device is unlocked: a file that still cannot be read is broken, and replaced.
    @Test func AFileStillUnreadableInTheForegroundIsReplaced() async throws {
        let h = Harness()
        try FileManager.default.createDirectory(at: h.dir, withIntermediateDirectories: true)
        let url = h.dir.appendingPathComponent("session.json")
        try Data("{}".utf8).write(to: url)
        try FileManager.default.setAttributes([.posixPermissions: 0o000], ofItemAtPath: url.path)
        let c = h.core()
        c.start(background: false)
        settle(c)
        #expect(h.sink.count == 0)
        c.didBecomeActive()
        await flush(c)
        #expect(h.sink.events("session.start").count == 1)
        #expect(StoredSession.load(url) != .unreadable)
    }
}
