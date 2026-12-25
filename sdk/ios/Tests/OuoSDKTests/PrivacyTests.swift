import Foundation
import Testing
@testable import OuoReplayCore
@testable import OuoSDK

/// Consent (PRV-1 to PRV-4), `beforeSend`, URLs, sizes, reserved names, user and session attributes.
@Suite struct PrivacyTests {
    private func files(_ h: Harness) -> [String] {
        (FileManager.default.enumerator(atPath: h.dir.path)?.allObjects as? [String] ?? []).filter { $0.contains(".json") }
    }

    @Test func NothingIsWrittenOrSentBeforeConsent() async throws {
        let h = Harness()
        let c = h.core { $0.consent.required = true }
        c.start(background: false)
        c.trackScreen("Home")
        c.event("early", [:])
        c.recordException(type: "E", message: "m", attrs: nil, stack: ([], []))
        await flush(c)
        #expect(h.sink.count == 0)
        #expect(!FileManager.default.fileExists(atPath: h.dir.path), "not even a folder")
        #expect(!c.allowsReplay)
        c.setConsent(telemetry: true, replay: false)
        #expect(!c.allowsReplay)
        await flush(c)
        #expect(Set(h.sink.logs.map(\.name)) == ["session.start", "navigation", "early", "exception"], "what waited is sent")
        #expect(files(h).contains("session.json"))
        c.setConsent(telemetry: nil, replay: true)
        #expect(c.allowsReplay)
    }

    @Test func WithdrawnConsentDeletesAndStops() async throws {
        let h = Harness()
        h.sink.responses = Array(repeating: .failure(URLError(.notConnectedToInternet)), count: 100)
        var told: [Bool] = []
        let c = h.core(hooks: { $0.consentChanged = { t, _ in told.append(t) } })
        c.start(background: false)
        c.setUser("alice", attributes: ["plan": "pro"])
        let before = c.sessionId
        c.event("kept", [:])
        await flush(c)
        #expect(c.exporter.queue.count > 0)
        c.setConsent(telemetry: false, replay: false)
        settle(c)
        #expect(files(h).isEmpty)
        #expect(c.sessionId == nil && c.userId == nil)
        let sent = h.sink.count
        c.event("after", [:])
        c.activity()
        c.setUser("bob", attributes: nil)
        c.setAttributes(["k": 1])
        await flush(c)
        #expect(h.sink.count == sent && files(h).isEmpty && c.userId == nil)

        h.sink.responses = []
        c.setConsent(telemetry: true, replay: true)
        await flush(c)
        let logs = h.sink.logs.filter { $0.s("session.id") != before }
        #expect(logs.map(\.name).contains("session.start"), "a new session")
        #expect(!logs.contains { $0.name == "after" || $0.s("user.id") != nil || $0.s("session.previous_id") != nil })
        #expect(told == [false, true])
    }

