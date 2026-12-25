// The masking gallery: screens full of SwiftUI and UIKit controls whose every visible word starts with "secret" or a
// digit. Takes the frame as the recorder does (on a run-loop pass: walk, plan, drawHierarchy) with the default rules, several times while
// each screen is still and while it moves, and writes the masked and the raw picture. ocr.swift then reads them.
@testable import OuoReplay
import OuoReplayCore
import OuoReplaySentryCore
import AVFoundation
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
        case 16:
            VStack(spacing: 30) {
                Image(uiImage: Self.picture.withRenderingMode(.alwaysTemplate)).foregroundStyle(Self.gradient)
                Text("secret painted").font(.title).foregroundStyle(ImagePaint(image: Image(systemName: "circle.fill"), scale: 0.2))
                Self.gradient.frame(width: 300, height: 50).mask(Text("secret mask").font(.title))
                Text("secret clipped").font(.title).padding().background(.yellow).clipShape(Capsule())
            }
        case 18, 19: Leaves(kind: page)
        case 25: Leaps()
        case 20...: Ordinary(page: page)
        case 11, 12: Blinks(remove: page == 11)
        default:
            Text("secret under").alert("secret alert", isPresented: $sheet) { Button("secret ok") {} } message: { Text("secret message") }
                .onAppear { sheet = true }
        }
    }

    static let gradient = LinearGradient(colors: [.red, .blue], startPoint: .leading, endPoint: .trailing)
    static let picture = UIGraphicsImageRenderer(size: CGSize(width: 200, height: 40)).image { _ in
        ("secret picture" as NSString).draw(at: CGPoint(x: 8, y: 6), withAttributes: [.font: UIFont.boldSystemFont(ofSize: 24)])
    }
}

/// Screens as apps have them. What is masked in them is text and icons, not the screen.
struct Ordinary: View {
    let page: Int
    var rows: some View { ForEach(0..<8) { i in Label("secret row \(i)", systemImage: "star") } }
    var cards: some View {
        VStack(spacing: 20) {
            Text("secret balance").font(.title)
            ForEach(0..<3) { i in
                HStack { Text("secret card \(i)"); Spacer() }.padding().frame(height: 110)
                    .background(RoundedRectangle(cornerRadius: 16).fill(.mint)).clipShape(RoundedRectangle(cornerRadius: 16)).shadow(radius: 4)
            }
        }.padding()
    }
    var body: some View {
        switch page {
        case 20: NavigationStack { List { rows }.navigationTitle("secret list").toolbar { ToolbarItemGroup(placement: .bottomBar) { Button("secret left") {}; Spacer(); Button("secret right") {} } } }
        case 21: cards.frame(maxWidth: .infinity, maxHeight: .infinity).background(Color.yellow.ignoresSafeArea())
        case 22: TabView { NavigationStack { ZStack { Color.orange; cards }.navigationTitle("secret tab") }.tabItem { Label("secret home", systemImage: "house") } }
        case 23:
            VStack(spacing: 20) {
                VStack { Text("secret total").font(.title); Text("secret sum") }.frame(maxWidth: .infinity).frame(height: 220).background(Gallery.gradient).cornerRadius(20)
                Form { TextField("secret hint", text: .constant("")); Button("secret pay") {} }
            }.padding().background(Gallery.gradient.opacity(0.3))
        default: List { rows }.sheet(isPresented: .constant(true)) { cards.presentationDetents([.medium]).background(Color.pink) }
        }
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
            case 7: Text("secret offset").offset(y: on ? 560 : 0).animation(.easeInOut(duration: 0.4), value: on)
            case 8: if on { Spacer(); Text("secret matched").matchedGeometryEffect(id: 1, in: space) } else { Text("secret matched").matchedGeometryEffect(id: 1, in: space); Spacer() }
            case 9: if on { Text("secret enters").transition(.move(edge: .top)) }; Spacer()
            default: if on { Text("secret fades").transition(.opacity) }; Spacer()
            }
        }
        .font(.title).frame(height: 600, alignment: .top)
        .onReceive(tick) { _ in withAnimation(.easeInOut(duration: 0.4)) { on.toggle() } }
    }
}

