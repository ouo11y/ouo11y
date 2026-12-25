#if canImport(UIKit)
import UIKit
import OuoReplayCore

/// Walks `UIView.subviews` into the platform-neutral `ViewNode` tree the redaction planner reads,
/// and counts the running layer animations for the capture pacer. Main thread only.
enum ViewTreeBuilder {
    struct Walk {
        let tree: ViewNode
        /// Layer animations running in the visible tree (Sentry defers a capture at 4 or more). A SwiftUI
        /// layer met for the first time counts as so many: whether it moves is known at the next look.
        let animations: Int
    }

    /// Class name and superclass chain per class: the same few dozen classes come back on every
    /// capture, and building their names each time was a large part of the main-thread walk.
    private static var classNames: [ObjectIdentifier: (name: String, superclasses: [String])] = [:]

    /// Animated key paths that change how a layer looks but not where: a mask over such a layer
    /// still covers it. Any other key path (position, bounds, transform, or one we do not know, or
    /// an animation that is not a property animation) counts as moving, so masking fails closed.
    private static let inPlaceKeyPaths: Set<String> = [
        "opacity", "backgroundColor", "contents", "contentsMultiplyColor", "borderColor", "borderWidth", "cornerRadius",
        "shadowOpacity", "shadowColor", "shadowRadius", "shadowOffset", "shadowPath", "filters",
    ]

    /// `OuoReplay.mask(_:)` (true) and `unmask(_:)`, by view. Main thread.
    static let overrides = NSMapTable<UIView, NSNumber>.weakToStrongObjects()

    private static func names(of cls: AnyClass) -> (name: String, superclasses: [String]) {
        let key = ObjectIdentifier(cls)
        if let cached = classNames[key] { return cached }
        var superclasses: [String] = []
        var c: AnyClass? = class_getSuperclass(cls)
        while let s = c, s != UIView.self, s != UIResponder.self, s != NSObject.self {
            superclasses.append(NSStringFromClass(s))
            c = class_getSuperclass(s)
        }
        let entry = (name: NSStringFromClass(cls), superclasses: superclasses)
        classNames[key] = entry
        return entry
    }

    /// The host's overrides from the mask registry.
    struct Detail {
        var masks = ReplayMaskRegistry.Snapshot()
    }

    static func walk(_ window: UIWindow, maxDepth: Int = 64, detail: Detail) -> Walk {
        var animations = 0
        let tree = node(for: window, maxDepth: maxDepth, animations: &animations, detail: detail)
        return Walk(tree: tree, animations: animations)
    }

    // MARK: detail

    private static let reactTagSelector = NSSelectorFromString("reactTag")
    /// Content types that hold a secret whether or not the field hides its characters.
    private static let secretContentTypes: Set<UITextContentType> = [.password, .newPassword, .oneTimeCode, .creditCardNumber]

    /// The React tag of a React Native view: Paper keeps it in `reactTag`, Fabric in `tag`. Under
    /// Fabric every component view descends from `RCTViewComponentView`, also those whose own class
    /// is not `RCT…` (Expo module views, react-native-svg, WebView), so the class chain decides,
    /// not the name: a host's `mask(ref)` on such a view masks it as on Android. A plain UIKit
    /// view's `tag` is the app's own number, not a React tag, and is not read.
    private static func reactTag(of view: UIView, names: (name: String, superclasses: [String])) -> Int? {
        if view.responds(to: reactTagSelector), let n = view.perform(reactTagSelector)?.takeUnretainedValue() as? NSNumber {
            return n.intValue
        }
        guard view.tag > 0 else { return nil }
        return names.name.hasPrefix("RCT") || names.superclasses.contains(where: { $0.hasPrefix("RCT") }) ? view.tag : nil
    }

