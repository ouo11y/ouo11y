import Foundation
import OuoReplay
import Testing
@testable import OuoReplayCore
@testable import OuoSDK

/// Which sessions record: the cases of the React Native SDK's `replay.test.ts`.
@MainActor @Suite struct ReplayControlTests {
    final class Fake: ReplayDriver {
        var calls: [String] = []
        var recording = false
        var counters: [String: Int] = [:]
        var last: OuoReplayConfig?
        func start(_ c: OuoReplayConfig) {
            last = c
            recording = true
            calls.append("start \(c.sessionId()) \(c.otlp.bufferSeconds.map { "buffer \(Int($0))" } ?? "session")")
        }
        var recovered: [ReplayEndReason] = []
        func recover(_ c: OuoReplayConfig) { recovered.append(c.otlp.previousExit) }
        func stop(_ reason: ReplayEndReason) { recording = false; calls.append("stop \(reason.rawValue)") }
        func pause() { calls.append("pause") }
        func resume() { calls.append("resume") }
        func rotate(to id: String) { calls.append("rotate \(id)") }
        func capture(_ trigger: String) { calls.append("capture \(trigger)") }
        func setViewId(_ id: String) { calls.append("view \(id)") }
        func screenDidChange() { calls.append("screen") }
        func frameForFeedback() { calls.append("feedback") }
        func flush(completion: @escaping () -> Void) { calls.append("flush"); completion() }
        func discardPending() { recording = false; calls.append("discard") }
        var isRecording: Bool { recording }
        var diagnostics: [String: Int] { counters }
        func take() -> [String] { defer { calls = [] }; return calls }
    }

    private let clock = TestClock()
    private let fake = Fake()

    private func make(allowed: Bool? = true, open: Bool = true, hidden: @escaping (String) -> Void = { _ in }, _ configure: (OuoReplayOptions) -> Void = { _ in }) -> (ReplayControl, Manual) {
        let manual = Manual(clock)
        let s = Settings(Harness.config { $0.replay.enabled = true; configure($0.replay) })!
        let r = ReplayControl(s, resource: Core.resource(s), logsURL: URL(string: "http://h/v1/logs")!, guardian: Guard(), driver: fake, after: { manual.after($0, $1) }, onHidden: hidden)!
        if open { r.open(crashed: false) }
        r.setAllowed(allowed)
        return (r, manual)
    }

    private func session(_ id: String, sampled: Bool = true) -> SessionRecord { SessionRecord(id: id, startedAt: 0, lastActivity: 0, sampled: sampled) }

    @Test func ASampledSessionRecordsFromItsStart() {
        let (r, _) = make()
        r.sessionChanged(session("a"))
        r.sessionChanged(session("a"))
        #expect(fake.take() == ["start a session"])
        #expect(fake.last?.authorization == "Basic ZGVtbzpwdF90ZXN0")
        #expect(fake.last?.otlp.previousExit == .backgroundKill)
        r.sessionChanged(session("b"))
        #expect(fake.take() == ["rotate b"])
        r.end()
        #expect(fake.take() == ["stop session_end"])
        r.sessionChanged(session("c"))
        #expect(fake.take().isEmpty)
    }

    @Test func AnUnsampledSessionDoesNot() {
        let (r, _) = make()
        r.sessionChanged(session("a", sampled: false))
        #expect(fake.take().isEmpty && !r.isRecording)
        let (off, _) = make { $0.sampleRate = 0 }
        off.sessionChanged(session("a"))
        #expect(fake.take().isEmpty)
        #expect(fake.recovered == [.backgroundKill, .backgroundKill], "what the last run left is sent all the same")
    }

    @Test func TheBufferIsSentOnce() {
        let (r, _) = make { $0.sampleRate = 0; $0.onErrorSampleRate = 1; $0.bufferSeconds = 30 }
        r.sessionChanged(session("a"))
        r.capture("error")
        r.capture("crash")
        #expect(fake.take() == ["start a buffer 30", "capture error"])
        r.sessionChanged(session("b"))
        #expect(fake.take() == ["stop session_end", "start b buffer 30"])
    }

    @Test func WaitsForTheLaunchReadAndConsent() {
        let (r, _) = make(allowed: nil, open: false)
        r.sessionChanged(session("a"))
        r.setAllowed(true)
        #expect(fake.take().isEmpty)
        r.open(crashed: true)
        #expect(fake.take() == ["start a session"])
        #expect(fake.last?.otlp.previousExit == .crash)
        #expect(fake.recovered == [.crash])
        r.setAllowed(false)
        #expect(fake.take() == ["discard"])
        r.setAllowed(true)
        #expect(fake.take() == ["start a session"])
    }

