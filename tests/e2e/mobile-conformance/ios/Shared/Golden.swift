import OuoSDK
import UIKit
import WebKit

/// What both golden apps do (../../README.md): the SDK's config for a launch and the scenario's steps.
/// Launch arguments: `-scenario <name> -run <id> -proxy <url> -token <token>`, `-relaunch YES`,
/// `-reset YES` (delete the app's data first), `-out <dir>` (where to write `crash_at_<scenario>`).
enum Golden {
    static let args = UserDefaults.standard
    static let scenario = args.string(forKey: "scenario") ?? "journey"
    static let relaunch = args.bool(forKey: "relaunch")
    static let proxy = args.string(forKey: "proxy") ?? "http://localhost:18328"

    static func start() {
        if args.bool(forKey: "reset") { reset() }
        let c = OuoConfig(endpoint: proxy, projectId: "demo", projectToken: args.string(forKey: "token") ?? "", serviceName: "conformance-ios-\(args.string(forKey: "run") ?? "local")")
        c.serviceVersion = scenario
        c.environment = "conformance"
        c.userId = "golden-user"
        c.session.backgroundTimeout = 60
        c.replay.enabled = true
        c.replay.cadence = "session"
        c.tracing.propagateTo = ["\(proxy)/api"]
        c.debug = args.bool(forKey: "debug")
        Ouo.start(c)
        if !relaunch { play() }
    }

    /// Everything the SDK and the app kept: a fresh install.
    private static func reset() {
        let fm = FileManager.default
        for d in [FileManager.SearchPathDirectory.applicationSupportDirectory, .cachesDirectory, .documentDirectory] {
            for url in fm.urls(for: d, in: .userDomainMask) { try? fm.removeItem(at: url.appendingPathComponent("ouo")) }
        }
    }

    private static func after(_ s: Double, _ body: @escaping () -> Void) { DispatchQueue.main.asyncAfter(deadline: .now() + s, execute: body) }

    /// Set by the app: shows Cart without a touch.
    static var showCart: () -> Void = {}

    private static func play() {
        switch scenario {
        case "crash": break // `homeShown`: with nothing on screen yet there is no replay to look for.
        case "early-crash": after(0.2, crash)
        case "hang":
            after(0.5) { showCart() }
            after(2.5) { Thread.sleep(forTimeInterval: 3) }
        case "kill": after(0.5) { showCart() }
        case "offline": after(3) { Ouo.recordEvent("offline-step") }
        case "reject":
            after(3) { Ouo.recordEvent("reject-warmup") }
            after(8) { Ouo.recordEvent("reject-step") }
        default: break
        }
    }

    private static func crash() {
        if let out = args.string(forKey: "out") {
            try? "\(Int64(Date().timeIntervalSince1970 * 1000))".write(toFile: "\(out)/crash_at_\(scenario)", atomically: false, encoding: .utf8)
        }
        // A bad access, not a Swift trap: what a use after free looks like.
        UnsafeMutablePointer<Int>(bitPattern: 0x10)!.pointee = 1
    }

    static func homeShown() {
        after(0.3) { Ouo.reportFullyDisplayed() }
        if scenario == "crash", !relaunch { after(2.5, crash) }
    }

    struct GoldenError: LocalizedError, CustomStringConvertible {
        var description: String { "golden handled error" }
        var errorDescription: String? { description }
    }

    /// The tap on `finish`.
    static func finish() {
        Task { @MainActor in
            Ouo.recordException(GoldenError())
            await Ouo.withSpan("golden.checkout") { _ in
                Ouo.log(.info, "golden log line")
                await get("/api/cart")
            }
            await get("/api/status/500?golden=secret")
            // The answer's record is made on the session's queue: the feedback comes after it.
            try? await Task.sleep(nanoseconds: 300_000_000)
            Ouo.feedback("golden feedback", contact: "qa@example.invalid", screenshot: true)
        }
    }

    private static func get(_ path: String) async { _ = try? await URLSession.shared.data(from: URL(string: proxy + path)!) }

    static let image = UIImage(systemName: "photo")!
    static let html = "<body style='background:#0a0'><h1>Web content</h1></body>"
}

/// 48 x 48 points, another colour every 500 ms in one step.
final class PulseView: UIView {
    private var timer: Timer?
    /// Five colours: with two, frames a second apart can all show the same one, and a still screen sends none.
    private static let colors: [UIColor] = [.systemRed, .systemBlue, .systemGreen, .systemOrange, .systemPurple]
    private var step = 0

    override var intrinsicContentSize: CGSize { CGSize(width: 48, height: 48) }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        timer?.invalidate()
        guard window != nil else { return }
        backgroundColor = Self.colors[step]
        timer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in
            guard let self else { return }
            self.step = (self.step + 1) % Self.colors.count
            self.backgroundColor = Self.colors[self.step]
        }
    }
}