    /// Withdrawn while the previous run's files are being read: what they said is thrown away.
    @Test func WithdrawnDuringTheLaunchRead() async {
        let h = Harness()
        let c = h.core()
        let gate = DispatchSemaphore(value: 0)
        c.start(background: false) { gate.wait(); return NativeReport.parse(#"{"mechanism":"signal","timestamp_ms":1,"session_id":"old","signal":{"name":"SIGSEGV"}}"#) }
        c.setConsent(telemetry: false, replay: false)
        gate.signal()
        await flush(c)
        #expect(h.sink.count == 0 && files(h).isEmpty)
    }

    /// Withdrawn while the app's `beforeSend` has a record on another thread: it is not sent, not even
    /// after consent is given again.
    @Test func WithdrawnDuringBeforeSend() async {
        let h = Harness()
        let (entered, leave) = (DispatchSemaphore(value: 0), DispatchSemaphore(value: 0))
        let c = h.core { $0.beforeSend = { r in
            if r.name == "slow" { entered.signal(); leave.wait() }
            return r
        } }
        c.start(background: false)
        settle(c)
        let done = DispatchSemaphore(value: 0)
        Thread.detachNewThread { c.event("slow", [:]); done.signal() }
        await wait(entered)
        c.setConsent(telemetry: false, replay: false)
        settle(c)
        c.setConsent(telemetry: true, replay: true)
        leave.signal()
        await wait(done)
        c.event("fine", [:])
        await flush(c)
        #expect(h.sink.events("slow").isEmpty && h.sink.events("fine").count == 1)
    }

    /// An error in the moment the launch lets the waiting records go has the steps that waited in its trail.
    @Test func AnErrorDoesNotOvertakeWhatWaited() async throws {
        let h = Harness()
        let (read, entered, leave) = (DispatchSemaphore(value: 0), DispatchSemaphore(value: 0), DispatchSemaphore(value: 0))
        let c = h.core { $0.beforeSend = { r in
            if r.name == "navigation" { entered.signal(); leave.wait() }
            return r
        } }
        c.start(background: false) { read.wait(); return nil }
        c.trackScreen("Cart")
        let done = DispatchSemaphore(value: 0)
        // A thread of its own: `Core.io` is held until `leave`, and other tests hold the cooperative threads waiting for it.
        Thread.detachNewThread {
            entered.wait()
            _ = c.feedback(message: "slow", contact: nil, screenshot: false)
            c.event("after", [:])
            leave.signal()
            done.signal()
        }
        read.signal()
        await wait(done)
        await flush(c)
        let f = try #require(h.sink.events("feedback").first)
        let last = try JSONDecoder().decode([RecentEvent].self, from: Data(try #require(f.s("ouo.last_events")).utf8))
        #expect(last.last?.body == "/Cart", "\(last)")
        #expect(h.sink.events("after").count == 1 && h.sink.events("navigation").count == 1)
    }

    private func wait(_ s: DispatchSemaphore) async {
        await withCheckedContinuation { (k: CheckedContinuation<Void, Never>) in Thread.detachNewThread { s.wait(); k.resume() } }
    }

    /// Nil until the app has its answer: the previous run's replay waits for it. No is no, whatever comes first.
    @Test func ReplayConsentHasThreeStates() {
        let c = Harness().core { $0.consent.required = true }
        #expect(c.replayAllowed == nil)
        c.setConsent(telemetry: true, replay: nil)
        #expect(c.replayAllowed == nil)
        c.setConsent(telemetry: nil, replay: true)
        #expect(c.replayAllowed == true)
        c.setConsent(telemetry: false, replay: nil)
        #expect(c.replayAllowed == false)
        let d = Harness().core { $0.consent.required = true }
        d.setConsent(telemetry: nil, replay: false)
        #expect(d.replayAllowed == false)
    }

    @Test func BeforeSendChangesAndDrops() async throws {
        let h = Harness()
        let c = h.core {
            $0.beforeSend = { r in
                if r.name == "secret" { return nil }
                if r.name == "raises" { NSException(name: .genericException, reason: "app bug").raise() }
                r.attributes["seen"] = true
                r.attributes["session.id"] = "spoofed"
                r.attributes["event.name"] = "spoofed"
                r.attributes["pii"] = nil
                if !r.isSpan { r.body = "changed" }
                return r
            }
        }
        c.start(background: false)
        c.event("fine", ["pii": "x"])
        c.event("secret", [:])
        c.event("raises", [:])
        OuoSpan(core: c, name: "work", kind: .internal, attributes: ["pii": "x"], parent: nil, start: h.clock.now).end()
        await flush(c)
        #expect(h.sink.events("secret").isEmpty && h.sink.events("raises").isEmpty)
        let r = try #require(h.sink.events("fine").first)
        #expect(r.b("seen") == true && r.s("pii") == nil && r.body == "changed" && r.s("session.id") == c.sessionId)
        let s = try #require(h.sink.spans.first)
        #expect(s.b("seen") == true && s.s("pii") == nil && s.s("session.id") == c.sessionId)
        #expect(c.drops.total("log", DropReason.beforeSend) == 2)
        #expect(c.guardian.errorCount == 0, "the app's exception is not the SDK's error")
    }

    /// A `beforeSend` that records does not loop, and one that calls back does not deadlock.
    @Test func BeforeSendMayCallTheSDK() async {
        let h = Harness()
        nonisolated(unsafe) weak var core: Core?
        let c = h.core { $0.beforeSend = { r in core?.event("inner", [:]); _ = core?.sessionId; return r } }
        core = c
        c.start(background: false)
        c.event("outer", [:])
        await flush(c)
        #expect(h.sink.events("outer").count == 1 && h.sink.events("inner").isEmpty)
    }

    @Test func URLRules() {
        let s = URLSanitizer()
        #expect(s.clean("https://u:p@x.com/a?token=1&b=&flag&=3#frag") == "https://REDACTED:REDACTED@x.com/a?token=REDACTED&b=REDACTED&REDACTED&=REDACTED")
        #expect(s.clean("https://x.com/a@b") == "https://x.com/a@b")
        #expect(s.clean("/shop?q=1") == "/shop?q=REDACTED")
        #expect(URLSanitizer(queryAllow: ["page", "a b"]).clean("https://x/?page=2&a+b=1&c=3") == "https://x/?page=2&a+b=1&c=REDACTED")
        #expect(URLSanitizer(keepFragment: true).clean("https://x/#/route") == "https://x/#/route")
        #expect(URLSanitizer(keepFragment: true).clean("https://x/#token=1") == "https://x/#token=REDACTED")
        #expect(URLSanitizer(hook: { _ in "h" }).clean("https://x") == "h")
        #expect(s.cleanText("at https://x.com/a.js?v=secret:10:5 and (http://h:80) end") == "at https://x.com/a.js?v=REDACTED:10:5 and (http://h:80) end")
        #expect(s.cleanText("no url: here") == "no url: here")
        for odd in ["", "?", "#", "://", "@", "a://@", "%%%?%=%&&&", "https://é/ü?ß=ö"] { _ = s.clean(odd); _ = s.cleanText("x \(odd) y") }
    }

    @Test func ARaisingSanitizerKeepsNothingOfTheURL() async throws {
        let h = Harness()
        let c = h.core { $0.sanitizeUrl = { _ in NSException(name: .genericException, reason: "x").raise(); return "" } }
        c.start(background: false)
        c.recordException(type: "E", message: "GET https://x.com/secret failed", attrs: nil, stack: ([], []))
        await flush(c)
        #expect(h.sink.events("exception").first?.s("exception.message") == "REDACTED")
    }

    @Test func LimitsPerStringAndRecord() async throws {
        let h = Harness()
        let c = h.core()
        c.start(background: false)
        let big = String(repeating: "x", count: 30_000)
        c.recordException(type: "E", message: big, attrs: ["a": big], stack: ([], []))
        await flush(c)
        let e = try #require(h.sink.events("exception").first)
        #expect(e.s("exception.message")!.utf8.count <= Limits.string + 3)
        #expect(e.s("a")!.utf8.count <= Limits.string + 3)
        #expect(e.s("exception.stacktrace")!.utf8.count <= Limits.stack + 3)
        var a: Attributes = ["ouo.crash.images": .string(String(repeating: "i", count: 70_000)), "k": "v"]
        #expect(Limits.apply(&a) == ["ouo.crash.images"])
        #expect(a == ["k": "v"])
    }

    @Test func ReservedNamesAndBadValuesAreDropped() async throws {
        let h = Harness()
        let c = h.core()
        c.start(background: false)
        c.customEvent("ouo.mine", nil, body: nil)
        c.customEvent(" ", nil, body: nil)
        c.customEvent("checkout", ["session.id": "x", "ouo.sdk.x": 1, "event.name": "y", "n": Double.nan, "": 1, "ok": 2, "ouo.exception.fingerprint": "f"], body: "b")
        await flush(c)
        let e = try #require(h.sink.events("checkout").first)
        #expect(e.s("session.id") == c.sessionId && e.i("ok") == 2 && e.b("ouo.event.custom") == true && e.body == "b" && e.s("ouo.exception.fingerprint") == "f")
        #expect(c.drops.total("log", DropReason.reservedName) == 1)
        #expect(c.drops.total("attribute", DropReason.reservedName) == 3)
        #expect(c.drops.total("attribute", DropReason.invalid) == 2)
    }

    /// N94.
    @Test func UserAndSessionAttributes() async throws {
        let h = Harness()
        let c = h.core()
        c.start(background: false)
        c.setUser("alice", attributes: ["plan": "pro", "bad-key": 1, "1x": 1, "cohort": "user", "long": String(repeating: "é", count: 200)])
        c.setAttributes(["cohort": "app", "store": 12, "beta": true])
        c.event("one", [:])
        c.setUser("alice", attributes: nil)
        c.removeAttribute("store")
        c.event("two", [:])
        c.setUser("bob", attributes: nil)
        c.event("three", [:])
        c.clearUser()
        c.event("four", [:])
        let span = c.spanStart().attributes
        await flush(c)
        let one = try #require(h.sink.events("one").first)
        #expect(one.s("ouo.attr.plan") == "pro" && one.s("ouo.attr.cohort") == "app" && one.i("ouo.attr.store") == 12 && one.b("ouo.attr.beta") == true)
        #expect(one.s("ouo.attr.long")?.count == 128)
        #expect(!one.attrs.keys.contains { $0.contains("bad") || $0.contains("1x") })
        let two = try #require(h.sink.events("two").first)
        #expect(two.s("ouo.attr.plan") == "pro" && two.attrs["ouo.attr.store"] == nil, "nil keeps the same user's")
        let three = try #require(h.sink.events("three").first)
        #expect(three.s("user.id") == "bob" && three.attrs["ouo.attr.plan"] == nil && three.s("ouo.attr.cohort") == "app")
        #expect(h.sink.events("four").first?.s("user.id") == nil)
        #expect(span["ouo.attr.cohort"] == "app")

        // At most 20 keys, the user's and the app's together. The user's persist, the app's do not.
        c.setUser("carol", attributes: Dictionary(uniqueKeysWithValues: (0..<15).map { ("u\($0)", $0) }))
        c.setAttributes(Dictionary(uniqueKeysWithValues: (0..<15).map { ("a\($0)", $0) }))
        c.event("five", [:])
        await flush(c)
        #expect(h.sink.events("five").first?.attrs.keys.filter { $0.hasPrefix("ouo.attr.") }.count == 20)
        let next = Harness(dir: h.dir, clock: h.clock)
        let c2 = next.core()
        c2.start(background: false)
        c2.event("six", [:])
        await flush(c2)
        let six = try #require(next.sink.events("six").first)
        #expect(six.s("user.id") == "carol" && six.i("ouo.attr.u3") == 3 && six.attrs["ouo.attr.a3"] == nil)
    }

    @Test func GlobalAttributesReplaceAndLose() async throws {
        let h = Harness()
        let c = h.core()
        c.start(background: false)
        c.setGlobalAttributes(["a": 1, "b": 1, "session.id": "x"])
        c.setGlobalAttributes(["b": 2])
        c.event("e", ["b": 3])
        c.event("f", [:])
        await flush(c)
        #expect(h.sink.events("e").first?.i("b") == 3)
        let f = try #require(h.sink.events("f").first)
        #expect(f.i("b") == 2 && f.attrs["a"] == nil && f.s("session.id") == c.sessionId)
    }
}