    /// The text field or text view behind an input node (React Native's Fabric input wraps it), and
    /// whether what it holds is a secret (PRV-7).
    private static func input(of view: UIView, names: (name: String, superclasses: [String])) -> (field: UIView, secure: Bool)? {
        func describe(_ v: UIView) -> (field: UIView, secure: Bool)? {
            if let f = v as? UITextField {
                return (f, f.isSecureTextEntry || f.textContentType.map(secretContentTypes.contains) ?? false)
            }
            if let t = v as? UITextView {
                return (t, t.isSecureTextEntry || t.textContentType.map(secretContentTypes.contains) ?? false)
            }
            return nil
        }
        if let own = describe(view) { return own }
        guard RedactionRules.inputClasses.contains(names.name) || names.superclasses.contains(where: RedactionRules.inputClasses.contains) else { return nil }
        for sub in view.subviews {
            if let inner = describe(sub) { return inner }
        }
        return (view, false)
    }

    private static func hasTextLayer(_ view: UIView) -> Bool {
        guard let layers = view.layer.sublayers, layers.count > view.subviews.count else { return false }
        return layers.contains { $0 is CATextLayer }
    }

    /// What a layer shows by itself, as the classes the rules know: text, or an image set as its `contents`.
    /// An image that is stretched (`contentsCenter`) is decoration: React Native draws borders that way.
    private static func drawn(by layer: CALayer) -> [String] {
        if layer is CATextLayer { return ["CATextLayer"] }
        guard let contents = layer.contents, layer.contentsCenter == CGRect(x: 0, y: 0, width: 1, height: 1),
              CFGetTypeID(contents as CFTypeRef) == CGImage.typeID else { return [] }
        return ["UIImageView"]
    }

    private static func maskOverride(of view: UIView, names: (name: String, superclasses: [String]), detail: Detail) -> ViewNode.MaskOverride? {
        let named = detail.masks.override(reactTag: reactTag(of: view, names: names), accessibilityIdentifier: view.accessibilityIdentifier)
        guard named != .mask, overrides.count > 0, let mask = overrides.object(forKey: view)?.boolValue else { return named }
        return mask ? .mask : .unmask
    }

    /// A layer that no view owns. Built with the SDK of iOS 26 or later, SwiftUI draws text, images
    /// and shapes in such layers, beside the views of the same hosting view. They get the names its views had, so
    /// the rules are the same. What it draws in a way we do not know is taken for an image: masking fails closed.
    /// An image an app put in a layer is masked as in an image view. So is the layer of a view that is not in
    /// the tree (its layer was added, not itself), by that view's class. `inside` is the view whose subviews are
    /// walked: those have their nodes already.
    private static func drawing(_ layer: CALayer, in view: UIView, animations: inout Int, detail: Detail) -> ViewNode? {
        let owner = (layer.delegate as? UIView).flatMap { $0.layer === layer ? $0 : nil }
        if let owner, owner.superview === view { return nil }
        let keys = layer.isHidden ? [] : (layer.animationKeys() ?? [])
        animations += keys.count
        let children = layer.isHidden ? [] : (layer.sublayers ?? []).compactMap { drawing($0, in: view, animations: &animations, detail: detail) }
        let ownerNames = owner.map { names(of: type(of: $0)) }
        return ViewNode(
            className: ownerNames?.name ?? drawingClass(layer),
            superclassNames: (ownerNames?.superclasses ?? []) + drawn(by: layer),
            frameInWindow: view.convert(layer.convert(layer.bounds, to: view.layer), to: nil),
            hidden: layer.isHidden,
            // At any opacity: SwiftUI starts a fade at 0.003, and the next frame may be on the screen already.
            alpha: opacity(layer) > 0 ? 1 : 0,
            accessibilityIdentifier: owner?.accessibilityIdentifier,
            animating: !keys.isEmpty,
            moving: !layer.isHidden && (isSwiftUI(layer) ? movesInSwiftUI(layer, keys, animations: &animations) : moves(layer, keys)),
            children: children,
            secure: owner.flatMap { input(of: $0, names: ownerNames!)?.secure } ?? false,
            maskOverride: owner.flatMap { maskOverride(of: $0, names: ownerNames!, detail: detail) }
        )
    }

    private static func isSwiftUI(_ layer: CALayer) -> Bool {
        names(of: type(of: layer)).name.contains("SwiftUI") || layer.delegate.map { names(of: type(of: $0)).name.contains("SwiftUI") } ?? false
    }

