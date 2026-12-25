import Foundation
#if canImport(CoreGraphics)
import CoreGraphics
#endif

/// Platform-neutral snapshot of one view, built by walking `UIView.subviews` in the UIKit target
/// (`frameInWindow` = `convert(bounds, to: nil)`). Tests build trees by hand.
public struct ViewNode: Sendable {
    /// Which view or layer this is, the same from one walk to the next.
    public var id = 0
    public var className: String
    /// Superclass names, nearest first, so a `RCTUITextField` (subclass of `UITextField`) is
    /// masked by the `UITextField` rule. Empty when the caller only knows the leaf class.
    public var superclassNames: [String]
    public var frameInWindow: CGRect
    public var hidden: Bool
    public var alpha: CGFloat
    public var accessibilityIdentifier: String?
    /// The layer runs any animation: a view whose model alpha is already 0 may still be fading out
    /// on screen, so it is not skipped as transparent.
    public var animating: Bool
    /// The view may not be where `frameInWindow` says: an animation that can move it (position,
    /// bounds, transform, or one we do not know) runs on its layer, or it is a scroll view being
    /// dragged or decelerating (the screen trails the model by a frame).
    public var moving: Bool
    /// A `CATransition` runs on the layer: the screen shows what was in it before, and the tree has only what is
    /// in it now (`UIView.transition` cross-dissolves). No frame, whatever is inside.
    public var transitioning = false
    /// Where the screen shows it, when that is not `frameInWindow`: it, or something it is in, is on its way.
    /// Only needed where `frameInWindow` is empty or outside the window.
    public var shownFrame: CGRect?
    /// The walk stopped at its depth limit with subviews left unvisited.
    public var truncated: Bool
    public var children: [ViewNode]
    /// A secure text field (`isSecureTextEntry`). Under `RedactionRules.strict` it is masked
    /// whatever the options and the overrides say (PRV-7).
    public var secure: Bool
    /// View-level masking set by the host for this view (the React Native `mask(reactTag)` and
    /// `unmask(reactTag)` or an accessibility identifier), as `ReplayMaskRegistry` resolved it.
    public var maskOverride: MaskOverride?

    public enum MaskOverride: String, Sendable {
        case mask
        case unmask
    }

    public init(
        className: String,
        superclassNames: [String] = [],
        frameInWindow: CGRect,
        hidden: Bool = false,
        alpha: CGFloat = 1,
        accessibilityIdentifier: String? = nil,
        animating: Bool = false,
        moving: Bool = false,
        truncated: Bool = false,
        children: [ViewNode] = [],
        secure: Bool = false,
        maskOverride: MaskOverride? = nil
    ) {
        self.secure = secure
        self.maskOverride = maskOverride
        self.className = className
        self.superclassNames = superclassNames
        self.frameInWindow = frameInWindow
        self.hidden = hidden
        self.alpha = alpha
        self.accessibilityIdentifier = accessibilityIdentifier
        self.animating = animating || moving
        self.moving = moving
        self.truncated = truncated
        self.children = children
    }
}

/// Which classes get redacted (spec: capture rule 4) and the override identifiers.
public struct RedactionRules: Sendable {
    public static let maskIdentifier = "ouo-mask"
    public static let unmaskIdentifier = "ouo-unmask"
    /// SwiftUI's `.ouoUnmask()` only: a view behind content that SwiftUI draws in sibling views. The
    /// rectangles masked by class inside its frame are left out; forced (`ouo-mask`) and cut-off
    /// subtrees stay masked.
    public static let unmaskAreaIdentifier = "ouo-unmask-area"

