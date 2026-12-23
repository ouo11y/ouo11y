import DatadogCore
import DatadogCrashReporting
import DatadogLogs
@_spi(Experimental) import DatadogRUM
import DatadogSessionReplay
import DatadogTrace
import SwiftUI
import UIKit

/// Launch arguments, read through UserDefaults: -host (the intake), -api (the shop's backend), -privacy (mask-all | allow).
enum Launch {
    static let host = UserDefaults.standard.string(forKey: "host") ?? "http://127.0.0.1:4700"
    static let api = UserDefaults.standard.string(forKey: "api") ?? "http://127.0.0.1:4790"
    static let allow = UserDefaults.standard.string(forKey: "privacy") == "allow"

    static func intake(_ path: String) -> URL { URL(string: host + path)! }
}

let rum = RUMMonitor.shared()
let logger = Logger.create(with: Logger.Configuration(name: "shop", networkInfoEnabled: true))

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_: UIApplication, didFinishLaunchingWithOptions _: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        Datadog.initialize(
            with: Datadog.Configuration(
                clientToken: "pub00000000000000000000000000000000", env: "test", service: "teashop-ios",
                batchSize: .small, uploadFrequency: .frequent, backgroundTasksEnabled: true
            ),
            trackingConsent: .granted
        )
        CrashReporting.enable()
        RUM.enable(with: RUM.Configuration(
            applicationID: "00000000-0000-4000-8000-000000000001",
            uiKitViewsPredicate: DefaultUIKitRUMViewsPredicate(),
            uiKitActionsPredicate: DefaultUIKitRUMActionsPredicate(),
            swiftUIViewsPredicate: DefaultSwiftUIRUMViewsPredicate(),
            swiftUIActionsPredicate: DefaultSwiftUIRUMActionsPredicate(isLegacyDetectionEnabled: true),
            urlSessionTracking: .init(firstPartyHostsTracing: .trace(hosts: ["127.0.0.1"], sampleRate: 100)),
            appHangThreshold: 0.25,
            trackWatchdogTerminations: true, // never reported on a simulator
            customEndpoint: Launch.intake("/api/v2/rum"),
            telemetrySampleRate: 100
        ))
        Logs.enable(with: Logs.Configuration(customEndpoint: Launch.intake("/api/v2/logs")))
        Trace.enable(with: Trace.Configuration(customEndpoint: Launch.intake("/api/v2/spans")))
        SessionReplay.enable(with: SessionReplay.Configuration(
            textAndInputPrivacyLevel: Launch.allow ? .maskSensitiveInputs : .maskAll,
            imagePrivacyLevel: Launch.allow ? .maskNone : .maskAll,
            touchPrivacyLevel: Launch.allow ? .show : .hide,
            customEndpoint: Launch.intake("/api/v2/replay"),
            featureFlags: [.swiftui: true]
        ))
        return true
    }
}

/// Apps built with the iOS 27 SDK must use scenes.
final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo _: UISceneSession, options _: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UINavigationController(rootViewController: HomeViewController())
        window.makeKeyAndVisible()
        self.window = window
    }
}

/// A scrolling column of controls.
class StackViewController: UIViewController, UIScrollViewDelegate {
    let stack = UIStackView()

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        stack.axis = .vertical
        stack.spacing = 12
        stack.translatesAutoresizingMaskIntoConstraints = false
        let scroll = UIScrollView(frame: view.bounds)
        scroll.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        scroll.delegate = self // the SDK sees scrolls and swipes only of scroll views that have a delegate
        view.addSubview(scroll)
        scroll.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor, constant: 16),
            stack.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor, constant: -16),
            stack.leadingAnchor.constraint(equalTo: scroll.frameLayoutGuide.leadingAnchor, constant: 16),
            stack.trailingAnchor.constraint(equalTo: scroll.frameLayoutGuide.trailingAnchor, constant: -16),
        ])
    }

    func push(_ screen: UIViewController) { navigationController?.pushViewController(screen, animated: true) }

    func button(_ title: String, _ action: @escaping () -> Void) {
        let button = UIButton(type: .system, primaryAction: UIAction(title: title) { _ in action() })
        button.accessibilityIdentifier = title
        stack.addArrangedSubview(button)
    }

    @discardableResult
    func label(_ text: String) -> UILabel {
        let label = UILabel()
        label.text = text
        stack.addArrangedSubview(label)
        return label
    }
}

