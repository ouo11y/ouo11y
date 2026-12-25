#if canImport(UIKit)
import SwiftUI
import Testing
import UIKit
@testable import OuoReplay
import OuoReplayCore
@testable import OuoReplaySentryCore

/// The masking plan of `pixel/video` is the one of `pixel/frames` (`ReplayMaskPlanner`): the host's
/// overrides through `ReplayMaskRegistry`, the default classes, secure fields always masked, no
/// frame when the mask cannot be established (PRV-8). And the screen-transition leak of the Sentry
/// spike: the plan is taken from the views as committed in this pass, never from presentation
/// layers, which do not yet hold what was committed in it.
@MainActor @Suite(.serialized) struct ReplayMaskPlanTests {
    /// A React Native view: Paper keeps the tag in `reactTag`.
    final class RCTFakeView: UIView {
        @objc var reactTag: NSNumber = 0
    }

    private func window() -> UIWindow {
        let w = UIWindow(frame: CGRect(x: 0, y: 0, width: 400, height: 800))
        w.rootViewController = UIViewController()
        w.rootViewController?.view.backgroundColor = .white
        w.isHidden = false
        w.layoutIfNeeded()
        return w
    }

    private func label(_ text: String, _ frame: CGRect) -> UILabel {
        let l = UILabel(frame: frame)
        l.text = text
        return l
    }

    private func rects(_ plan: OuoMaskPlan) -> [CGRect] {
        if case .mask(let r) = plan { return r }
        Issue.record("expected a mask plan, got \(plan)")
        return []
    }

    /// What a planner answers once it has seen the screen twice, `hold` apart: nothing changes in between.
    private func atRest(_ w: UIWindow, _ rules: RedactionRules = RedactionRules()) -> OuoMaskPlan {
        let p = ReplayMaskPlanner(rules: rules)
        #expect(p.plan(w, now: 0) == .again || ReplayMaskPlanner.isTransitioning(w.rootViewController))
        return p.plan(w, now: MaskAgreement.patience)
    }

    private func covers(_ rects: [CGRect], _ frame: CGRect) -> Bool {
        rects.contains { $0.insetBy(dx: -0.5, dy: -0.5).contains(frame) }
    }

    private struct Card: View {
        var body: some View {
            VStack(spacing: 0) {
                Text("Card ending 4242").frame(width: 300, height: 100)
                Image(uiImage: UIGraphicsImageRenderer(size: CGSize(width: 80, height: 80)).image { $0.fill(CGRect(x: 0, y: 0, width: 80, height: 80)) }).frame(width: 300, height: 100)
                Color.red.frame(width: 300, height: 100)
            }
        }
    }

    /// Built with the SDK of iOS 26 or later, SwiftUI draws in layers no view owns.
    @Test func SwiftUITextAndImagesAreMaskedWhereverTheyAreDrawn() async throws {
        ReplayMaskRegistry.shared.reset()
        let w = window()
        w.rootViewController = UIHostingController(rootView: Card())
        w.layoutIfNeeded()
        try await Task.sleep(nanoseconds: 300_000_000)
        CATransaction.flush()
        // The card is centred: text, image and a plain colour, 100 points each.
        let mid = w.rootViewController!.view.safeAreaLayoutGuide.layoutFrame.midY
        let r = rects(atRest(w, RedactionRules()))
        #expect(r.contains { $0.contains(CGPoint(x: 200, y: mid - 100)) }, "text: \(r)")
        #expect(r.contains { $0.contains(CGPoint(x: 200, y: mid)) }, "image: \(r)")
        #expect(!r.contains { $0.contains(CGPoint(x: 200, y: mid + 100)) }, "colour: \(r)")
        let open = rects(atRest(w, RedactionRules(maskText: false, maskImages: false)))
        #expect(open.isEmpty)
    }