    /// Text inputs: UIKit entry views plus the React Native input components (`RCTUITextField` /
    /// `RCTUITextView` subclass UIKit's; Fabric wraps them in `RCTTextInputComponentView`).
    /// Governed by `maskInputs`, separately from `maskText`, so a host that opts out of label
    /// masking keeps whatever the user types redacted.
    public static let inputClasses: Set<String> = [
        "UITextField", "UITextView",
        "RCTUITextField", "RCTUITextView", "RCTTextInputComponentView",
    ]
    /// Displayed text: `UILabel` plus the React Native text components (RN renders text with
    /// its own views, not UILabel: Paper `RCTTextView`, Fabric `RCTParagraphComponentView`).
    /// Governed by `maskText`.
    public static let textClasses: Set<String> = [
        "UILabel", "CATextLayer",
        "RCTTextView", "RCTParagraphComponentView", "RCTParagraphTextView",
        // SwiftUI draws text (and symbol images) in these. iOS 26+ also draws the navigation bar's
        // glass with them, so inside system bars (`barClasses`) they are not masked.
        "SwiftUI.CGDrawingView",
        // iOS 26+ navigation bar items (back button title, bar button titles) are wrapped here.
        "_TtCC5UIKit19NavigationButtonBar15ItemWrapperView",
    ]
    public static let imageClasses: Set<String> = [
        "UIImageView", "RCTImageView", "RCTImageComponentView",
        // SwiftUI draws `Image(uiImage:)`, a `Label`'s and a `List` row's symbol in this view (it has
        // `contents`); sentry-cocoa redacts it too. Fails closed on SwiftUI shapes as well.
        "SwiftUI._UIGraphicsView",
    ]
    /// Matched as name suffixes (the mangled name carries a private hash): SwiftUI's vector shapes,
    /// which draw large SF Symbols (`_TtC7SwiftUIP33_…_UIShapeHitTestingView`).
    public static let imageClassSuffixes: [String] = ["_UIShapeHitTestingView"]
    public static let webViewClasses: Set<String> = ["WKWebView"]
    /// Pictures of other views (`snapshotView(afterScreenUpdates:)`): whatever is masked may be in one,
    /// so any rule masks them.
    public static let copyClasses: Set<String> = ["_UIReplicantView"]
    /// System bars: SwiftUI drawing views inside them are bar chrome, not app content.
    public static let barClasses: Set<String> = ["UINavigationBar", "UITabBar", "UIToolbar"]
    static let drawingClasses: Set<String> = ["SwiftUI.CGDrawingView"]
    /// A SwiftUI toolbar item inside a bar (`_TtGC7SwiftUI16UIKitBarItemHostVS_11BarItemView_`): app
    /// content, so its drawing views are masked even inside a bar.
    static let barItemHostMarker = "UIKitBarItemHost"

    /// Labels and React Native text (`textClasses`).
    public var maskText: Bool
    /// Text inputs (`inputClasses`). Independent of `maskText`.
    public var maskInputs: Bool
    public var maskImages: Bool
    public var maskWebViews: Bool
    /// Extra class names the host wants masked.
    public var extraClasses: Set<String>
    /// The masking precedence of the client SDK spec (PRV-6, PRV-7), used by the OTLP replay path:
    /// a secure text field is always masked, and a mask inside an unmasked subtree still masks
    /// (mask wins). False (the default) keeps the behaviour the native SDK shipped with: `ouo-unmask`
    /// opts its whole subtree out.
    public var strict = false

    public init(maskText: Bool = true, maskInputs: Bool = true, maskImages: Bool = true, maskWebViews: Bool = true, extraClasses: Set<String> = []) {
        self.maskText = maskText
        self.maskInputs = maskInputs
        self.maskImages = maskImages
        self.maskWebViews = maskWebViews
        self.extraClasses = extraClasses
    }

    public var maskedClasses: Set<String> {
        var set = extraClasses
        if maskText { set.formUnion(RedactionRules.textClasses) }
        if maskInputs { set.formUnion(RedactionRules.inputClasses) }
        if maskImages { set.formUnion(RedactionRules.imageClasses) }
        if maskWebViews { set.formUnion(RedactionRules.webViewClasses) }
        if !set.isEmpty { set.formUnion(RedactionRules.copyClasses) }
        return set
    }

    /// True when any rule masks (used for the chunk's `masked` flag).
    public var masksAnything: Bool { maskText || maskInputs || maskImages || maskWebViews || !extraClasses.isEmpty }
}

/// Computes the rectangles (window coordinates, points) to paint black before a frame is encoded.
public struct RedactionPlanner: Sendable {
    public var rules: RedactionRules

    public init(rules: RedactionRules = RedactionRules()) {
        self.rules = rules
    }