/// Text at rest that leaps, three times a second: the render server draws it before the main thread sees it move.
struct Leaps: View {
    @State var on = false
    let tick = Timer.publish(every: 0.33, on: .main, in: .common).autoconnect()
    var body: some View {
        Text("secret leaps").font(.title).offset(y: on ? 250 : -250).frame(maxHeight: .infinity)
            .onReceive(tick) { _ in withAnimation(.linear(duration: 0.15)) { on.toggle() } }
    }
}

/// Text whose place in the tree is outside the window, or no place at all, while the screen shows it on its way.
struct Leaves: View {
    let kind: Int
    @State var on = false
    let tick = Timer.publish(every: 0.7, on: .main, in: .common).autoconnect()
    var body: some View {
        VStack(spacing: 60) {
            if kind == 18 {
                Text("secret marquee").offset(x: on ? 420 : -420).animation(.linear(duration: 1.5).repeatForever(autoreverses: false), value: on)
            } else {
                Text("secret toast").offset(y: on ? -600 : 0)
                Text("secret shrinks").scaleEffect(on ? 0 : 1)
                VStack { Text("secret menu"); Text("secret item") }.background(.yellow).offset(x: on ? -500 : 0)
            }
        }
        .font(.title).frame(maxWidth: .infinity, maxHeight: .infinity)
        .onAppear { if kind == 18 { on = true } }
        .onReceive(tick) { _ in if kind == 19 { withAnimation(.easeIn(duration: 0.5)) { on.toggle() } } }
    }
}

struct UIKitLabel: UIViewRepresentable {
    func makeUIView(context: Context) -> UILabel { let l = UILabel(); l.text = "secret uikit"; l.font = .boldSystemFont(ofSize: 24); return l }
    func updateUIView(_ v: UILabel, context: Context) {}
}

/// Labels that come and go in one pass, every few display frames: the picture still has what the tree has not.
struct Blinks: UIViewRepresentable {
    let remove: Bool
    final class V: UIView {
        var remove = false
        var frames = 0, link: CADisplayLink?
        let label = UILabel(frame: CGRect(x: 20, y: 300, width: 300, height: 40))
        override func didMoveToWindow() {
            super.didMoveToWindow()
            link?.invalidate()
            guard window != nil else { return }
            (label.text, label.font) = (remove ? "secret removed" : "secret hidden", .boldSystemFont(ofSize: 24))
            addSubview(label)
            link = CADisplayLink(target: self, selector: #selector(tick))
            link?.add(to: .main, forMode: .common)
        }
        // On for 3, 4 or 5 frames, off as long: the frame is due after 50 ms, so in the pass of a change now and then.
        @objc func tick() {
            frames += 1
            guard frames % (3 + frames / 40 % 3) == 0 else { return }
            if label.superview != nil, !label.isHidden { Runner.onLeave?() }
            if remove { if label.superview == nil { addSubview(label) } else { label.removeFromSuperview() } } else { label.isHidden.toggle() }
        }
    }
    func makeUIView(context: Context) -> V { let v = V(); v.remove = remove; return v }
    func updateUIView(_ v: V, context: Context) {}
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
            let gradient = UIView(frame: CGRect(x: 20, y: 600, width: 240, height: 40)), stencil = UILabel(frame: CGRect(x: 0, y: 0, width: 240, height: 40))
            (stencil.text, stencil.font) = ("secret stencil", .boldSystemFont(ofSize: 24))
            (gradient.backgroundColor, gradient.mask) = (.red, stencil)
            addSubview(gradient)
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
        let observer = CFRunLoopObserverCreateWithHandler(nil, CFRunLoopActivity.beforeWaiting.rawValue, true, CFIndex.max) { [weak self] _, _ in self?.pass() }
        CFRunLoopAddObserver(CFRunLoopGetMain(), observer, .commonModes)
        // SIMCTL_CHILD_PAGES=25 run.sh …: only that page.
        let only = ProcessInfo.processInfo.environment["PAGES"]?.split(separator: ",").compactMap { Int($0) }
        for page in Array(0...13) + Array(16...25) where only?.contains(page) ?? true {
            window.rootViewController?.dismiss(animated: false)
            window.rootViewController = page == 13 || page == 17 ? words("secret first root") : UIHostingController(rootView: Gallery(page: page))
            window.makeKeyAndVisible()
            try? await Task.sleep(nanoseconds: 1_500_000_000)
            for shot in 0..<([2, 3].contains(page) || (7...13).contains(page) || (17...19).contains(page) ? 40 : page == 25 ? 300 : page < 20 ? 4 : 1) {
                if page == 2, shot > 3 { scroll(window)?.setContentOffset(CGPoint(x: 0, y: shot * 90), animated: true) }
                // The recorder takes a frame from a run loop observer, at any time of an animation.
                try? await Task.sleep(nanoseconds: 57_000_000)
                // Where content leaves in one pass, every other frame is due in that pass; the others at any time, and
                // the pass that decides is that of a change now and then.
                let name = "\(page)-\(shot)"
                if page == 17 {
                    dissolve(shot)
                    try? await Task.sleep(nanoseconds: UInt64(20 + shot * 37 % 280) * 1_000_000)
                }
                if page > 10, page < 13, shot % 2 == 0 {
                    due = "wait"
                    Self.onLeave = { [weak self] in self?.due = name; Self.onLeave = nil }
                } else {
                    due = name
                }
                if page == 13 {
                    if shot % 2 == 1 { try? await Task.sleep(nanoseconds: UInt64(shot) * 2_000_000) }
                    window.rootViewController = words("secret root \(shot)")
                }
                while due != nil { try? await Task.sleep(nanoseconds: 5_000_000) }
            }
        }
        for (page, kind) in [(14, 12), (15, 3)] { await video(page, kind) }
        try? log.joined(separator: "\n").write(to: Self.docs.appendingPathComponent("log.txt"), atomically: true, encoding: .utf8)
    }