    @Test func DefaultsMaskTextInputsAndImagesNotPlainViews() {
        ReplayMaskRegistry.shared.reset()
        let w = window()
        let root = w.rootViewController!.view!
        let text = label("Card ending 4242", CGRect(x: 10, y: 100, width: 200, height: 20))
        let field = UITextField(frame: CGRect(x: 10, y: 140, width: 200, height: 30))
        let image = UIImageView(frame: CGRect(x: 10, y: 200, width: 50, height: 50))
        image.image = UIGraphicsImageRenderer(size: CGSize(width: 20, height: 20)).image { _ in }
        let plain = UIView(frame: CGRect(x: 10, y: 300, width: 100, height: 100))
        plain.backgroundColor = .red
        [text, field, image, plain].forEach(root.addSubview)
        let r = rects(atRest(w, RedactionRules()))
        #expect(covers(r, text.frame))
        #expect(covers(r, field.frame))
        #expect(covers(r, image.frame))
        #expect(!covers(r, plain.frame))
    }

    /// Content that is in no text or image view: an image set on a layer, a picture of another view, and a
    /// view whose layer was added without it.
    @Test func ImagesInLayersCopiesOfViewsAndLoneLayersAreMasked() throws {
        ReplayMaskRegistry.shared.reset()
        let w = window()
        let root = w.rootViewController!.view!
        let picture = UIGraphicsImageRenderer(size: CGSize(width: 40, height: 40)).image { $0.fill(CGRect(x: 0, y: 0, width: 40, height: 40)) }
        let bare = CALayer()
        bare.frame = CGRect(x: 10, y: 100, width: 40, height: 40)
        bare.contents = picture.cgImage
        root.layer.addSublayer(bare)
        let own = UIView(frame: CGRect(x: 10, y: 200, width: 40, height: 40))
        own.layer.contents = picture.cgImage
        root.addSubview(own)
        // How React Native draws a border: decoration, not masked.
        let border = CALayer()
        border.frame = CGRect(x: 10, y: 300, width: 200, height: 40)
        border.contents = picture.cgImage
        border.contentsCenter = CGRect(x: 0.4, y: 0.4, width: 0.02, height: 0.02)
        root.layer.addSublayer(border)
        let lone = label("Card ending 4242", CGRect(x: 10, y: 400, width: 200, height: 20))
        root.layer.addSublayer(lone.layer)
        let host = UIView(frame: CGRect(x: 0, y: 0, width: 200, height: 40))
        host.addSubview(label("IBAN DE89", CGRect(x: 0, y: 0, width: 200, height: 20)))
        host.layer.frame = CGRect(x: 10, y: 500, width: 200, height: 40)
        root.layer.addSublayer(host.layer)
        // Gradient text: a colour in the shape of a label. A clip to a shape is no text.
        let gradient = UIView(frame: CGRect(x: 200, y: 100, width: 100, height: 20))
        gradient.backgroundColor = .red
        gradient.mask = label("Balance 12", CGRect(x: 0, y: 0, width: 100, height: 20))
        let clipped = UIView(frame: CGRect(x: 200, y: 200, width: 100, height: 20))
        let shape = CAShapeLayer()
        shape.path = CGPath(ellipseIn: clipped.bounds, transform: nil)
        clipped.layer.mask = shape
        [gradient, clipped].forEach(root.addSubview)
        let text = label("Total 4.50", CGRect(x: 200, y: 600, width: 100, height: 20))
        root.addSubview(text)
        w.layoutIfNeeded()
        let copy = try #require(text.snapshotView(afterScreenUpdates: true))
        copy.frame = CGRect(x: 10, y: 600, width: 100, height: 20)
        root.addSubview(copy)
        let r = rects(atRest(w, RedactionRules()))
        #expect(covers(r, bare.frame), "image layer: \(r)")
        #expect(covers(r, own.frame), "view with an image: \(r)")
        #expect(covers(r, gradient.frame), "colour cut out by a label: \(r)")
        #expect(!covers(r, clipped.frame), "clip: \(r)")
        #expect(!covers(r, border.frame), "border: \(r)")
        #expect(covers(r, lone.frame), "label's layer: \(r)")
        #expect(covers(r, CGRect(x: 10, y: 500, width: 200, height: 20)), "label inside a lone view: \(r)")
        #expect(covers(r, copy.frame), "copy of a view: \(r)")
        #expect(!r.contains { $0.minY < 90 }, "nothing is up there: \(r)")
        // Images shown, text masked: the copy holds text.
        let open = rects(atRest(w, RedactionRules(maskImages: false)))
        #expect(!covers(open, bare.frame) && covers(open, copy.frame), "\(open)")
    }

