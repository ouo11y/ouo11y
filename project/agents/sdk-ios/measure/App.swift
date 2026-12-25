// The overhead app: one UIKit and SwiftUI app compiled without the SDK, and with it (-D OUO).
// The app and its journey are those of project/agents/sdk-state/measure/ios, so the numbers compare.
//   STEP5_REPLAY=1   replay on       STEP5_ACTION   "init" or "journey"
//   STEP5_SINK       base URL of capture.py
// Writes Documents/step5.jsonl: the start time, the journey's steps, and at its end the main thread's
// CPU time, its longest stalls and the time each replay capture held it.
#if OUO
import OuoReplay
import OuoSDK
#endif
import SwiftUI
import UIKit

enum Bench {
    static let env = ProcessInfo.processInfo.environment
    static let replay = env["STEP5_REPLAY"] == "1"
    static let sink = env["STEP5_SINK"] ?? "http://127.0.0.1:47100"
    static func port(_ offset: Int) -> String {
        let u = URL(string: sink)!
        return "\(u.scheme!)://\(u.host!):\(u.port! + offset)"
    }
    // capture.py ports: +0 backend (the app's own API calls), +1 ouo OTLP, +2 ouo replay, +3 Sentry
    static var backend: String { port(0) }

    static func note(_ kind: String, _ extra: [String: Any] = [:]) {
        var o: [String: Any] = ["ts": Date().timeIntervalSince1970 * 1000, "kind": kind]
        o.merge(extra) { a, _ in a }
        guard let data = try? JSONSerialization.data(withJSONObject: o) else { return }
        let url = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("step5.jsonl")
        let line = data + Data("\n".utf8)
        if let h = try? FileHandle(forWritingTo: url) {
            h.seekToEndOfFile(); h.write(line); try? h.close()
        } else {
            try? line.write(to: url)
        }
    }

    /// CPU time of the main thread since the process started (ms).
    static func mainThreadCPU() -> Double {
        var info = thread_basic_info()
        var n = mach_msg_type_number_t(MemoryLayout<thread_basic_info>.size / MemoryLayout<natural_t>.size)
        let me = mach_thread_self()
        defer { mach_port_deallocate(mach_task_self_, me) }
        _ = withUnsafeMutablePointer(to: &info) { $0.withMemoryRebound(to: integer_t.self, capacity: Int(n)) { thread_info(me, thread_flavor_t(THREAD_BASIC_INFO), $0, &n) } }
        return Double(info.user_time.seconds + info.system_time.seconds) * 1000 + Double(info.user_time.microseconds + info.system_time.microseconds) / 1000
    }

    /// Gaps between main run loop turns over 25 ms, during the journey (ms).
    static var stalls: [Double] = []
    static var link: CADisplayLink?
    static var lastTurn = 0.0
    @objc final class Turn: NSObject {
        @objc func tick(_ l: CADisplayLink) {
            let now = CACurrentMediaTime()
            if lastTurn > 0, now - lastTurn > 0.025 { stalls.append((now - lastTurn) * 1000) }
            lastTurn = now
        }
    }
    static let turn = Turn()

    static func summary() {
        var o: [String: Any] = ["main_cpu_ms": mainThreadCPU(), "stalls": stalls]
        #if OUO
        let s = OuoReplay.captureStats.snapshot()
        o["captures"] = s.count
        o["capture_ms"] = s.samples
        #endif
        note("journey-end", o)
    }

    /// Starts the SDK of this build on the main thread; returns the time spent in the call (ms).
    static func startSDK() -> Double? {
        #if OUO
        let config = OuoConfig(endpoint: port(1), projectId: "demo", projectToken: "pt_dev_demo_0000000000000000", serviceName: "bench")
        config.environment = "bench"
        config.tracing.propagateTo = [backend]
        config.replay.enabled = replay
        let t0 = DispatchTime.now().uptimeNanoseconds
        Ouo.start(config)
        return Double(DispatchTime.now().uptimeNanoseconds - t0) / 1e6
        #else
        return nil
        #endif
    }

    static func captureError(_ e: Error) {
        #if OUO
        Ouo.recordException(e)
        #endif
    }

    static func request(_ path: String) {
        URLSession.shared.dataTask(with: URL(string: backend + path)!) { _, r, _ in
            note("request", ["path": path, "status": (r as? HTTPURLResponse)?.statusCode ?? 0])
        }.resume()
    }

    /// The soak: a screen, a request and a call of each kind about twice a second, until killed (soak.py).
    static func soak(_ nav: UINavigationController, _ i: Int) {
        if i % 3 == 2 { nav.popToRootViewController(animated: true) } else { nav.pushViewController(i % 3 == 0 ? Products.controller() : CartViewController(), animated: true) }
        request("/api/soak/\(i % 50)")
        #if OUO
        Ouo.setUser("user-\(i % 5)", attributes: ["plan": "p\(i % 3)"])
        Ouo.log(.info, "soak \(i)", attributes: ["i": i])
        Ouo.recordEvent("soak", attributes: ["i": i])
        Ouo.withSpan("soak") { $0.setAttribute("i", value: i) }
        if i % 20 == 0 { captureError(NSError(domain: "Soak", code: i % 7)) }
        if i % 60 == 30 { _ = Ouo.feedback("soak \(i)", screenshot: true) }
        if i % 100 == 50 { Ouo.replay.pause() }
        if i % 100 == 60 { Ouo.replay.resume() }
        #endif
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { soak(nav, i + 1) }
    }