    /// The `pixel/video` recorder on a page where text comes and goes, and on one that never stops moving.
    @MainActor func video(_ page: Int, _ kind: Int) async {
        window.rootViewController = UIHostingController(rootView: Gallery(page: kind))
        let planner = ReplayMaskPlanner(rules: RedactionRules())
        let core = SentryCoreRecorder(options: .init(directory: Self.docs.appendingPathComponent("video"), plan: { planner.plan($0) }, confirm: { planner.confirm($0) }))
        var files: [URL] = [], drops = 0
        core.onDrop = { drops += 1 }
        core.onSegment = { s in
            let f = Self.docs.appendingPathComponent("\(page)-\(UUID().uuidString).mp4")
            try? s.mp4.write(to: f)
            DispatchQueue.main.async { files.append(f) }
        }
        core.start()
        try? await Task.sleep(nanoseconds: 11_000_000_000)
        core.stop()
        try? await Task.sleep(nanoseconds: 2_000_000_000)
        var shot = 0
        for f in files {
            let asset = AVURLAsset(url: f), g = AVAssetImageGenerator(asset: asset)
            (g.requestedTimeToleranceBefore, g.requestedTimeToleranceAfter) = (.zero, .zero)
            for t in stride(from: 0.5, to: CMTimeGetSeconds((try? await asset.load(.duration)) ?? .zero), by: 1) {
                guard let i = try? await g.image(at: CMTime(seconds: t, preferredTimescale: 600)).image else { continue }
                try? UIImage(cgImage: i).pngData()?.write(to: Self.docs.appendingPathComponent("\(page)-\(shot)-masked.png"))
                log.append("\(page)-\(shot) mask video")
                shot += 1
            }
        }
        log.append("\(page)-end drop \(drops) of the video")
    }

    func scroll(_ v: UIView) -> UIScrollView? { (v as? UIScrollView) ?? v.subviews.lazy.compactMap { self.scroll($0) }.first }

    /// Where the first SwiftUI text is and how opaque, by the model and on the screen.
    func text(_ l: CALayer) -> String? {
        guard NSStringFromClass(type(of: l)).contains("CGDrawingLayer") else { return (l.sublayers ?? []).lazy.compactMap { self.text($0) }.first }
        let p = l.presentation()
        return String(format: "y %.1f shown %.1f, opacity %.3f shown %.3f, keys %@", l.position.y, p?.position.y ?? -1, l.opacity, p?.opacity ?? -1, (l.animationKeys() ?? []).joined(separator: ","))
    }