    /// SwiftUI moves a layer in the render tree only: no animation on it, and the model frame is not where it is.
    private struct Sliding: View {
        @State private var down = false
        var body: some View {
            Text("Card ending 4242").frame(width: 300, height: 40).offset(y: down ? 200 : 0)
                .animation(.linear(duration: 1), value: down)
                .onAppear { down = true }
        }
    }

    @Test func SwiftUITextThatMovesDropsTheFrame() async throws {
        ReplayMaskRegistry.shared.reset()
        let w = window()
        let planner = ReplayMaskPlanner(rules: RedactionRules())
        w.rootViewController = UIHostingController(rootView: Sliding())
        w.layoutIfNeeded()
        func text(_ l: CALayer) -> CALayer? {
            NSStringFromClass(type(of: l)).contains("CGDrawingLayer") ? l : (l.sublayers ?? []).lazy.compactMap(text).first
        }
        var dropped = 0
        var seen: [String] = []
        for _ in 0..<6 {
            try await Task.sleep(nanoseconds: 40_000_000)
            // Two looks, as the recorder takes them.
            _ = planner.plan(w)
            try await Task.sleep(nanoseconds: 60_000_000)
            let plan = planner.plan(w)
            if case .mask = plan {} else { dropped += 1 }
            let t = text(w.layer)
            seen.append("model \(t?.position.y ?? -1) shown \(t?.presentation()?.position.y ?? -1) \(t?.animationKeys() ?? []) \(plan)")
        }
        #expect(dropped >= 3, "\(dropped) of 6: \(seen.joined(separator: "; "))")
        try await Task.sleep(nanoseconds: 1_200_000_000)
        CATransaction.flush()
        #expect(!rects(atRest(w)).isEmpty, "still again: masked, not dropped")
    }

    /// How SwiftUI moves text up to iOS 26: the model, frame by frame. Nothing on the layer tells.
    @Test func ASwiftUILayerWhoseModelMovesDropsTheFrame() async throws {
        ReplayMaskRegistry.shared.reset()
        let w = window()
        w.rootViewController = UIHostingController(rootView: Text("Card ending 4242"))
        w.layoutIfNeeded()
        try await Task.sleep(nanoseconds: 200_000_000)
        func text(_ l: CALayer) -> CALayer? {
            NSStringFromClass(type(of: l)).contains("CGDrawingLayer") ? l : (l.sublayers ?? []).lazy.compactMap(text).first
        }
        let t = try #require(text(w.layer))
        let planner = ReplayMaskPlanner(rules: RedactionRules())
        for i in 0..<20 {
            #expect(planner.plan(w, now: Double(i) / 60) == (i == 18 ? .drop : .again), "\(i)")
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            t.position.y += 5
            CATransaction.commit()
            CATransaction.flush()
            #expect(t.presentation()?.position == t.position && (t.animationKeys() ?? []).isEmpty)
        }
        #expect(!rects(atRest(w)).isEmpty, "still again")
    }

