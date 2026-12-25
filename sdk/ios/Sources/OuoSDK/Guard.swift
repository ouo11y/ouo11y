import Foundation
import OuoReplayObjC

/// Keeps the SDK's failures away from the app (client SDK spec ERR-1, ERR-6; ADR-0034): every entry
/// point, hook and callback runs in `run`. An Objective-C exception raised inside is caught and
/// counted; after `threshold` of them the SDK is off for the rest of the process and `onDisable`
/// runs once. (Swift traps cannot be caught: the SDK's own code avoids what can trap.)
///
/// Never called while a lock of the SDK is held: an exception would leave it locked.
final class Guard: @unchecked Sendable {
    static let defaultThreshold = 20
    /// Fault injection: called with the seam's name before its body. For the tests, which build Debug.
    #if DEBUG
    private static let injectLock = NSLock()
    nonisolated(unsafe) private static var injected: ((String) -> Void)?
    static var inject: ((String) -> Void)? {
        get { injectLock.withLock { injected } }
        set { injectLock.withLock { injected = newValue } }
    }
    #else
    static let inject: ((String) -> Void)? = nil
    #endif

    private let threshold: Int
    private let log: Log
    private let lock = NSLock()
    private var errors = 0
    private var off = false
    private var disable: (() -> Void)?

    init(threshold: Int = Guard.defaultThreshold, log: Log = Log(enabled: false)) {
        self.threshold = max(1, threshold)
        self.log = log
    }

    /// Runs once, when the threshold is reached, on the thread of the last error.
    func onDisable(_ body: @escaping () -> Void) { lock.withLock { disable = body } }

    var disabled: Bool { lock.withLock { off } }
    var errorCount: Int { lock.withLock { errors } }

    /// Runs `body`; false when the SDK is off or the body raised.
    @discardableResult
    func run(_ seam: String, _ body: () -> Void) -> Bool {
        guard !disabled else { return false }
        guard let reason = OuoReplayCatch({
            Guard.inject?(seam)
            body()
        }) else { return true }
        failed(seam, reason)
        return false
    }

    func value<T>(_ seam: String, _ fallback: T, _ body: () -> T) -> T {
        var out = fallback
        run(seam) { out = body() }
        return out
    }

    /// Runs a callback of the app (`beforeSend`, a screen's name): an exception is contained and
    /// logged, and not counted as the SDK's.
    func host(_ what: String, _ body: () -> Void) -> Bool {
        guard let reason = OuoReplayCatch(body) else { return true }
        log.warn("\(what) raised an exception: \(reason)")
        return false
    }

    func failed(_ seam: String, _ reason: String) {
        log.warn("internal error in \(seam): \(reason)")
        let last: (() -> Void)? = lock.withLock {
            errors += 1
            guard errors >= threshold, !off else { return nil }
            off = true
            defer { disable = nil }
            return disable
        }
        if let last { _ = OuoReplayCatch(last) }
    }
}
