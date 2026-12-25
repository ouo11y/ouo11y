// The masking gallery: screens full of SwiftUI and UIKit controls whose every visible word starts with "secret" or a
// digit. Takes the frame as the recorder does (walk, plan, drawHierarchy) with the default rules, several times while
// each screen is still and while it moves, and writes the masked and the raw picture. ocr.swift then reads them.
@testable import OuoReplay
import OuoReplayCore
import MapKit
import SwiftUI
import UIKit

struct Gallery: View {
    let page: Int
    @State var on = true
    @State var text = "secret typed"
    @State var date = Date()
    @State var shift = false
    @State var sheet = false

    var body: some View {
        switch page {
        case 0:
            NavigationStack {
                List {
                    Section("secret section") {
                        Text("secret row")
                        Label("secret label", systemImage: "star.fill")
                        LabeledContent("secret name", value: "secret value")
                        NavigationLink("secret link") { Text("x") }
                        Toggle("secret toggle", isOn: $on)
                        Stepper("secret stepper", value: .constant(4242))
                        Picker("secret picker", selection: .constant(1)) { Text("secret choice").tag(1) }
                        DatePicker("secret date", selection: $date)
                    }
                    TextField("secret hint", text: $text)
                    SecureField("secret field", text: $text)
                }
                .navigationTitle("secret title")
                .toolbar { ToolbarItem(placement: .topBarTrailing) { Button("secret item") {} } }
            }
        case 1:
            VStack(spacing: 14) {
                Text("secret plain").font(.title)
                Text("secret shadow").shadow(radius: 3)
                Text("secret group").drawingGroup()
                Text("secret composited").compositingGroup().opacity(0.9)
                Text("secret rotated").rotationEffect(.degrees(4)).padding(6)
                Text("secret scaled").scaleEffect(1.4)
                Text("secret gradient").foregroundStyle(.linearGradient(colors: [.red, .blue], startPoint: .leading, endPoint: .trailing))
                Text("secret material").padding(8).background(.regularMaterial)
                Canvas { c, s in c.draw(Text("secret canvas").font(.title2), at: CGPoint(x: s.width / 2, y: 15)) }.frame(height: 30)
                Button("secret bordered") {}.buttonStyle(.bordered)
                Button("secret prominent") {}.buttonStyle(.borderedProminent)
                Menu("secret menu") { Button("x") {} }
                ProgressView("secret progress", value: 0.4)
                Image(uiImage: Self.picture).resizable().frame(width: 200, height: 40)
                TimelineView(.animation) { t in Text("secret ticking \(Int(t.date.timeIntervalSince1970 * 10) % 10)") }
            }.padding()
        case 2:
            TabView {
                ScrollView { LazyVStack(spacing: 20) { ForEach(0..<60) { i in Text("secret lazy \(i)").font(.title3) } } }
                    .tabItem { Label("secret tab", systemImage: "house") }
                Text("x").tabItem { Label("secret other", systemImage: "gear") }
            }
        case 3:
            VStack(spacing: 40) {
                Text("secret slides").font(.title2).offset(x: shift ? 110 : -110)
                Text("secret grows").scaleEffect(shift ? 1.8 : 0.8)
                HStack { if shift { Spacer() }; Text("secret layout").font(.title2); if !shift { Spacer() } }
                if shift { Text("secret appears").font(.title2).transition(.move(edge: .leading)) }
                UIKitLabel()
            }
            .padding()
            .onAppear { withAnimation(.easeInOut(duration: 1.3).repeatForever()) { shift = true } }
        case 4:
            Text("secret under").sheet(isPresented: $sheet) { VStack { Text("secret sheet").font(.title); TextEditor(text: $text).frame(height: 80); if #available(iOS 26, *) { Button("secret glass") {}.buttonStyle(.glass) } } }
                .onAppear { sheet = true }
        case 6: LayerContent()
        case 7, 8, 9, 10: Jumps(kind: page)
        default:
            Text("secret under").alert("secret alert", isPresented: $sheet) { Button("secret ok") {} } message: { Text("secret message") }
                .onAppear { sheet = true }
        }
    }

    static let picture = UIGraphicsImageRenderer(size: CGSize(width: 200, height: 40)).image { _ in
        ("secret picture" as NSString).draw(at: CGPoint(x: 8, y: 6), withAttributes: [.font: UIFont.boldSystemFont(ofSize: 24)])
    }
}

/// Text that SwiftUI moves in the render tree only, twice a second: no animation on its layer.
struct Jumps: View {
    let kind: Int
    @State var on = false
    @Namespace var space
    let tick = Timer.publish(every: 0.5, on: .main, in: .common).autoconnect()
    var body: some View {
        VStack(spacing: 0) {
            switch kind {
            case 7: Text("secret offset").offset(y: on ? 300 : 0).animation(.easeInOut(duration: 0.4), value: on)
            case 8: if on { Spacer(); Text("secret matched").matchedGeometryEffect(id: 1, in: space) } else { Text("secret matched").matchedGeometryEffect(id: 1, in: space); Spacer() }
            case 9: if on { Text("secret enters").transition(.move(edge: .top)) }; Spacer()
            default: if on { Text("secret fades").transition(.opacity) }; Spacer()
            }
        }
        .font(.title).frame(height: 600, alignment: .top)
        .onReceive(tick) { _ in withAnimation(.easeInOut(duration: 0.4)) { on.toggle() } }
    }
}

struct UIKitLabel: UIViewRepresentable {
    func makeUIView(context: Context) -> UILabel { let l = UILabel(); l.text = "secret uikit"; l.font = .boldSystemFont(ofSize: 24); return l }
    func updateUIView(_ v: UILabel, context: Context) {}
}

/// Content outside text and image views: an image on a layer, a drawn copy of a view, a label's layer without the label.
struct LayerContent: UIViewRepresentable {
    final class V: UIView {
        let kept = UILabel(frame: CGRect(x: 20, y: 300, width: 240, height: 40))
        let source = UILabel(frame: CGRect(x: 20, y: 400, width: 240, height: 40))
        override func didMoveToWindow() {
            super.didMoveToWindow()
            guard window != nil, layer.sublayers?.isEmpty ?? true else { return }
            let image = CALayer()
            image.frame = CGRect(x: 20, y: 100, width: 200, height: 40)
            image.contents = Gallery.picture.cgImage
            layer.addSublayer(image)
            let own = UIView(frame: CGRect(x: 20, y: 200, width: 200, height: 40))
            own.layer.contents = Gallery.picture.cgImage
            addSubview(own)
            (kept.text, kept.font) = ("secret lone layer", .boldSystemFont(ofSize: 24))
            layer.addSublayer(kept.layer)
            (source.text, source.font) = ("secret copied", .boldSystemFont(ofSize: 24))
            addSubview(source)
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [self] in
                guard let copy = source.snapshotView(afterScreenUpdates: true) else { return }
                copy.frame.origin.y = 500
                addSubview(copy)
            }
        }
    }
    func makeUIView(context: Context) -> V { V() }
    func updateUIView(_ v: V, context: Context) {}
}

final class Runner {
    static let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
    let planner = ReplayMaskPlanner(rules: RedactionRules())
    let capturer = ScreenCapturer(rules: RedactionRules(), maxLongestSide: 2000, logger: ReplayLogger(enabled: false))
    let window: UIWindow
    var log: [String] = []
    init(_ w: UIWindow) { window = w }