    /// The recorder looks after the commit, and what it draws is what was on the screen before: text that left in
    /// the pass of the frame is in the picture, not in the tree.
    @Test(arguments: ["removed", "hidden", "root replaced", "shown for one pass"]) func TextThatLeavesInThePassOfTheFrame(_ how: String) {
        ReplayMaskRegistry.shared.reset()
        let w = window()
        let text = label("Card ending 4242", CGRect(x: 10, y: 100, width: 200, height: 20))
        text.isHidden = how == "shown for one pass"
        w.rootViewController!.view.addSubview(text)
        let planner = ReplayMaskPlanner(rules: RedactionRules())
        #expect(planner.plan(w, now: 0) == .again)
        switch how {
        case "removed": text.removeFromSuperview()
        case "hidden": text.isHidden = true
        case "root replaced": w.rootViewController = UIViewController()
        default:
            text.isHidden = false
            #expect(planner.plan(w, now: 0.045) == .again)
            text.isHidden = true
        }
        #expect(planner.plan(w, now: 0.05) == .again, "not a frame without the mask")
        #expect(planner.plan(w, now: 0.11) == .mask([]), "it is gone from the screen")
    }

    /// While a transition fades text in, the model stays at 0.003: only the render tree knows it is readable.
    private struct Appearing: View {
        @State private var on = false
        let tick = Timer.publish(every: 0.5, on: .main, in: .common).autoconnect()
        var body: some View {
            VStack { if on { Text("Card ending 4242").frame(width: 300, height: 40).transition(.opacity) }; Spacer() }
                .onReceive(tick) { _ in withAnimation(.easeInOut(duration: 0.4)) { on.toggle() } }
        }
    }

    @Test func SwiftUITextThatFadesInIsMaskedFromTheStart() async throws {
        ReplayMaskRegistry.shared.reset()
        let w = window()
        w.rootViewController = UIHostingController(rootView: Appearing())
        w.layoutIfNeeded()
        func text(_ l: CALayer) -> CALayer? {
            NSStringFromClass(type(of: l)).contains("CGDrawingLayer") ? l : (l.sublayers ?? []).lazy.compactMap(text).first
        }
        var fading = 0
        for _ in 0..<100 {
            try await Task.sleep(nanoseconds: 20_000_000)
            guard let t = text(w.layer) else { continue }
            if t.opacity < 0.01 { fading += 1 }
            // Masked, or no frame: the first look at a layer.
            #expect(atRest(w, RedactionRules()) != .mask([]), "model \(t.opacity), shown \(t.presentation()?.opacity ?? -1)")
        }
        #expect(fading > 2, "SwiftUI no longer fades in the render tree only: this test shows nothing")
    }

    @Test func AnImageViewWithOnlyAnimationOrHighlightImagesIsMasked() {
        ReplayMaskRegistry.shared.reset()
        let w = window()
        let picture = UIGraphicsImageRenderer(size: CGSize(width: 40, height: 40)).image { $0.fill(CGRect(x: 0, y: 0, width: 40, height: 40)) }
        let playing = UIImageView(frame: CGRect(x: 10, y: 100, width: 40, height: 40))
        playing.animationImages = [picture]
        let lit = UIImageView(frame: CGRect(x: 10, y: 200, width: 40, height: 40))
        lit.highlightedImage = picture
        lit.isHighlighted = true
        let empty = UIImageView(frame: CGRect(x: 10, y: 300, width: 40, height: 40))
        [playing, lit, empty].forEach(w.rootViewController!.view.addSubview)
        let r = rects(atRest(w, RedactionRules()))
        #expect(covers(r, playing.frame) && covers(r, lit.frame) && !covers(r, empty.frame), "\(r)")
    }

    /// A looping image changes in place: masked, not a screen without frames.
    @Test func APlayingImageViewIsMaskedWhereItIs() async throws {
        ReplayMaskRegistry.shared.reset()
        let w = window()
        func picture(_ c: UIColor) -> UIImage { UIGraphicsImageRenderer(size: CGSize(width: 40, height: 40)).image { c.setFill(); $0.fill(CGRect(x: 0, y: 0, width: 40, height: 40)) } }
        let playing = UIImageView(frame: CGRect(x: 10, y: 100, width: 40, height: 40))
        playing.animationImages = [picture(.red), picture(.blue)]
        playing.animationDuration = 0.2
        w.rootViewController!.view.addSubview(playing)
        playing.startAnimating()
        for _ in 0..<5 {
            try await Task.sleep(nanoseconds: 70_000_000)
            let layer = playing.layer
            let keys = (layer.animationKeys() ?? []).map { "\($0): \(layer.animation(forKey: $0).map { "\(type(of: $0)) \(($0 as? CAPropertyAnimation)?.keyPath ?? "-")" } ?? "nil")" }
            let plan = atRest(w, RedactionRules())
            guard case .mask(let r) = plan else { Issue.record("\(plan) \(keys) bounds \(layer.bounds) shown \(layer.presentation()?.bounds ?? .null)"); continue }
            #expect(covers(r, playing.frame))
        }
    }

