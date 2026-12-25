import OuoSDK
import SwiftUI
import WebKit

@main
struct GoldenApp: App {
    // The earliest place of a SwiftUI app: there is no UIApplication yet.
    init() { Golden.start() }

    var body: some Scene {
        WindowGroup { Root() }
    }
}

struct Root: View {
    @State private var path: [String] = []

    var body: some View {
        NavigationStack(path: $path) {
            Home(open: { path.append("Products") })
                .navigationDestination(for: String.self) { screen in
                    if screen == "Products" { Products(open: { path.append("Cart") }) } else { Cart() }
                }
        }
        .onAppear { Golden.showCart = { path = ["Cart"] } }
    }
}

struct Home: View {
    let open: () -> Void
    @State private var mail = "ada@example.invalid"

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Pulse()
            Text("Card ending 4242").accessibilityIdentifier("mask-text")
            TextField("Mail", text: $mail).textFieldStyle(.roundedBorder).accessibilityIdentifier("mask-inputs")
            Image(uiImage: Golden.image).accessibilityIdentifier("mask-images")
            Web().frame(width: 200, height: 100).accessibilityIdentifier("mask-web_views")
            Button("Go", action: open).buttonStyle(.borderedProminent).ouoTapTarget("open-products").accessibilityIdentifier("open-products")
            Spacer()
        }
        .padding()
        .ouoScreen("Home")
        .onAppear { Golden.homeShown() }
    }
}

struct Products: View {
    let open: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Pulse()
            Button("Go", action: open).buttonStyle(.borderedProminent).ouoTapTarget("product-1").accessibilityIdentifier("product-1")
            Spacer()
        }
        .padding()
        .ouoScreen("Products")
    }
}

struct Cart: View {
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Pulse()
            Button("Go") { Golden.finish() }.buttonStyle(.borderedProminent).ouoTapTarget("finish").accessibilityIdentifier("finish")
            ScrollView {
                VStack(alignment: .leading) { ForEach(1..<60) { Text("Item \($0)") } }.frame(maxWidth: .infinity)
            }
            .frame(height: 320)
            .ouoTapTarget("cart-items")
            .accessibilityIdentifier("cart-items")
            Spacer()
        }
        .padding()
        .ouoScreen("Cart")
    }
}

struct Pulse: UIViewRepresentable {
    func makeUIView(context: Context) -> PulseView { PulseView() }
    func updateUIView(_ view: PulseView, context: Context) {}
    func sizeThatFits(_ size: ProposedViewSize, uiView: PulseView, context: Context) -> CGSize? { uiView.intrinsicContentSize }
}

struct Web: UIViewRepresentable {
    func makeUIView(context: Context) -> WKWebView {
        let w = WKWebView()
        w.loadHTMLString(Golden.html, baseURL: nil)
        return w
    }

    func updateUIView(_ view: WKWebView, context: Context) {}
}
