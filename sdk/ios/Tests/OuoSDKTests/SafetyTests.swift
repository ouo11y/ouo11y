import Foundation
import Testing
@testable import OuoReplayCore
@testable import OuoSDK

extension ProcessWide {
/// The SDK never harms the app: self-disable, drops, the rate limit, what waits, sampling's bypass,
/// shutdown, frustration.
@Suite(.serialized) struct SafetyTests {
    /// ERR-1, ERR-6: an exception raised at any seam is contained; after the threshold the SDK is off
    /// and says so once.
    @Test func SelfDisableAfterTheThreshold() async throws {
        let h = Harness()
        var disabled = 0
        let c = h.core({ $0.selfDisableThreshold = 5 }, hooks: { $0.disabled = { disabled += 1 } })
        c.start(background: false)
        c.event("before", [:])
        settle(c)
        for _ in 0..<9 { c.guardian.run("seam") { NSException(name: .internalInconsistencyException, reason: "bug").raise() } }
        #expect(c.guardian.disabled && disabled == 1)
        c.event("after", [:])
        for _ in 0..<100 where h.sink.events("ouo.sdk.disabled").isEmpty { try? await Task.sleep(nanoseconds: 20_000_000) }
        #expect(h.sink.events("ouo.sdk.disabled").count == 1)
        #expect(h.sink.events("ouo.sdk.disabled").first?.i("ouo.sdk.error_count") == 5)
        #expect(h.sink.events("before").count == 1 && h.sink.events("after").isEmpty)
        #expect(!c.guardian.run("later") { Issue.record("ran") })
    }

    /// An exception under the lock: released, counted, the next call works.
    @Test func AnExceptionUnderTheLockReleasesIt() async {
        let h = Harness()
        let c = h.core()
        c.start(background: false)
        settle(c)
        // Only this suite's core: the others run at the same time.
        let mine = pthread_self()
        Guard.inject = { seam in if seam == "locked", pthread_equal(pthread_self(), mine) != 0 { NSException(name: .genericException, reason: "x").raise() } }
        c.event("lost", [:])
        #expect(c.sessionId == nil)
        Guard.inject = nil
        c.event("next", [:])
        await flush(c)
        #expect(c.guardian.errorCount == 2)
        #expect(h.sink.events("next").count == 1)
    }

    @Test func DropsAreReportedOncePerReason() async throws {
        let h = Harness()
        let c = h.core(hooks: { $0.replayDrops = { [("frame_dropped", 3)] } })
        c.start(background: false)
        settle(c)
        for _ in 0..<4 { c.customEvent("ouo.bad", nil, body: nil) }
        h.clock.advance(Core.dropReportDelayMs)
        h.manual.fireDue()
        await flush(c)
        let d = h.sink.events("ouo.sdk.dropped")
        let bad = try #require(d.first { $0.s("ouo.sdk.drop.reason") == "reserved_name" })
        #expect(bad.i("ouo.sdk.drop.count") == 4 && bad.s("ouo.sdk.drop.signal") == "log")
        #expect(d.contains { $0.s("ouo.sdk.drop.signal") == "replay" && $0.s("ouo.sdk.drop.reason") == "frame_dropped" && $0.i("ouo.sdk.drop.count") == 3 })
    }