    /// A queue that always has a next block may never empty its autorelease pool.
    @Test func ABacklogKeepsNothingAlive() async {
        final class Token: NSObject {
            nonisolated(unsafe) static var alive = 0
            override init() { super.init(); Token.alive += 1 }
            deinit { Token.alive -= 1 }
        }
        let alive: Int = await withCheckedContinuation { done in
            for _ in 0..<20 {
                OTLPReplayRecorder.queue.async { usleep(1000); _ = Unmanaged.passRetained(Token()).autorelease() }
            }
            OTLPReplayRecorder.queue.async { done.resume(returning: Token.alive) }
        }
        #expect(alive == 0)
    }

    @Test func RegistryAndIdentifierOverridesAreHonoured() {
        ReplayMaskRegistry.shared.reset()
        defer { ReplayMaskRegistry.shared.reset() }
        let w = window()
        let root = w.rootViewController!.view!
        // mask(reactTag): a plain React Native view is masked.
        let rn = RCTFakeView(frame: CGRect(x: 0, y: 0, width: 100, height: 40))
        rn.reactTag = 11
        ReplayMaskRegistry.shared.mask(reactTag: 11)
        // unmask(reactTag): a container of labels is shown...
        let shown = RCTFakeView(frame: CGRect(x: 0, y: 100, width: 300, height: 200))
        shown.reactTag = 12
        ReplayMaskRegistry.shared.unmask(reactTag: 12)
        let visible = label("Total 4.50", CGRect(x: 0, y: 0, width: 100, height: 20))
        // ...but a secure field inside it stays masked (PRV-7), and so does a mask inside it (PRV-6).
        let secret = UITextField(frame: CGRect(x: 0, y: 40, width: 200, height: 30))
        secret.isSecureTextEntry = true
        let forced = UIView(frame: CGRect(x: 0, y: 100, width: 50, height: 50))
        forced.accessibilityIdentifier = "ouo-mask"
        [visible, secret, forced].forEach(shown.addSubview)
        // `.ouoUnmask()` / `ouo-unmask` on a label.
        let unmasked = label("Espresso cup", CGRect(x: 0, y: 400, width: 200, height: 20))
        unmasked.accessibilityIdentifier = "ouo-unmask"
        [rn, shown, unmasked].forEach(root.addSubview)
        let r = rects(atRest(w, RedactionRules()))
        #expect(covers(r, rn.frame))
        #expect(!covers(r, shown.convert(visible.frame, to: nil)))
        #expect(covers(r, shown.convert(secret.frame, to: nil)))
        #expect(covers(r, shown.convert(forced.frame, to: nil)))
        #expect(!covers(r, unmasked.frame))
    }

    @Test func OptionsOffStillMaskSecureFields() {
        ReplayMaskRegistry.shared.reset()
        let w = window()
        let root = w.rootViewController!.view!
        let text = label("Ada Lovelace", CGRect(x: 0, y: 0, width: 200, height: 20))
        let secret = UITextField(frame: CGRect(x: 0, y: 50, width: 200, height: 30))
        secret.isSecureTextEntry = true
        [text, secret].forEach(root.addSubview)
        let none = RedactionRules(maskText: false, maskInputs: false, maskImages: false, maskWebViews: false)
        let r = rects(atRest(w, none))
        #expect(!covers(r, text.frame))
        #expect(covers(r, secret.frame))
    }