    /// The frame to take, as soon as the planner lets it.
    var due: String?
    static var onLeave: (() -> Void)?
    var shown: Set<Substring> = []

    /// Text that is gone from the tree while Core Animation still draws it.
    func dissolve(_ shot: Int) {
        window.rootViewController = words("secret dissolves \(shot)")
        let root = window.rootViewController!.view!, label = root.subviews[0]
        CATransaction.flush()
        RunLoop.main.run(until: Date().addingTimeInterval(0.05))
        let t = CATransition()
        t.duration = 0.35
        switch shot % 6 {
        case 0: UIView.transition(with: root, duration: 0.35, options: .transitionCrossDissolve) { label.isHidden = true }
        case 1: UIView.transition(with: root, duration: 0.35, options: .transitionFlipFromLeft) { label.removeFromSuperview() }
        case 2: UIView.transition(with: window, duration: 0.35, options: .transitionCrossDissolve) { self.window.rootViewController = UIViewController() }
        case 3: root.layer.add(t, forKey: nil); label.isHidden = true
        case 4: UIView.transition(with: label, duration: 0.35, options: .transitionCrossDissolve) { label.isHidden = true }
        default: t.type = .push; root.layer.add(t, forKey: nil); label.isHidden = true
        }
    }

    func words(_ text: String) -> UIViewController {
        let v = UIViewController(), l = UILabel(frame: CGRect(x: 20, y: 200 + CGFloat(Int.random(in: 0..<8)) * 50, width: 340, height: 40))
        (l.text, l.font, v.view.backgroundColor) = (text, .boldSystemFont(ofSize: 24), .white)
        v.view.addSubview(l)
        return v
    }

    /// Every pass of the main run loop, after the commit, as the recorder's.
    func pass() {
        guard let name = due, name != "wait" else { return }
        let plan = planner.plan(window)
        if plan == .again { return }
        due = nil
        shoot(name, plan)
    }

    /// Every layer, to find what drew a leak.
    func tree(_ l: CALayer, _ depth: Int) -> String {
        let f = l.convert(l.bounds, to: window.layer)
        let own = String(repeating: " ", count: depth) + "\(type(of: l)) \(l.delegate.map { "\(type(of: $0))" } ?? "") \(Int(f.minX)),\(Int(f.minY)) \(Int(f.width))x\(Int(f.height))\(l.contents == nil ? "" : " contents")\(l.isHidden ? " hidden" : "")\n"
        return own + (l.mask.map { String(repeating: " ", count: depth) + "mask:\n" + tree($0, depth + 1) } ?? "") + (l.sublayers ?? []).map { tree($0, depth + 1) }.joined()
    }

    func shoot(_ name: String, _ plan: OuoMaskPlan) {
        var rects: [CGRect] = []
        switch plan {
        case .mask(let r): rects = r
        case .wait, .again: log.append("\(name) wait"); return
        case .drop: log.append("\(name) drop \(text(window.layer) ?? "")"); return
        @unknown default: return
        }
        guard let s = capturer.snapshot(window: window, rects: rects) else { return }
        guard planner.confirm(window) else { log.append("\(name) drop moved while it was drawn"); return }
        let masked = UIGraphicsImageRenderer(size: s.bounds.size).image { c in
            UIImage(cgImage: s.image).draw(in: s.bounds)
            UIColor.black.setFill()
            rects.forEach { c.fill($0.integral) }
        }
        try? masked.pngData()?.write(to: Self.docs.appendingPathComponent("\(name)-masked.png"))
        // One a screen, to show that the reader reads.
        if shown.insert(name.prefix { $0 != "-" }).inserted { try? UIImage(cgImage: s.image).pngData()?.write(to: Self.docs.appendingPathComponent("\(name)-raw.png")) }
        if name.hasSuffix("-1") { try? tree(window.layer, 0).write(to: Self.docs.appendingPathComponent("\(name)-tree.txt"), atomically: true, encoding: .utf8) }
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
