#if canImport(SwiftUI) && canImport(UIKit)
import OuoReplayCore
import SwiftUI
import UIKit

public extension View {
    /// This view is a screen (C7, C4): `navigation` and its TTID when it appears. SwiftUI screens
    /// are not view controllers of the app, so the automatic tracking does not see them.
    func ouoScreen(_ name: String) -> some View {
        onAppear { Ouo.trackNavigation(name) }
    }

    /// Names taps on this view: `ui.tap` with this target. SwiftUI does not tell UIKit what a control
    /// is, so without it a tap reads as the hosting view.
    func ouoTapTarget(_ name: String) -> some View {
        background(OuoTapTarget(name: name))
    }

    /// Replay masks this view's area whatever the masking options say (C8): an `ouo-mask` marker
    /// view behind it, which the redaction planner covers.
    func ouoMask() -> some View {
        background(OuoMarker(identifier: RedactionRules.maskIdentifier))
    }

    /// Replay shows this view's area unmasked, whatever the options mask inside it (not what
    /// `.ouoMask()` forces): an `ouo-unmask-area` marker view behind it.
    func ouoUnmask() -> some View {
        background(OuoMarker(identifier: RedactionRules.unmaskAreaIdentifier))
    }
}

/// An empty, untouchable `UIView` carrying a replay marker identifier, sized like the view it backs.
struct OuoMarker: UIViewRepresentable {
    let identifier: String

    func makeUIView(context: Context) -> UIView {
        let v = UIView()
        v.accessibilityIdentifier = identifier
        v.isUserInteractionEnabled = false
        v.backgroundColor = .clear
        v.isAccessibilityElement = false
        return v
    }

    func updateUIView(_ uiView: UIView, context: Context) {}
}

/// The marker behind `.ouoTapTarget`: where a named view is, nothing else.
final class OuoTapMarker: UIView {
    private static let all = NSHashTable<OuoTapMarker>.weakObjects()
    var name = ""

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window == nil { Self.all.remove(self) } else { Self.all.add(self) }
    }

    /// The names at `point` (window coordinates), the smallest view first: only on the screen that
    /// was touched, not on one below a sheet.
    static func targets(at point: CGPoint, touched: UIView) -> [String] {
        all.allObjects.compactMap { m -> (String, CGFloat)? in
            guard !m.name.isEmpty, m.window === touched.window, !m.isHidden else { return nil }
            let frame = m.convert(m.bounds, to: nil)
            guard frame.contains(point), let screen = m.controllerView, touched.isDescendant(of: screen) else { return nil }
            return (m.name, frame.width * frame.height)
        }.sorted { $0.1 < $1.1 }.map(\.0)
    }

    private var controllerView: UIView? {
        var r: UIResponder? = self
        while let cur = r {
            if let vc = cur as? UIViewController { return vc.view }
            r = cur.next
        }
        return nil
    }
}

struct OuoTapTarget: UIViewRepresentable {
    let name: String

    func makeUIView(context: Context) -> OuoTapMarker {
        let v = OuoTapMarker()
        v.isUserInteractionEnabled = false
        v.backgroundColor = .clear
        v.isAccessibilityElement = false
        return v
    }

    func updateUIView(_ v: OuoTapMarker, context: Context) { v.name = name }
}
#endif