    @Test func AMaskedViewThatMovesDropsTheFrame() {
        ReplayMaskRegistry.shared.reset()
        let w = window()
        let text = label("IBAN DE89 3704", CGRect(x: 0, y: 0, width: 200, height: 20))
        w.rootViewController!.view.addSubview(text)
        let move = CABasicAnimation(keyPath: "position.x")
        move.fromValue = 0
        move.toValue = 300
        move.duration = 10
        text.layer.add(move, forKey: "move")
        #expect(atRest(w, RedactionRules()) == .drop)
    }

    @Test func NoLookWhileAViewControllerTransitionRuns() {
        ReplayMaskRegistry.shared.reset()
        let w = UIWindow(frame: CGRect(x: 0, y: 0, width: 400, height: 800))
        let nav = UINavigationController(rootViewController: UIViewController())
        w.rootViewController = nav
        w.isHidden = false
        w.layoutIfNeeded()
        nav.pushViewController(UIViewController(), animated: true)
        #expect(nav.transitionCoordinator != nil)
        #expect(atRest(w, RedactionRules()) == .wait)
    }

    /// The leak: a screen's views committed in the pass that captures. The plan walks the views,
    /// so it masks them at once; the spike's walk read `layer.presentation()`, which on screen does
    /// not hold layers committed in this pass yet, so their text went out unmasked. (The lag needs
    /// the render server of a displayed window, so this test pins the plan's side; the trace in
    /// the kb entry shows the presentation side.)
    @Test func ViewsCommittedInThisPassAreMaskedAtOnce() {
        ReplayMaskRegistry.shared.reset()
        let w = window()
        let screen = UIView(frame: w.bounds)
        screen.backgroundColor = .white
        let text = label("Card ending 4242", CGRect(x: 24, y: 160, width: 200, height: 20))
        screen.addSubview(text)
        w.rootViewController!.view.addSubview(screen)
        w.layoutIfNeeded()
        CATransaction.flush()
        let r = rects(atRest(w, RedactionRules()))
        #expect(covers(r, screen.convert(text.frame, to: nil)))
    }

    /// A programmatic scroll moves the offset from a display link: no layer animation, not
    /// dragging, yet the render lags the model. A frame waits until the
    /// offset held for as long as the render may lag.
    @Test func AScrollOffsetThatJustMovedDropsTheFrame() {
        ReplayMaskRegistry.shared.reset()
        let w = window()
        let scroll = UIScrollView(frame: w.bounds)
        scroll.contentSize = CGSize(width: 400, height: 4000)
        let text = label("IBAN DE89 3704 0044 0532 0130 01  balance 113.1", CGRect(x: 10, y: 1000, width: 380, height: 20))
        scroll.addSubview(text)
        w.rootViewController!.view.addSubview(scroll)
        guard case .mask = atRest(w) else { Issue.record("first look"); return }
        let planner = ReplayMaskPlanner(rules: RedactionRules())
        #expect(planner.plan(w, now: 0) == .again)
        scroll.contentOffset = CGPoint(x: 0, y: 936)
        #expect(scroll.layer.animationKeys() == nil && !scroll.isDragging && !scroll.isDecelerating)
        #expect(planner.plan(w, now: 0.06) == .again)
        let r = rects(planner.plan(w, now: 0.12))
        #expect(covers(r, scroll.convert(text.frame, to: nil)))
    }