    @MainActor func run() async {
        for page in 0..<11 {
            window.rootViewController?.dismiss(animated: false)
            window.rootViewController = UIHostingController(rootView: Gallery(page: page))
            window.makeKeyAndVisible()
            try? await Task.sleep(nanoseconds: 1_500_000_000)
            for shot in 0..<(page == 3 || page == 2 || page > 6 ? 24 : 2) {
                if page == 2, shot > 3 { scroll(window)?.setContentOffset(CGPoint(x: 0, y: shot * 90), animated: true) }
                // The recorder takes a frame from a run loop observer, at any time of an animation.
                try? await Task.sleep(nanoseconds: 57_000_000)
                shoot("\(page)-\(shot)")
            }
        }
        try? log.joined(separator: "\n").write(to: Self.docs.appendingPathComponent("log.txt"), atomically: true, encoding: .utf8)
    }

    func scroll(_ v: UIView) -> UIScrollView? { (v as? UIScrollView) ?? v.subviews.lazy.compactMap { self.scroll($0) }.first }

    /// Where the first SwiftUI text is and how opaque, by the model and on the screen.
    func text(_ l: CALayer) -> String? {
        guard NSStringFromClass(type(of: l)).contains("CGDrawingLayer") else { return (l.sublayers ?? []).lazy.compactMap { self.text($0) }.first }
        let p = l.presentation()
        return String(format: "y %.1f shown %.1f, opacity %.3f shown %.3f, keys %@", l.position.y, p?.position.y ?? -1, l.opacity, p?.opacity ?? -1, (l.animationKeys() ?? []).joined(separator: ","))
    }

    @MainActor func shoot(_ name: String) {
        var rects: [CGRect] = []
        switch planner.plan(window) {
        case .mask(let r): rects = r
        case .wait: log.append("\(name) wait"); return
        case .drop: log.append("\(name) drop \(text(window.layer) ?? "")"); return
        @unknown default: return
        }
        guard let s = capturer.snapshot(window: window, tree: ViewNode(className: "", frameInWindow: .zero), rects: rects) else { return }
        let masked = UIGraphicsImageRenderer(size: s.bounds.size).image { c in
            UIImage(cgImage: s.image).draw(in: s.bounds)
            UIColor.black.setFill()
            rects.forEach { c.fill($0) }
        }
        try? masked.pngData()?.write(to: Self.docs.appendingPathComponent("\(name)-masked.png"))
        try? UIImage(cgImage: s.image).pngData()?.write(to: Self.docs.appendingPathComponent("\(name)-raw.png"))
        log.append("\(name) mask \(rects.count) \(text(window.layer) ?? "")")

    }
}

final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ a: UIApplication, configurationForConnecting s: UISceneSession, options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let c = UISceneConfiguration(name: nil, sessionRole: s.role)
        c.delegateClass = Scene.self
        return c
    }
}

final class Scene: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    var runner: Runner?
    func scene(_ scene: UIScene, willConnectTo s: UISceneSession, options: UIScene.ConnectionOptions) {
        window = UIWindow(windowScene: scene as! UIWindowScene)
        runner = Runner(window!)
        Task { @MainActor in await runner?.run() }
    }
}

UIApplicationMain(CommandLine.argc, CommandLine.unsafeArgv, nil, NSStringFromClass(AppDelegate.self))