    private static func drawingClass(_ layer: CALayer) -> String {
        let name = names(of: type(of: layer)).name
        guard isSwiftUI(layer) else { return name }
        if name.contains("CGDrawingLayer") { return "SwiftUI.CGDrawingView" }
        let plain = type(of: layer) == CALayer.self || layer is CAGradientLayer || layer is CATransformLayer || name == "CABackdropLayer"
        return plain && layer.contents == nil ? name : "SwiftUI._UIGraphicsView"
    }

    /// `moves`, for a layer SwiftUI places. Up to iOS 26 it moves the model on every frame, with no animation
    /// and nothing in the presentation, and the render lags it: the layer is watched, like a scroll view. One
    /// that was not watched yet counts as moving.
    private static func movesInSwiftUI(_ layer: CALayer, _ keys: [String], animations: inout Int) -> Bool {
        let motion = LayerMotion.look(layer, slack: LayerMotion.slack, now: ProcessInfo.processInfo.systemUptime)
        if motion == .new { animations += 4 }
        return motion != .still || moves(layer, keys)
    }

    private static func moves(_ layer: CALayer, _ keys: [String]) -> Bool {
        displaced(layer) || keys.contains { key in
            guard let path = (layer.animation(forKey: key) as? CAPropertyAnimation)?.keyPath else { return true }
            return !inPlaceKeyPaths.contains(path)
        }
    }

    /// How opaque the layer is, by the model or on the screen, whichever is more: a SwiftUI
    /// transition fades in the render tree only.
    private static func opacity(_ layer: CALayer) -> CGFloat {
        CGFloat(max(layer.opacity, layer.presentation()?.opacity ?? 0))
    }

    /// Whether the screen shows the layer somewhere else than the model says. SwiftUI moves layers in the render
    /// tree only: `offset`, `matchedGeometryEffect` and `.transition(.move)` leave no animation on them.
    private static func displaced(_ layer: CALayer) -> Bool {
        guard let shown = layer.presentation() else { return false }
        let p = shown.position, q = layer.position, b = shown.bounds, c = layer.bounds
        return max(abs(p.x - q.x), abs(p.y - q.y), abs(b.minX - c.minX), abs(b.minY - c.minY), abs(b.width - c.width), abs(b.height - c.height)) > 0.5
            || !CATransform3DEqualToTransform(shown.transform, layer.transform)
    }

    private static func node(for view: UIView, maxDepth: Int, animations: inout Int, detail: Detail) -> ViewNode {
        let names = names(of: type(of: view))
        let secure = input(of: view, names: names)?.secure ?? false
        let frame = view.convert(view.bounds, to: nil)
        let layer = view.layer
        let keys = view.isHidden ? [] : (layer.animationKeys() ?? [])
        // A hidden or transparent view hides its subtree: the planner skips it, so do not walk it.
        // A transparent one that still animates may be fading out on screen: walked and masked.
        let alpha = opacity(layer)
        let invisible = view.isHidden || (alpha <= 0.01 && keys.isEmpty)
        animations += keys.count
        // The view SwiftUI puts a UIKit view in moves the same way.
        var moving = !view.isHidden && names.name.contains("SwiftUI") ? movesInSwiftUI(layer, keys, animations: &animations) : moves(layer, keys)
        // Scrolling moves content without an animation, and the screen shows the previous offset.
        if let scroll = view as? UIScrollView {
            if scroll.isDragging || scroll.isDecelerating { moving = true }
            if !view.isHidden, LayerMotion.look(layer, slack: 0, now: ProcessInfo.processInfo.systemUptime) == .moving { moving = true }
        }
        var children: [ViewNode] = []
        var truncated = false
        if !invisible {
            // `subviews` also has a view whose layer was added without it. It does not know where it is: below.
            let subviews = view.subviews.filter { $0.superview === view }
            if maxDepth > 0 {
                children = subviews.map { node(for: $0, maxDepth: maxDepth - 1, animations: &animations, detail: detail) }
            } else {
                truncated = !subviews.isEmpty
            }
            // Layers without a view, when there are more than the subviews' own.
            if let layers = layer.sublayers, layers.count > subviews.count {
                children += layers.compactMap { drawing($0, in: view, animations: &animations, detail: detail) }
            }
        }
        // An image view without an image (UIKit bar backgrounds, placeholders) carries no user
        // content; reporting it as a plain view keeps whole navigation bars from being redacted.
        var className = names.name
        if let imageView = view as? UIImageView, imageView.image == nil, imageView.highlightedImage == nil,
           imageView.animationImages == nil, imageView.highlightedAnimationImages == nil {
            className = "UIView"
        }
        return ViewNode(
            className: className,
            // Text a view draws in a layer of its own.
            superclassNames: names.superclasses + drawn(by: layer) + (hasTextLayer(view) ? ["CATextLayer"] : []),
            frameInWindow: frame,
            hidden: view.isHidden,
            alpha: alpha,
            accessibilityIdentifier: view.accessibilityIdentifier,
            animating: !keys.isEmpty,
            moving: moving,
            truncated: truncated,
            children: children,
            secure: secure,
            maskOverride: maskOverride(of: view, names: names, detail: detail)
        )
    }
}