    @Test func ThePaintedMaskIsBlackAtOnePixelPerPoint() throws {
        let size = CGSize(width: 40, height: 20)
        let white = UIGraphicsImageRenderer(size: size).image { ctx in
            UIColor.white.setFill()
            ctx.fill(CGRect(origin: .zero, size: size))
        }
        let painted = SentryCoreRecorder.paint(white, size: size, rects: [CGRect(x: 0, y: 0, width: 10, height: 10)])
        let cg = try #require(painted.cgImage)
        #expect(cg.width == 40 && cg.height == 20)
        var px = [UInt8](repeating: 0, count: 40 * 20 * 4)
        let ctx = try #require(CGContext(data: &px, width: 40, height: 20, bitsPerComponent: 8, bytesPerRow: 160, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        ctx.draw(cg, in: CGRect(x: 0, y: 0, width: 40, height: 20))
        // Row 0 is the top (the bitmap is drawn upright into a top-down buffer).
        func rgb(_ x: Int, _ y: Int) -> [UInt8] { Array(px[(y * 40 + x) * 4..<(y * 40 + x) * 4 + 3]) }
        #expect(rgb(5, 5) == [0, 0, 0])
        #expect(rgb(30, 15) == [255, 255, 255])
    }

    /// Core Animation draws the old content for as long as the transition runs.
    @Test(arguments: ["hidden", "itself hidden", "removed", "root replaced"]) func ACrossDissolveDropsTheFrame(_ how: String) async throws {
        ReplayMaskRegistry.shared.reset()
        let w = window()
        let box = UIView(frame: CGRect(x: 0, y: 100, width: 400, height: 100)), text = label("Card ending 4242", CGRect(x: 10, y: 10, width: 200, height: 20))
        box.addSubview(text)
        w.rootViewController!.view.addSubview(box)
        #expect(rects(atRest(w)).count == 1)
        UIView.transition(with: how == "root replaced" ? w : how == "itself hidden" ? text : box, duration: 0.4, options: .transitionCrossDissolve) {
            switch how {
            case "hidden", "itself hidden": text.isHidden = true
            case "removed": text.removeFromSuperview()
            default: w.rootViewController = UIViewController()
            }
        }
        #expect(atRest(w) == .drop, "the text is on the screen and not in the tree")
        try await Task.sleep(nanoseconds: 700_000_000)
        #expect(atRest(w) == .mask([]))
    }

    /// A toast, a menu, a card: at its end in the tree from the first moment, and still on the screen.
    @Test(arguments: ["itself", "its container", "shrinks", "a layer", "scrolls"]) func TextThatLeavesTheWindowDropsTheFrame(_ how: String) async throws {
        ReplayMaskRegistry.shared.reset()
        let w = window()
        let box = UIScrollView(frame: CGRect(x: 0, y: 100, width: 400, height: 100)), text = label("Card ending 4242", CGRect(x: 10, y: 10, width: 200, height: 20))
        if how == "a layer" { box.layer.addSublayer(text.layer) } else { box.addSubview(text) }
        w.rootViewController!.view.addSubview(box)
        #expect(rects(atRest(w)).count == 1)
        CATransaction.flush()
        UIView.animate(withDuration: 0.6, delay: 0, options: .curveLinear) {
            switch how {
            case "itself": text.frame.origin.x = 900
            case "shrinks": text.bounds.size = .zero // a scale of 0 is not animated: the text is gone at once
            case "scrolls": box.contentOffset.x = 900
            default: box.frame.origin.x = 900
            }
        }
        CATransaction.flush()
        try await Task.sleep(nanoseconds: 50_000_000)
        #expect(atRest(w) == .drop)
        try await Task.sleep(nanoseconds: 1_000_000_000)
        #expect(atRest(w) == .mask([]))
    }

    /// The picture takes 25 ms: what begins to move in that time is beside its mask in it.
    @Test func APictureIsThrownAwayWhenMaskedTextMovedWhileItWasDrawn() {
        ReplayMaskRegistry.shared.reset()
        let w = window()
        let text = label("Card ending 4242", CGRect(x: 10, y: 100, width: 200, height: 20)), plain = UIView(frame: CGRect(x: 0, y: 300, width: 50, height: 50))
        w.rootViewController!.view.addSubview(text)
        w.rootViewController!.view.addSubview(plain)
        let p = ReplayMaskPlanner(rules: RedactionRules())
        #expect(p.plan(w, now: 0) == .again)
        #expect(rects(p.plan(w, now: MaskAgreement.hold)).count == 1)
        #expect(p.confirm(w))
        UIView.animate(withDuration: 1) { plain.frame.origin.x = 200 }
        #expect(p.confirm(w), "nothing masked moved")
        text.frame.origin.y += 17
        #expect(!p.confirm(w))
        text.frame.origin.y -= 17
        #expect(p.confirm(w))
        UIView.animate(withDuration: 1) { text.frame.origin.y += 0.5 }
        #expect(!p.confirm(w), "it is on its way")
    }

