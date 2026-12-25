// An app in Swift 6 language mode, compiled by `test.sh --swift6` (not run): the calls below must compile
// from a main-actor class with complete concurrency checking. The package itself is built in Swift 5 mode.
import Foundation
import OuoSDK

@MainActor final class CheckoutModel {
    private(set) var total = 0

    func start() {
        let config = OuoConfig(endpoint: "http://localhost:4318", projectId: "demo", projectToken: "t", serviceName: "shop")
        config.replay.enabled = true
        Ouo.start(config)
        Ouo.setConsent(telemetry: true, replay: false)
    }

    func pay() async throws {
        total = await Ouo.withSpan("load") { _ in await price() }
        try await Ouo.withSpan("pay", attributes: ["total": total]) { span in
            total += 1
            span.setAttribute("paid", value: true)
            try await Task.sleep(nanoseconds: 1)
        }
        total = Ouo.withSpan("sum") { _ in total + 1 }
        Ouo.recordEvent("paid", attributes: ["total": total])
        Ouo.flush()
    }

    private func price() async -> Int { 42 }
}

actor Worker {
    private var done = 0
    func work() async { await Ouo.withSpan("work") { _ in await Task.yield(); done += 1 } }
}