    /// A partial success and a rejected request are drops.
    @Test func RejectedRecordsAreCounted() async {
        let h = Harness()
        h.sink.responses = [.success(ChunkResponse(status: 200, body: Data(#"{"partialSuccess":{"rejectedLogRecords":"2"}}"#.utf8))), .success(400)]
        let c = h.core()
        c.start(background: false)
        await flush(c)
        #expect(c.drops.total("log", DropReason.partialRejected) == 2)
        c.event("a", [:])
        await flush(c)
        #expect(c.drops.total("log", DropReason.rejectedStatus) >= 1)
    }

    /// ERR-10.
    @Test func ALoopIsRateLimited() async {
        let h = Harness()
        let c = h.core()
        c.start(background: false)
        for _ in 0..<100 { c.recordException(type: "E", message: "m", attrs: nil, stack: ([], [])) }
        for _ in 0..<400 { c.event("loop", [:]) }
        h.clock.advance(RateLimiter.windowMs)
        c.event("loop", [:])
        await flush(c)
        #expect(h.sink.events("exception").count == RateLimiter.exceptions)
        #expect(h.sink.events("loop").count == RateLimiter.others + 1)
        #expect(c.drops.total("log", DropReason.rateLimited) == 170)
        var l = RateLimiter()
        for i in 0..<10_000 { _ = l.allows("n\(i)", now: 0) }
        let another = l.allows("another", now: 0)
        #expect(!another, "endless names share one window")
    }

    /// What waits is bounded; a session's start and end stay.
    @Test func WhatWaitsIsBounded() async {
        let h = Harness()
        let c = h.core { $0.consent.required = true }
        c.start(background: false)
        for i in 0..<1200 { c.event("e\(i % 10)", ["i": .int(Int64(i))]) }
        c.setConsent(telemetry: true, replay: nil)
        await flush(c)
        #expect(h.sink.logs.filter { $0.name != "ouo.sdk.dropped" }.count == Core.maxHeld)
        #expect(h.sink.events("session.start").count == 1)
        #expect(h.sink.logs.contains { $0.i("i") == 1199 }, "the newest stay")
        #expect(c.drops.total("log", DropReason.queueFull) == 201)
    }

    /// SMP-5: errors of an unsampled session.
    @Test func TheBypassSet() async {
        let h = Harness()
        let c = h.core { $0.session.sampleRate = 0 }
        c.start(background: false)
        c.event("e", [:])
        c.recordException(type: "Handled", message: "", attrs: nil, stack: ([], []))
        for _ in 0..<15 { c.recordException(type: "Unhandled", message: "", attrs: ["ouo.exception.handled": false], stack: ([], [])) }
        await flush(c)
        #expect(h.sink.logs.count == Core.bypassCap)
        #expect(h.sink.logs.allSatisfy { $0.s("exception.type") == "Unhandled" && $0.b("ouo.sampling.bypass") == true })
    }

    /// The previous run's crash is sent from an unsampled session too.
    @Test func ACrashOfAnUnsampledSessionIsSent() async {
        let dir = tempDir()
        let first = Harness(dir: dir)
        let c1 = first.core { $0.session.sampleRate = 0 }
        c1.start(background: false)
        let id = c1.sessionId ?? ""
        settle(c1)
        let second = Harness(dir: dir, clock: first.clock)
        let c2 = second.core { $0.session.sampleRate = 0 }
        c2.start(background: false) { NativeReport.parse(#"{"mechanism":"signal","timestamp_ms":\#(Int64(first.clock.now)),"session_id":"\#(id)","signal":{"name":"SIGSEGV"}}"#) }
        await flush(c2)
        #expect(second.sink.logs.map(\.name) == ["exception"])
        #expect(second.sink.logs.first?.s("session.id") == id)
    }

    /// SES-10: without a session only errors are kept, on the last one.
    @Test func RecordsWithoutASession() async throws {
        let h = Harness()
        let c = h.core()
        c.start(background: true)
        c.event("lost", [:])
        #expect(!c.spanStart().sampled)
        c.recordException(type: "E", message: "", attrs: ["ouo.exception.handled": false], stack: ([], []))
        await flush(c)
        #expect(h.sink.events("lost").isEmpty)
        #expect(h.sink.events("exception").first?.b("ouo.session.expired") == true)
        #expect(c.drops.total("log", DropReason.noSession) == 1)
        #expect(c.sessionId == nil, "an error starts no session")
    }

    @Test func ShutdownEndsAndStops() async {
        let h = Harness()
        let c = h.core()
        c.start(background: false)
        c.event("last", [:])
        await withCheckedContinuation { (k: CheckedContinuation<Void, Never>) in c.shutdown { k.resume() } }
        #expect(h.sink.events("last").count == 1)
        #expect(h.sink.events("session.end").map { $0.s("ouo.session.end_reason") } == ["shutdown"])
        let n = h.sink.count
        c.event("after", [:])
        c.activity()
        c.didEnterBackground()
        c.didBecomeActive()
        await flush(c)
        await withCheckedContinuation { (k: CheckedContinuation<Void, Never>) in c.shutdown { k.resume() } }
        #expect(h.sink.count == n)
    }

    /// The collector does not answer: `shutdown` returns at its deadline and keeps the files.
    @Test func ShutdownKeepsItsDeadline() async {
        final class Hung: ChunkTransport, @unchecked Sendable { func send(_ r: URLRequest, completion: @escaping (Result<ChunkResponse, Error>) -> Void) {} }
        let h = Harness()
        let c = h.core({ $0.transport.shutdownDeadline = 0.2 }, hooks: { $0.transport = Hung() })
        c.start(background: false)
        let t = Date()
        await withCheckedContinuation { (k: CheckedContinuation<Void, Never>) in c.shutdown { k.resume() } }
        #expect(Date().timeIntervalSince(t) < 1.5)
        #expect(c.exporter.queue.count > 0)
    }

    /// The session ends by itself at its deadline, with no call from the app.
    @Test func TheSessionTimer() async {
        let h = Harness()
        let c = h.core()
        c.start(background: false)
        settle(c)
        h.clock.advance(30 * 60_000 + 10)
        h.manual.fireDue()
        await flush(c)
        #expect(h.sink.events("session.end").map { $0.s("ouo.session.end_reason") } == ["inactivity"])
    }

    @Test func FrustrationEvents() async throws {
        let h = Harness()
        let c = h.core()
        c.start(background: false)
        settle(c)
        func tap(_ target: String) { c.tap(target: target, path: nil, viewType: "UIButton", gesture: "tap", at: h.clock.now, screen: "Cart") }
        let first = h.clock.now
        for _ in 0..<5 { tap("pay"); h.clock.advance(100) }
        h.clock.advance(1100)
        h.manual.fireDue()
        tap("other")
        h.clock.advance(500)
        c.recordException(type: "E", message: "", attrs: ["ouo.exception.handled": false], stack: ([], []))
        h.clock.advance(5000)
        c.recordException(type: "E", message: "", attrs: ["ouo.exception.handled": false], stack: ([], []))
        await flush(c)
        let f = h.sink.events("ouo.user_action.frustration")
        #expect(f.map { $0.s("ouo.user_action.frustration.type") } == ["rage", "error"])
        #expect(f[0].i("ouo.user_action.frustration.click_count") == 5 && f[0].time == first && f[0].s("ouo.ui.target") == "pay")
        #expect(f[1].s("ouo.ui.target") == "other")
    }

    /// Nothing the SDK logs or stores holds the token.
    @Test func TheTokenStaysOutOfFilesAndRecords() async throws {
        let h = Harness()
        h.sink.responses = Array(repeating: .failure(URLError(.timedOut)), count: 20)
        let c = h.core()
        c.start(background: false)
        c.trackScreen("Home")
        await flush(c)
        let all = FileManager.default.enumerator(at: h.dir, includingPropertiesForKeys: nil)?.allObjects as? [URL] ?? []
        let files = all.filter { $0.pathExtension == "json" }
        #expect(files.count >= 3)
        for f in files { #expect(!(String(data: try Data(contentsOf: f), encoding: .utf8) ?? "").contains("pt_test")) }
    }
}
}