    /// With every group off, a view the app marked and a password are masked still, and so while they fade out.
    @Test(arguments: [true, false]) func ACrossDissolveOfAMarkedViewDropsTheFrameWithEveryGroupOff(_ marked: Bool) {
        ReplayMaskRegistry.shared.reset()
        let w = window()
        let box = UIView(frame: CGRect(x: 0, y: 100, width: 400, height: 100))
        let field = UITextField(frame: CGRect(x: 10, y: 10, width: 200, height: 30))
        field.text = "4242"
        if marked { field.accessibilityIdentifier = RedactionRules.maskIdentifier } else { field.isSecureTextEntry = true }
        box.addSubview(field)
        w.rootViewController!.view.addSubview(box)
        var off = RedactionRules(maskText: false, maskInputs: false, maskImages: false, maskWebViews: false)
        off.strict = true
        #expect(rects(atRest(w, off)).count == 1)
        UIView.transition(with: box, duration: 0.4, options: .transitionCrossDissolve) { field.removeFromSuperview() }
        #expect(atRest(w, off) == .drop)
    }

    /// SwiftUI's view for images also shows colours and holds whole screens. An image is masked, those are not.
    @Test func AColourBehindASwiftUIScreenIsNotAnImage() {
        ReplayMaskRegistry.shared.reset()
        let w = window()
        let picture = UIGraphicsImageRenderer(size: CGSize(width: 40, height: 40)).image { $0.fill(CGRect(x: 0, y: 0, width: 40, height: 40)) }
        let stencil = LinearGradient(colors: [.red, .blue], startPoint: .leading, endPoint: .trailing)
        w.rootViewController = UIHostingController(rootView: ZStack {
            Color.yellow.ignoresSafeArea()
            VStack(spacing: 40) {
                stencil.frame(width: 300, height: 100)
                RoundedRectangle(cornerRadius: 12).fill(.green).frame(width: 300, height: 100)
                Image(uiImage: picture)
                Image(uiImage: picture).renderingMode(.template).foregroundStyle(stencil)
            }
        })
        w.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.3))
        let r = rects(atRest(w))
        #expect(r.count == 2, "\(r)")
        #expect(r.allSatisfy { $0.width <= 41 && $0.height <= 41 }, "\(r)")
    }

    /// Whoever stops the video lets go of the recorder at once; its last segment and its flush still come.
    @Test func AStoppedVideoRecorderFinishesItsSegment() async throws {
        let w = window()
        w.makeKeyAndVisible()
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: dir) }
        var core: SentryCoreRecorder? = SentryCoreRecorder(options: .init(directory: dir, plan: { _ in .mask([]) }))
        weak let gone = core
        let lock = NSLock()
        var flushed = false, segments = 0
        core?.onSegment = { _ in lock.withLock { segments += 1 } }
        core?.start()
        try await Task.sleep(nanoseconds: 1_500_000_000)
        core?.pause()
        core?.flush { lock.withLock { flushed = true } }
        core = nil
        for _ in 0..<100 where !lock.withLock({ flushed }) { try await Task.sleep(nanoseconds: 100_000_000) }
        #expect(lock.withLock { flushed })
        #expect(segments > 0 || ScreenCapturer.keyWindow() == nil, "a test host has no scene, so no window to record")
        for _ in 0..<50 where gone != nil { try await Task.sleep(nanoseconds: 20_000_000) }
        #expect(gone == nil)
    }
}
#endif