    /// The journey, from launch: 20 s idle, then 60 s of screens and requests, then idle until killed.
    /// Every 6 s: push Products (+ GET /api/products), +2 s push Cart (+ GET /api/cart),
    /// +4 s POST /api/checkout and pop to root. One handled error at the first cycle.
    static func run(_ nav: UINavigationController) {
        if env["STEP5_ACTION"] == "soak" { return soak(nav, 0) }
        guard env["STEP5_ACTION"] == "journey" else { return }
        let start = 20.0
        DispatchQueue.main.asyncAfter(deadline: .now() + start) {
            note("journey-start", ["main_cpu_ms": mainThreadCPU()])
            link = CADisplayLink(target: turn, selector: #selector(Turn.tick(_:)))
            link?.add(to: .main, forMode: .common)
        }
        for i in 0..<10 {
            let t = start + Double(i) * 6
            DispatchQueue.main.asyncAfter(deadline: .now() + t) {
                nav.pushViewController(Products.controller(), animated: true)
                request("/api/products")
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + t + 2) {
                nav.pushViewController(CartViewController(), animated: true)
                request("/api/cart")
                if i == 0 {
                    captureError(NSError(domain: "Bench", code: 7, userInfo: [NSLocalizedDescriptionKey: "handled error"]))
                }
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + t + 4) {
                var r = URLRequest(url: URL(string: backend + "/api/checkout")!)
                r.httpMethod = "POST"
                r.httpBody = Data(#"{"items":3}"#.utf8)
                URLSession.shared.dataTask(with: r) { _, _, _ in note("request", ["path": "/api/checkout"]) }.resume()
                nav.popToRootViewController(animated: true)
            }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + start + 60) { summary() }
    }
}

final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        let ms = Bench.startSDK()
        Bench.note("init", ["initMs": ms ?? 0, "sdk": ms != nil, "replay": Bench.replay])
        return true
    }

    func application(_ application: UIApplication, configurationForConnecting session: UISceneSession, options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let c = UISceneConfiguration(name: nil, sessionRole: session.role)
        c.delegateClass = SceneDelegate.self
        return c
    }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let nav = UINavigationController(rootViewController: HomeViewController())
        let w = UIWindow(windowScene: scene)
        w.rootViewController = nav
        w.makeKeyAndVisible()
        window = w
        Bench.run(nav)
    }
}

final class HomeViewController: UIViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        title = "Home"
        view.backgroundColor = .systemBackground
        let label = UILabel()
        label.text = "Hello, Ada Lovelace"
        let open = UIButton(type: .system)
        open.setTitle("Products", for: .normal)
        open.addAction(UIAction { [weak self] _ in self?.navigationController?.pushViewController(Products.controller(), animated: true) }, for: .touchUpInside)
        let stack = UIStackView(arrangedSubviews: [label, open])
        stack.axis = .vertical
        stack.spacing = 24
        stack.frame = CGRect(x: 24, y: 160, width: 320, height: 120)
        view.addSubview(stack)
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        Bench.note("home")
    }
}

struct Products: View {
    static func controller() -> UIViewController {
        let host = UIHostingController(rootView: Products())
        host.title = "Products"
        return host
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("Espresso cup, 4.50").font(.title3)
            Text("Card ending 4242")
            Text("Total 4.50")
            Image(systemName: "cup.and.saucer.fill").font(.largeTitle)
            Button("Add to cart") {}
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

final class CartViewController: UIViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        title = "Cart"
        view.backgroundColor = .systemBackground
        let promo = UITextField(frame: CGRect(x: 24, y: 140, width: 320, height: 40))
        promo.placeholder = "Promo code"
        promo.text = "SECRET-42"
        promo.borderStyle = .roundedRect
        let list = UIScrollView(frame: CGRect(x: 24, y: 200, width: 320, height: 80))
        list.contentSize = CGSize(width: 960, height: 80)
        for i in 0..<3 {
            let item = UILabel(frame: CGRect(x: CGFloat(i) * 320 + 8, y: 20, width: 300, height: 40))
            item.text = "Item \(i + 1)"
            list.addSubview(item)
        }
        let checkout = UIButton(type: .system)
        checkout.setTitle("Checkout", for: .normal)
        checkout.frame = CGRect(x: 24, y: 300, width: 320, height: 44)
        [promo, list, checkout].forEach(view.addSubview)
    }
}

UIApplicationMain(CommandLine.argc, CommandLine.unsafeArgv, nil, NSStringFromClass(AppDelegate.self))