    /// One thing to mask: where it is, and which view or layer.
    public struct Area: Equatable, Sendable {
        public var id: Int
        public var rect: CGRect
        var byClass = true

        public init(id: Int, rect: CGRect) {
            self.id = id
            self.rect = rect
        }
    }

    /// `window` is the window bounds; rectangles outside it are clipped, empty ones dropped.
    /// Nil means the frame must be dropped (masking fails closed): a rectangle to mask sits on a
    /// layer that is moving, so the pixels the render server drew may be elsewhere.
    public func rects(for root: ViewNode, window: CGRect) -> [CGRect]? {
        self.areas(for: root, window: window)?.map(\.rect)
    }

    /// `rects`, with what each one covers.
    public func areas(for root: ViewNode, window: CGRect) -> [Area]? {
        var out: [Area] = []
        let masked = rules.maskedClasses
        guard visit(root, window: window, masked: masked, moving: false, unmasked: false, bar: .none, into: &out) else { return nil }
        // `.ouoUnmask()` areas: the rectangles masked by class inside them are left out.
        let open = Self.unmaskAreas(root)
        if !open.isEmpty { out.removeAll { r in r.byClass && open.contains { $0.insetBy(dx: -1, dy: -1).contains(r.rect) } } }
        return out
    }

    /// How far something may travel between the picture and the look at the tree, in points: a quick swipe away
    /// makes 20 to 30 in a display frame.
    static let travel: CGFloat = 64

    /// Where the walk is: outside bars, inside a system bar, or inside a SwiftUI item in a bar.
    private enum Bar { case none, bar, item }

    /// False when a masked rectangle is moving, or the screen may still show one that is gone.
    private func visit(_ node: ViewNode, window: CGRect, masked: Set<String>, moving: Bool, unmasked: Bool, bar: Bar, into out: inout [Area]) -> Bool {
        let clipped = node.frameInWindow.intersection(window)
        // UIKit does not clip subviews to their parent's bounds by default, so a zero-sized or
        // off-screen node can still have visible children (React Native paragraph views in
        // navigation bars report an empty frame while their text child draws). Only a node with a
        // visible rectangle of its own can cover its subtree; otherwise keep walking.
        let visible = !(clipped.isNull || clipped.isEmpty)
        // Text that slides out or shrinks away is already where it goes in the tree, and still on the screen.
        let leaving = !visible && node.shownFrame.map { $0.insetBy(dx: -Self.travel, dy: -Self.travel).intersects(window) } ?? false
        // Before every rule and override: what the screen still shows may have been a password or marked to be
        // masked, and it is not in the tree any more. Before `hidden` too: hiding may be what it shows.
        if node.transitioning, visible || leaving || node.frameInWindow.isEmpty { return false }
        // Hidden or transparent views hide their whole subtree, unless still fading out.
        if node.hidden || (node.alpha <= 0.01 && !node.animating) { return true }
        let forced = node.accessibilityIdentifier == RedactionRules.maskIdentifier || node.maskOverride == .mask
        let unmaskHere = !forced && (node.accessibilityIdentifier == RedactionRules.unmaskIdentifier || node.maskOverride == .unmask)
        // Opt-out covers the subtree too (a container marked ouo-unmask shows its labels). Under
        // `strict` the subtree is still walked: a mask or a secure field inside it wins.
        if unmaskHere, !rules.strict { return true }
        let unmasked = unmasked || unmaskHere
        let moving = moving || node.moving
        // A subtree the walk did not finish may hold anything: masked like a matched view.
        var bar = bar
        if bar == .none, Self.isKind(node, RedactionRules.barClasses) { bar = .bar }
        if bar == .bar, node.className.contains(RedactionRules.barItemHostMarker) { bar = .item }
        // Bar chrome drawn by SwiftUI is not content; a SwiftUI toolbar item's drawing is.
        let chrome = bar == .bar && RedactionRules.drawingClasses.contains(node.className)
        let byClass = !unmasked && matches(node, masked) && !chrome
        let secure = rules.strict && node.secure
        if visible || leaving, forced || node.truncated || byClass || secure {
            if moving || leaving { return false }
            var area = Area(id: node.id, rect: clipped)
            area.byClass = !forced && !node.truncated && !secure
            out.append(area)
            // The rectangle covers the subtree: no need to look inside.
            return true
        }
        for child in node.children {
            guard visit(child, window: window, masked: masked, moving: moving, unmasked: unmasked, bar: bar, into: &out) else { return false }
        }
        return true
    }

