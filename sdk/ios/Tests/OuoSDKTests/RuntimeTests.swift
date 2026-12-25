import Foundation
import Testing
@testable import OuoReplayCore
@testable import OuoSDK

/// Anything that uses the process-wide SDK runs in here, one at a time.
@Suite(.serialized) struct ProcessWide {
    /// `Ouo` and its one `Runtime`: starting, stopping, and faults at every seam.
    @Suite(.serialized) struct RuntimeTests {
        /// Not the crash handlers: they are the process's, and `OuoCrashTests` has them.
        private func start(_ h: Harness, _ configure: (OuoConfig) -> Void = { _ in }) -> Bool {
            var hooks = Core.Hooks()
            hooks.transport = h.sink
            return Runtime.start(Settings(Harness.config { $0.errors.nativeCrashes = false; $0.errors.hangs = false; configure($0) })!, directory: h.dir, hooks: hooks)
        }

        private func shutdown() async { await withCheckedContinuation { (k: CheckedContinuation<Void, Never>) in Ouo.shutdown { k.resume() } } }
        private func flush() async { await withCheckedContinuation { (k: CheckedContinuation<Void, Never>) in Ouo.flush { k.resume() } } }

        @Test func StartTwiceAndAgainAfterShutdown() async {
            let h = Harness()
            #expect(start(h))
            #expect(!start(Harness()), "one at a time")
            #expect(Ouo.isRunning && Ouo.sessionId != nil)
            let first = Ouo.sessionId
            Ouo.recordEvent("one")
            await shutdown()
            #expect(!Ouo.isRunning && Ouo.sessionId == nil)
            Ouo.recordEvent("between")
            #expect(start(h))
            Ouo.recordEvent("two")
            await flush()
            #expect(Ouo.sessionId != first)
            await shutdown()
            #expect(h.sink.events("one").count == 1 && h.sink.events("two").count == 1 && h.sink.events("between").isEmpty)
            #expect(h.sink.events("session.end").count == 2)
        }

        /// A start while the shutdown still sends: nothing is sent twice, nothing is lost.
        @Test func StartDuringAShutdown() async {
            let h = Harness()
            for i in 0..<5 {
                #expect(start(h))
                Ouo.recordEvent("e", attributes: ["i": i])
                Ouo.shutdown()
            }
            #expect(start(h))
            await flush()
            await shutdown()
            #expect(h.sink.events("e").compactMap { $0.i("i") }.sorted() == [0, 1, 2, 3, 4])
            let starts = h.sink.events("session.start").compactMap { $0.s("session.id") }
            #expect(starts.count == 6 && Set(starts).count == 6)
            #expect(h.sink.events("session.end").count == 6)
        }

        @Test func StartsFromManyThreadsMakeOne() async {
            let h = Harness()
            let lock = NSLock()
            nonisolated(unsafe) var won = 0
            DispatchQueue.concurrentPerform(iterations: 64) { _ in if start(h) { lock.withLock { won += 1 } } }
            #expect(won == 1)
            await flush()
            #expect(h.sink.events("session.start").count == 1)
            await shutdown()
        }

        /// The whole API from many threads while it starts and stops: no deadlock, no crash.
        @Test func TheAPIDuringStartsAndStops() async {
            let h = Harness()
            await withTaskGroup(of: Void.self) { g in
                for t in 0..<8 {
                    g.addTask {
                        for i in 0..<60 {
                            switch (i + t) % 12 {
                            case 0: _ = self.start(h)
                            case 1: Ouo.shutdown()
                            case 2: Ouo.setUser("u\(i)", attributes: ["a": i])
                            case 3: Ouo.trackNavigation("S\(i)")
                            case 4: Ouo.withSpan("s") { _ in Ouo.log(.info, "in") }
                            case 5: Ouo.recordException(URLError(.badURL))
                            case 6: Ouo.setConsent(telemetry: i % 3 != 0, replay: true)
                            case 7: Ouo.feedback("f", screenshot: true)
                            case 8: Ouo.flush()
                            case 9: Ouo.restartSession()
                            case 10: _ = Ouo.sessionAttributes
                            default: Ouo.trackTap("t")
                            }
                        }
                    }
                }
            }
            await shutdown()
            #expect(!Ouo.isRunning)
        }

        @Test func DisabledTouchesNothing() {
            let c = Harness.config { $0.enabled = false }
            #expect(!Ouo.start(c) && !Ouo.isRunning)
        }