    /// Asked and declined: the previous run's replay is deleted. A later yes does not bring it back.
    @Test func DecliningDeletesWhatThePreviousRunLeft() {
        let (r, _) = make(allowed: nil)
        r.sessionChanged(session("a"))
        #expect(fake.take().isEmpty, "not asked yet: it waits")
        r.setAllowed(false)
        #expect(fake.take() == ["discard"])
        #expect(fake.recovered.isEmpty)
        r.setAllowed(true)
        #expect(fake.take() == ["start a session"])
    }

    @Test func ExcludedScreensAreNeverRecorded() {
        var marks: [String] = []
        let (r, manual) = make(hidden: { marks.append($0) }) { $0.excludeScreens = ["Payment*", "/account/pin"] }
        r.sessionChanged(session("a"))
        _ = fake.take()
        r.screenChanged(path: "/PaymentCard", viewId: "v1")
        r.screenChanged(path: "/account/pin", viewId: "v2")
        #expect(fake.take() == ["pause", "view v1", "view v2"])
        #expect(marks == ["screen"], "one stretch, one mark")
        r.screenChanged(path: "/Home", viewId: "v3")
        #expect(fake.take() == ["view v3"], "the transition still shows it")
        clock.advance(ReplayControl.showDelayMs)
        manual.fireDue()
        #expect(fake.take() == ["resume"])
        r.screenChanged(path: "/Cart", viewId: "v4")
        #expect(fake.take() == ["view v4", "screen"])
        // Back to an excluded one before the delay is over: still hidden.
        r.screenChanged(path: "/account/pin", viewId: "v5")
        r.screenChanged(path: "/Home", viewId: "v6")
        r.screenChanged(path: "/account/pin", viewId: "v7")
        clock.advance(ReplayControl.showDelayMs)
        manual.fireDue()
        #expect(!fake.take().contains("resume"))
        #expect(marks == ["screen", "screen"])
    }

    @Test func AStartOnAHiddenScreenWaits() {
        let (r, manual) = make { $0.excludeScreens = ["Login"] }
        r.screenChanged(path: "/Login", viewId: "v1")
        r.sessionChanged(session("a"))
        #expect(fake.take().isEmpty)
        r.screenChanged(path: "/Home", viewId: "v2")
        clock.advance(ReplayControl.showDelayMs)
        manual.fireDue()
        #expect(fake.take() == ["start a session", "view v2"])
    }

    @Test func PauseHideAndResume() {
        let (r, manual) = make()
        r.sessionChanged(session("a"))
        _ = fake.take()
        r.pause()
        r.hideScreen()
        r.showScreen()
        clock.advance(ReplayControl.showDelayMs)
        manual.fireDue()
        #expect(fake.take() == ["pause"], "the app paused it")
        r.resume()
        #expect(fake.take() == ["resume"])
        r.hideScreen()
        r.resume()
        #expect(fake.take() == ["pause"], "still hidden")
    }

    @Test func DropDeltas() {
        let (r, _) = make()
        fake.counters = ["replay.frames_dropped": 3]
        #expect(r.takeDrops().map(\.count) == [3])
        #expect(r.takeDrops().isEmpty)
        fake.counters = ["replay.frames_dropped": 1]
        #expect(r.takeDrops().map(\.count) == [1], "a new recorder counts from zero")
    }

    @Test func OffIsNil() {
        let s = Settings(Harness.config())!
        #expect(ReplayControl(s, resource: [:], logsURL: URL(string: "http://h")!, guardian: Guard(), driver: fake, after: { _, _ in {} }, onHidden: { _ in }) == nil)
    }

    /// Calls from many threads reach the driver in the order they were made on each.
    @Test func CallsFromOtherThreadsKeepTheirOrder() async {
        let (r, _) = make()
        await Task.detached { [clock] in
            _ = clock
            r.sessionChanged(SessionRecord(id: "a", startedAt: 0, lastActivity: 0, sampled: true))
            r.pause()
            r.resume()
            r.end()
        }.value
        await withCheckedContinuation { (k: CheckedContinuation<Void, Never>) in DispatchQueue.main.async { k.resume() } }
        #expect(fake.take() == ["start a session", "pause", "resume", "stop session_end"])
    }
}