    private static func unmaskAreas(_ node: ViewNode) -> [CGRect] {
        (node.accessibilityIdentifier == RedactionRules.unmaskAreaIdentifier ? [node.frameInWindow] : []) + node.children.flatMap(unmaskAreas)
    }

    private func matches(_ node: ViewNode, _ masked: Set<String>) -> Bool {
        Self.isKind(node, masked) || (rules.maskImages && RedactionRules.imageClassSuffixes.contains { node.className.hasSuffix($0) })
    }

    static func isKind(_ node: ViewNode, _ classes: Set<String>) -> Bool {
        classes.contains(node.className) || node.superclassNames.contains { classes.contains($0) }
    }

    /// Diagnostic: class names in the tree that look like text or images but matched no rule.
    /// Logged in debug mode so new UIKit / React Native classes can be added to the rules.
    public func unmatchedContentClasses(in root: ViewNode) -> [String] {
        var out = Set<String>()
        let masked = rules.maskedClasses
        func visit(_ node: ViewNode) {
            if node.accessibilityIdentifier == RedactionRules.unmaskIdentifier { return }
            let name = node.className
            let looksLikeContent = ["Text", "Label", "Paragraph", "Image", "Glyph", "Graphics", "Drawing", "Button"].contains { name.contains($0) }
            if looksLikeContent, !matches(node, masked) { out.insert(name) }
            node.children.forEach(visit)
        }
        visit(root)
        return out.sorted()
    }
}

/// When a frame may be drawn. The recorder looks after Core Animation's commit, and `drawHierarchy` still draws
/// what was on the screen before it: text that left, moved or was hidden in the same pass is in the picture and
/// not in the tree. So every run-loop pass looks, and only once all of them saw the same things in the same
/// places for `hold` is the screen what the tree says. Nothing else has to say that something moved: not a
/// programmatic scroll, not SwiftUI up to iOS 26, which moves its layers without an animation.
///
/// The same things, not only the same rectangles: a list that scrolled by one row has those.
public struct MaskAgreement: Sendable {
    public enum Answer: Equatable, Sendable {
        /// Look again on every pass, at the latest at `wakeAt`.
        case again
        /// The screen did not come to rest within `patience`.
        case drop
        case mask([CGRect])
    }

    /// Three display frames.
    public static let hold: TimeInterval = 0.05
    public static let patience: TimeInterval = 0.3
    /// Points something may shift within `hold`: the mask is off by less than that.
    static let slack: CGFloat = 1

    private var began: TimeInterval?
    private var first: (areas: [RedactionPlanner.Area]?, at: TimeInterval) = (nil, 0)

    public init() {}

    /// The time of the look that can decide, nil when none has begun.
    public var wakeAt: TimeInterval? { began == nil ? nil : first.at + Self.hold }

    /// `areas` is nil when a masked view says that it moves.
    public mutating func look(_ areas: [RedactionPlanner.Area]?, now: TimeInterval) -> Answer {
        let start = began ?? now
        if began != nil, let areas, let before = first.areas, Self.same(areas, before) {
            guard now - first.at >= Self.hold else { return .again }
            began = nil
            return .mask(areas.map(\.rect))
        }
        guard now - start < Self.patience else {
            began = nil
            return .drop
        }
        (began, first) = (start, (areas, now))
        return .again
    }

    /// A pass went by without a look.
    public mutating func reset() { began = nil }

    public static func same(_ a: [RedactionPlanner.Area], _ b: [RedactionPlanner.Area]) -> Bool {
        a.count == b.count && zip(a, b).allSatisfy { x, y in
            x.id == y.id && max(abs(x.rect.minX - y.rect.minX), abs(x.rect.minY - y.rect.minY), abs(x.rect.maxX - y.rect.maxX), abs(x.rect.maxY - y.rect.maxY)) <= slack
        }
    }
}