final class HomeViewController: StackViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        title = "Tea shop"
        label("Tea of the day: Sencha")
        let photo = UIGraphicsImageRenderer(size: CGSize(width: 120, height: 60)).image { context in
            UIColor.systemGreen.setFill()
            context.cgContext.fillEllipse(in: CGRect(x: 0, y: 0, width: 120, height: 60))
        }
        for image in [UIImage(systemName: "leaf.fill"), photo] {
            let view = UIImageView(image: image)
            view.contentMode = .scaleAspectFit
            stack.addArrangedSubview(view)
        }
        button("Open product") { [weak self] in self?.push(ProductViewController()) }
        button("Open checkout") { [weak self] in self?.push(CheckoutViewController()) }
        button("Open offers") { [weak self] in self?.push(UIHostingController(rootView: OffersView())) }
        button("Log out") {
            rum.stopSession()
            Datadog.clearUserInfo()
        }
        button("Sort teas") { Thread.sleep(forTimeInterval: 1.5) } // a hang the app recovers from
        button("Freeze") { // one it does not: the app is killed while it hangs, as the watchdog would do
            DispatchQueue.global().asyncAfter(deadline: .now() + 5) { kill(getpid(), SIGKILL) }
            DispatchQueue.main.asyncAfter(deadline: .now() + 1) { Thread.sleep(forTimeInterval: 600) }
        }
        button("Crash") {
            let prices: [Int] = []
            _ = prices[prices.count + 3]
        }
        button("Crash NSException") {
            NSException(name: .invalidArgumentException, reason: "cart is closed", userInfo: nil).raise()
        }
    }
}

final class ProductViewController: StackViewController {
    private lazy var cart = label("Cart (0)")

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "Green tea"
        cart.numberOfLines = 1
        button("Add to cart") { [weak self] in
            rum.addAction(type: .custom, name: "product_added", attributes: [
                "sku": "TEA-001", "price": 12.5, "quantity": 2, "gift": false, "tags": ["tea", "green"], "shipping": ["method": "standard"],
            ])
            self?.cart.text = "Cart (2)"
        }
        button("Zoom") {}
        button("Refresh stock") {
            let get = { (url: String) in URLSession.shared.dataTask(with: URL(string: url)!) { _, _, _ in }.resume() }
            get(Launch.api + "/stock?sku=TEA-001")
            get(Launch.api + "/orders")
            get("http://127.0.0.1:1/closed")
            rum.addTiming(name: "stock_requested")
            rum.addViewLoadingTime(overwrite: false)
        }
        button("Check stock") {
            logger.info("stock checked", attributes: ["sku": "TEA-001", "left": 3])
            logger.warn("stock is low", attributes: ["sku": "TEA-001"])
            logger.error("stock service is down", error: CartError(id: "cart-42"), attributes: ["sku": "TEA-001"])
        }
        for n in 1 ... 40 { label("Review \(n): a fine tea") }
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated) // starts the RUM view, which the flag belongs to
        rum.addFeatureFlagEvaluation(name: "new-product-page", value: true)
    }
}

/// A Swift error keeps nothing but its description in the SDK; an NSError keeps its cause.
struct CartError: Error { let id: String }

let cartError = NSError(domain: "TeaShop.Cart", code: 42, userInfo: [
    NSLocalizedDescriptionKey: "cart-42 is unreadable",
    NSUnderlyingErrorKey: NSError(domain: NSCocoaErrorDomain, code: NSFileReadCorruptFileError),
])

final class CheckoutViewController: StackViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        title = "Checkout"
        let name = UITextField()
        name.placeholder = "Name"
        name.borderStyle = .roundedRect
        name.autocorrectionType = .no
        name.accessibilityIdentifier = "Name"
        stack.addArrangedSubview(name)
        let gift = UISwitch()
        gift.accessibilityIdentifier = "Gift"
        stack.addArrangedSubview(gift)
        let size = UISegmentedControl(items: ["Small", "Large"])
        size.selectedSegmentIndex = 0
        stack.addArrangedSubview(size)
        button("Log in") {
            Datadog.setUserInfo(id: "user-1001", name: "Ada Example", email: "ada@example.com", extraInfo: ["plan": "gold"])
        }
        button("Restore cart") { rum.addError(error: cartError, source: .source, attributes: ["cart_id": "cart-42"]) }
        button("Place order") {
            rum.startOperation(name: "checkout", operationKey: "order-7", attributes: ["total": 25])
            let order = Tracer.shared().startSpan(operationName: "place_order", tags: ["order_id": "order-7"])
            let charge = Tracer.shared().startSpan(operationName: "charge_card", childOf: order.context)
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) {
                charge.finish()
                order.finish()
                rum.succeedOperation(name: "checkout", operationKey: "order-7")
            }
        }
        button("Done") { name.resignFirstResponder() }
    }
}

struct OffersView: View {
    @State private var saved = false
    var body: some View {
        VStack(spacing: 16) {
            Text("Two for one on oolong")
            Button(saved ? "Saved" : "Save offer") { saved = true }
        }
        .navigationTitle("Offers")
    }
}