        /// ERR-1: an exception at every seam of the SDK, all of them at once and one by one: the app's
        /// own calls return what they should, and nothing escapes.
        @Test func FaultsAtEverySeamNeverReachTheApp() async throws {
            nonisolated(unsafe) var seen = Set<String>()
            let lock = NSLock()
            func use() async {
                Ouo.setUser("u", attributes: ["a": 1])
                Ouo.setAttributes(["b": 1])
                Ouo.trackNavigation("Home")
                Ouo.trackTap("t")
                Ouo.log(.info, "m")
                Ouo.recordEvent("e")
                Ouo.recordException(URLError(.badURL))
                Ouo.reportFullyDisplayed()
                Ouo.setConsent(telemetry: true, replay: true)
                _ = Ouo.sessionId
                _ = Ouo.feedback("f", screenshot: true)
                Ouo.replay.pause()
                Ouo.replay.resume()
                Ouo.replay.capture()
                #expect(Ouo.withSpan("w") { s in s.setAttribute("k", value: 1); return 42 } == 42)
                #expect(throws: URLError.self) { try Ouo.withSpan("w") { _ in throw URLError(.timedOut) } }
                let config = URLSessionConfiguration.ephemeral
                config.protocolClasses = [StubProtocol.self]
                let answer = try? await URLSession(configuration: config).data(from: URL(string: "https://api.example.com/ok")!)
                #expect(answer?.0 == Data("ok".utf8), "the app's request is untouched")
                await flush()
            }
            // What seams there are.
            Guard.inject = { s in lock.withLock { _ = seen.insert(s) } }
            #expect(start(Harness(), { $0.replay.enabled = true }))
            await use()
            await shutdown()
            let seams = lock.withLock { seen }
            #expect(seams.isSuperset(of: ["start", "locked", "network", "span", "open", "recordEvent", "feedback", "replay"]))

            for seam in seams.sorted() {
                Guard.inject = { s in if s == seam { NSException(name: .genericException, reason: "injected").raise() } }
                _ = start(Harness(), { $0.replay.enabled = true })
                await use()
                Guard.inject = nil
                await shutdown()
                Runtime.resetForTests()
            }
            Guard.inject = { _ in NSException(name: .genericException, reason: "injected").raise() }
            _ = start(Harness())
            await use()
            await use()
            #expect(!Ouo.isRunning, "turned itself off")
            #expect(!start(Harness()), "and stays off in this process")
            Guard.inject = nil
            Runtime.resetForTests()
            #expect(start(Harness()))
            await shutdown()
        }

        /// A hundred starts and stops: no thread and no file descriptor stays.
        @Test func AHundredStartsLeaveNothingBehind() async {
            func threads() -> Int {
                var list: thread_act_array_t?
                var n: mach_msg_type_number_t = 0
                guard task_threads(mach_task_self_, &list, &n) == KERN_SUCCESS, let list else { return 0 }
                for i in 0..<Int(n) { mach_port_deallocate(mach_task_self_, list[i]) }
                vm_deallocate(mach_task_self_, vm_address_t(UInt(bitPattern: list)), vm_size_t(Int(n) * MemoryLayout<thread_t>.stride))
                return Int(n)
            }
            func descriptors() -> Int { (0..<Int32(getdtablesize())).filter { fcntl($0, F_GETFD) != -1 }.count }
            let h = Harness()
            weak var last: Runtime?
            #expect(start(h))
            await shutdown()
            let (t, d) = (threads(), descriptors())
            for _ in 0..<100 {
                #expect(start(h))
                last = Runtime.current
                Ouo.recordEvent("e")
                await shutdown()
            }
            for _ in 0..<100 where last != nil { try? await Task.sleep(nanoseconds: 20_000_000) }
            #expect(last == nil, "the last one is gone")
            #expect(threads() <= t + 8, "dispatch's own threads come and go")
            #expect(descriptors() <= d + 3)
        }

        /// Spans follow `async` code across threads, and a remote parent.
        @Test func AsyncSpansAndRemoteParents() async throws {
            let h = Harness()
            #expect(start(h))
            await Ouo.withSpan("outer") { outer in
                await Task.detached { Ouo.startSpan("elsewhere").end() }.value
                await Task { await Task.yield(); Ouo.startSpan("inner").end(); Ouo.log(.info, "line") }.value
                #expect(outer.traceparent.hasSuffix("-01"))
            }
            let remote = "00-0123456789abcdef0123456789abcdef-0123456789abcdef-01"
            Ouo.startSpan("remote", traceparent: remote).end()
            await flush()
            let spans = h.sink.spans
            let outer = try #require(spans.first { $0.name == "outer" })
            #expect(spans.first { $0.name == "inner" }?.parentSpanId == outer.spanId)
            #expect(spans.first { $0.name == "elsewhere" }?.parentSpanId == nil)
            #expect(h.sink.events("log").first?.spanId == outer.spanId)
            #expect(spans.first { $0.name == "remote" }?.traceId == "0123456789abcdef0123456789abcdef")
            await shutdown()
        }
    }
}
