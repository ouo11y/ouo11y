import OuoSDK
import UIKit
import WebKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        Golden.start()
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

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let nav = UINavigationController(rootViewController: HomeController())
        nav.isNavigationBarHidden = true
        let w = UIWindow(windowScene: scene)
        w.rootViewController = nav
        w.makeKeyAndVisible()
        window = w
        Golden.showCart = { nav.pushViewController(CartController(), animated: false) }
    }
}

/// A column of views under the safe area, the pulse last.
class Screen: UIViewController, OuoScreenNaming {
    var ouoScreenName: String? { "" }
    let stack = UIStackView()

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .white
        stack.axis = .vertical
        stack.alignment = .leading
        stack.spacing = 12
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 16),
            stack.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 16),
            stack.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -16),
        ])
        stack.addArrangedSubview(PulseView())
    }

    func button(_ id: String, _ action: @escaping () -> Void) -> UIButton {
        let b = UIButton(configuration: .filled(), primaryAction: UIAction(title: "Go") { _ in action() })
        b.accessibilityIdentifier = id
        return b
    }
}

final class HomeController: Screen {
    override var ouoScreenName: String? { "Home" }

    override func viewDidLoad() {
        super.viewDidLoad()
        let label = UILabel()
        label.text = "Card ending 4242"
        label.accessibilityIdentifier = "mask-text"
        let field = UITextField()
        field.text = "ada@example.invalid"
        field.borderStyle = .roundedRect
        field.accessibilityIdentifier = "mask-inputs"
        let image = UIImageView(image: Golden.image)
        image.isAccessibilityElement = true
        image.accessibilityIdentifier = "mask-images"
        let web = WKWebView()
        web.loadHTMLString(Golden.html, baseURL: nil)
        web.accessibilityIdentifier = "mask-web_views"
        web.translatesAutoresizingMaskIntoConstraints = false
        [label, field, image, web].forEach(stack.addArrangedSubview)
        NSLayoutConstraint.activate([web.widthAnchor.constraint(equalToConstant: 200), web.heightAnchor.constraint(equalToConstant: 100)])
        stack.addArrangedSubview(button("open-products") { [weak self] in self?.navigationController?.pushViewController(ProductsController(), animated: true) })
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        Golden.homeShown()
    }
}

final class ProductsController: Screen {
    override var ouoScreenName: String? { "Products" }

    override func viewDidLoad() {
        super.viewDidLoad()
        let b = button("product-1") {}
        // A press of any length opens Cart: `touchUpInside`.
        b.addAction(UIAction { [weak self] _ in self?.navigationController?.pushViewController(CartController(), animated: true) }, for: .touchUpInside)
        stack.addArrangedSubview(b)
    }
}

final class CartController: Screen {
    override var ouoScreenName: String? { "Cart" }

    override func viewDidLoad() {
        super.viewDidLoad()
        stack.addArrangedSubview(button("finish") { Golden.finish() })
        let items = UITextView()
        items.isEditable = false
        items.isSelectable = false
        items.text = (1...60).map { "Item \($0)" }.joined(separator: "\n")
        items.accessibilityIdentifier = "cart-items"
        items.translatesAutoresizingMaskIntoConstraints = false
        stack.addArrangedSubview(items)
        NSLayoutConstraint.activate([items.widthAnchor.constraint(equalToConstant: 250), items.heightAnchor.constraint(equalToConstant: 320)])
    }
}