/// Whether a layer is moving right now, when nothing on it says so. A programmatic scroll
/// (`setContentOffset(_:animated: true)`) moves the offset from a display link, and SwiftUI up to iOS 26 moves
/// its layers so: no animation, not dragging, not decelerating, the presentation layer equal to the model, yet
/// the render lags the model by a frame, so text slid out from under its mask (found by the `pixel/video` leak
/// measurement, in both pixel recorders). The layers a walk meets are sampled once per main run-loop pass (an
/// observer before Core Animation's commit); one that moved within `settle` is moving, so masked content in it
/// drops the frame. Main thread.
enum LayerMotion {
    enum State { case new, still, moving }

    static let settle: TimeInterval = 0.1
    /// Points a SwiftUI layer may shift within `settle`: a clock whose digits change width is not moving.
    static let slack: CGFloat = 4

    private final class Track {
        let slack: CGFloat
        var position: CGPoint, bounds: CGRect, transform: CATransform3D
        var since: TimeInterval
        var movedAt: TimeInterval?

        init(_ layer: CALayer, slack: CGFloat, now: TimeInterval) {
            self.slack = slack
            (position, bounds, transform, since) = (layer.position, layer.bounds, layer.transform, now)
        }

        func sample(_ layer: CALayer, now: TimeInterval) {
            let p = layer.position, b = layer.bounds, t = layer.transform
            let shift = max(abs(p.x - position.x), abs(p.y - position.y), abs(b.minX - bounds.minX), abs(b.minY - bounds.minY), abs(b.width - bounds.width), abs(b.height - bounds.height))
            let moved = shift > slack || !CATransform3DEqualToTransform(t, transform)
            guard moved || now - since > settle else { return }
            (position, bounds, transform, since) = (p, b, t, now)
            if moved { movedAt = now }
        }
    }

    private static let tracks = NSMapTable<CALayer, Track>.weakToStrongObjects()
    private static var observer: CFRunLoopObserver?

    static func look(_ layer: CALayer, slack: CGFloat, now: TimeInterval) -> State {
        guard let track = tracks.object(forKey: layer) else {
            tracks.setObject(Track(layer, slack: slack, now: now), forKey: layer)
            installIfNeeded()
            return .new
        }
        track.sample(layer, now: now)
        guard let at = track.movedAt else { return .still }
        return now - at < settle ? .moving : .still
    }

    /// Removes the run-loop observer and forgets every layer: capture stopped, nothing samples them until the
    /// next walk installs it again.
    static func stop() {
        if let observer {
            CFRunLoopRemoveObserver(CFRunLoopGetMain(), observer, .commonModes)
            self.observer = nil
        }
        tracks.removeAllObjects()
    }

    /// One observer while capture runs (`stop()` removes it); the table's keys are weak, so a gone layer costs
    /// nothing.
    private static func installIfNeeded() {
        guard observer == nil else { return }
        let o = CFRunLoopObserverCreateWithHandler(nil, CFRunLoopActivity.beforeWaiting.rawValue, true, 0) { _, _ in
            let now = ProcessInfo.processInfo.systemUptime
            for case let layer as CALayer in tracks.keyEnumerator().allObjects { tracks.object(forKey: layer)?.sample(layer, now: now) }
        }
        CFRunLoopAddObserver(CFRunLoopGetMain(), o, .commonModes)
        observer = o
    }
}
#endif
