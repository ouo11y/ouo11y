import PostHog
import SwiftUI
import UIKit

/// Launch arguments, read through UserDefaults: -host, -replay (wireframe | screenshot | off), -mask (YES | NO).
enum Launch {
    static let host = UserDefaults.standard.string(forKey: "host") ?? "http://127.0.0.1:4700"
    static let replay = UserDefaults.standard.string(forKey: "replay") ?? "screenshot"
    static let mask = UserDefaults.standard.object(forKey: "mask") == nil || UserDefaults.standard.bool(forKey: "mask")
}

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_: UIApplication, didFinishLaunchingWithOptions _: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        let config = PostHogConfig(projectToken: "phc_goldenfixturetoken000000000000000000000000000", host: Launch.host)
        config.debug = true
        config.flushIntervalSeconds = 5 // default 30: the journey is short
        config.captureElementInteractions = true
        config.errorTrackingConfig.autoCapture = true
        config.sessionReplay = Launch.replay != "off"
        config.sessionReplayConfig.maskAllTextInputs = Launch.mask
        config.sessionReplayConfig.maskAllImages = Launch.mask
        config.sessionReplayConfig.captureLogs = true
        #if POSTHOG_3
            config.sessionReplayConfig.screenshotMode = Launch.replay == "screenshot"
        #else
            config.captureSwiftUIElementInteractions = true
        #endif
        PostHogSDK.shared.setup(config)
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

class StackViewController: UIViewController {
    let stack = UIStackView()

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        stack.axis = .vertical
        stack.spacing = 12
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 16),
            stack.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 16),
            stack.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -16),
        ])
    }

    /// Target-action, not UIAction closures: the SDK autocaptures only the former.
    final class ActionTarget: NSObject {
        private let action: () -> Void
        init(_ action: @escaping () -> Void) { self.action = action }
        @objc func fire() { action() }
    }

    private var targets: [ActionTarget] = []

    func track(_ control: UIControl) {
        let target = ActionTarget {}
        targets.append(target)
        control.addTarget(target, action: #selector(ActionTarget.fire), for: .valueChanged)
    }

    @discardableResult
    func button(_ title: String, _ action: @escaping () -> Void) -> UIButton {
        let button = UIButton(type: .system)
        button.setTitle(title, for: .normal)
        let target = ActionTarget(action)
        targets.append(target)
        button.addTarget(target, action: #selector(ActionTarget.fire), for: .touchUpInside)
        button.accessibilityIdentifier = title
        stack.addArrangedSubview(button)
        return button
    }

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
        _ = label("Tea of the day: Sencha")
        let image = UIImageView(image: UIImage(systemName: "leaf.fill"))
        image.contentMode = .scaleAspectFit
        stack.addArrangedSubview(image)
        button("Open product") { [weak self] in self?.navigationController?.pushViewController(ProductViewController(), animated: true) }
        button("Open checkout") { [weak self] in self?.navigationController?.pushViewController(CheckoutViewController(), animated: true) }
        button("Open offers") { [weak self] in
            self?.navigationController?.pushViewController(UIHostingController(rootView: OffersView()), animated: true)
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
            PostHogSDK.shared.capture("product_added", properties: [
                "sku": "TEA-001", "price": 12.5, "quantity": 2, "gift": false, "tags": ["tea", "green"], "shipping": ["method": "standard"],
            ])
            self?.cart.text = "Cart (2)"
        }
        button("Zoom") {}
        button("Refresh stock") {
            let url = URL(string: Launch.host + "/stock?sku=TEA-001")!
            URLSession.shared.dataTask(with: url) { _, _, _ in }.resume()
        }
        button("Check stock") {
            print("stock loaded")
            NSLog("stock is low")
            PostHogSDK.shared.captureLog("stock checked", level: .info, attributes: ["sku": "TEA-001", "left": 3])
        }
    }
}

final class CheckoutViewController: StackViewController {
    enum CartError: Error { case unreadable(id: String) }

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
        track(gift)
        let size = UISegmentedControl(items: ["Small", "Large"])
        size.selectedSegmentIndex = 0
        stack.addArrangedSubview(size)
        track(size)
        button("Log in") { PostHogSDK.shared.identify("user-1001", userProperties: ["plan": "gold"]) }
        button("Restore cart") { PostHogSDK.shared.captureException(CartError.unreadable(id: "cart-42"), properties: ["cart_id": "cart-42"]) }
        button("Place order") { PostHogSDK.shared.capture("order_placed", properties: ["order_id": "order-7", "total": 25]) }
        button("Done") { name.resignFirstResponder() }
    }
}

struct OffersView: View {
    @State private var saved = false
    var body: some View {
        VStack(spacing: 16) {
            Text("Two for one on oolong")
            Button(saved ? "Saved" : "Save offer") {
                saved = true
                PostHogSDK.shared.capture("offer_saved", properties: ["offer": "oolong-2for1"])
            }
        }
        .postHogScreenView("Offers")
    }
}
