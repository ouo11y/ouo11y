#if canImport(UIKit)
import UIKit
import OuoReplayCore
import OuoReplayObjC
import OuoReplaySentryCore

/// The masking plan of the OTLP replay path, the same for both pixel recorders (ADR-0021
/// decision 5: they mask identically). The frames recorder runs these steps inline with its pacer;
/// the video recorder's core (`SentryCoreRecorder`) asks `plan(_:)` before every render.
///
/// - No look while a view controller transition runs: the screen is between two trees and the
///   pixels the render server last drew may belong to either (`isTransitioning`).
/// - The walk reads the host's overrides from `ReplayMaskRegistry` and marks secure fields; the
///   planner applies the strict rules (PRV-6, PRV-7: a mask inside an unmasked subtree masks, a
///   secure field is always masked).
/// - After the render, `confirm` looks once more: something may have begun to move while it drew.
/// - No plan, no frame (PRV-8): a walk that raised, a masked view on a moving layer, a transition, or a screen that is not at
///   rest (`MaskAgreement`). Until it answers, `plan` is asked on every pass.
final class ReplayMaskPlanner {
    private let planner: RedactionPlanner
    private var agreement = MaskAgreement()
    /// What the last `.mask` covers.
    private var decided: [RedactionPlanner.Area] = []

    init(rules: RedactionRules) {
        var strict = rules
        strict.strict = true
        planner = RedactionPlanner(rules: strict)
    }

    /// Nobody looks any more: what was seen says nothing about the next look.
    func reset() { agreement.reset() }

    /// Main thread.
    func plan(_ view: UIView, now: TimeInterval = ProcessInfo.processInfo.systemUptime) -> OuoMaskPlan {
        guard let window = view as? UIWindow ?? view.window else { return .drop }
        if Self.isTransitioning(window.rootViewController) {
            agreement.reset()
            return .wait
        }
        guard let walk = walk(window) else {
            agreement.reset()
            return .drop
        }
        let areas = planner.areas(for: walk.tree, window: window.bounds)
        switch agreement.look(areas, now: now) {
        case .again: return .again
        case .drop: return .drop
        case .mask(let rects):
            decided = areas ?? []
            return .mask(rects)
        }
    }

    /// Right after the render, on the main thread: whether the plan still holds. If not, the picture may show
    /// masked text beside its rectangle, and is thrown away.
    func confirm(_ view: UIView) -> Bool {
        Self.renewPresentation()
        guard let window = view as? UIWindow ?? view.window, let walk = walk(window),
              let areas = planner.areas(for: walk.tree, window: window.bounds) else { return false }
        return MaskAgreement.same(areas, decided)
    }

    /// Do not remove: without it a look after the render sees nothing new. The first look opened a transaction, and
    /// inside one the presentation layers stay as they were at its start, while the render server goes on and draws
    /// a move that began meanwhile (33 of 998 pictures of a text that leaps, none caught; with it none left of 1,999).
    /// Core Animation has just committed, so this commits nothing of the app's.
    static func renewPresentation() { CATransaction.flush() }

    private func walk(_ window: UIWindow) -> ViewTreeBuilder.Walk? {
        let detail = ViewTreeBuilder.Detail(masks: ReplayMaskRegistry.shared.snapshot())
        var walked: ViewTreeBuilder.Walk?
        let fault = OuoReplayCatch { walked = ViewTreeBuilder.walk(window, detail: detail) }
        return fault == nil ? walked : nil
    }

    /// A push, pop, present or dismiss is running somewhere under `vc`.
    static func isTransitioning(_ vc: UIViewController?) -> Bool {
        guard let vc else { return false }
        if vc.transitionCoordinator != nil { return true }
        return isTransitioning(vc.presentedViewController) || vc.children.contains { isTransitioning($0) }
    }
}
#endif
