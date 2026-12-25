import Foundation
import OuoCrash
import OuoReplay
import OuoVitals
import QuartzCore
#if canImport(UIKit)
import UIKit
#endif

/// The running SDK: `Core` with what the platform gives it (UIKit, OuoCrash, OuoVitals, OuoReplay, the
/// `URLSession` hook). One at a time per process.
final class Runtime: @unchecked Sendable {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var running: Runtime?
    nonisolated(unsafe) private static var starting = false
    nonisolated(unsafe) private static var broken = false
    /// Left when the runtime made last has sent what it had when it was shut down.
    nonisolated(unsafe) private static var last = DispatchGroup()

    static var current: Runtime? { lock.withLock { running } }

    /// False when one runs, or the SDK turned itself off in this process.
    static func start(_ settings: Settings, directory: URL, hooks: Core.Hooks = Core.Hooks()) -> Bool {
        let free = lock.withLock { () -> Bool in
            guard running == nil, !starting, !broken else { return false }
            starting = true
            return true
        }
        guard free else { return false }
        let r = Runtime(settings, directory: directory, hooks: hooks, before: lock.withLock { last })
        // Before the hooks are in: the first callback finds it.
        lock.withLock {
            running = r
            last = r.done
            starting = false
        }
        r.core.guardian.run("start") { r.begin() }
        return true
    }

    static func shutdown(completion: @escaping () -> Void) {
        let r = lock.withLock { () -> Runtime? in
            defer { running = nil }
            return running
        }
        guard let r else { return completion() }
        r.unhook()
        r.replay?.end()
        r.core.shutdown {
            r.finish()
            completion()
        }
    }

    let core: Core
    private(set) var replay: ReplayControl?
    private let settings: Settings
    private let hookLock = NSLock()
    private var unhooked = false
    /// Left when this one sent its last; the next one waits for it (`Core.before`).
    private let done = DispatchGroup()
    private let finished = OnceFlag()
    #if canImport(UIKit)
    private let lifecycle = Lifecycle()
    private let taps: TapTracking?
    #endif

    private init(_ settings: Settings, directory: URL, hooks base: Core.Hooks, before: DispatchGroup) {
        self.settings = settings
        done.enter()
        var hooks = base
        #if canImport(UIKit)
        taps = settings.taps ? TapTracking(labels: settings.tapLabels) : nil
        hooks.frameStats = { OuoVitals.frameStats() }
        // The frame's time on the SDK's clock, so a TTID never mixes two clocks.
        hooks.nextFrame = { cb in OuoVitals.nextFrame { cb(Runtime.epoch($0)) } }
        #endif
        hooks.deviceContext = {
            var a: Attributes = ["network.connection.type": .string(ErrorContext.networkType)]
            if let f = ErrorContext.memoryFootprintBytes { a["ouo.memory.app_bytes"] = .int(Int64(clamping: f)) }
            if let m = ErrorContext.memoryAvailableBytes { a["ouo.memory.available_bytes"] = .int(Int64(clamping: m)) }
            return a
        }
        core = Core(settings: settings, directory: directory, hooks: hooks, after: before)
        replay = ReplayControl(settings, resource: core.resource, logsURL: core.exporter.logsURL, guardian: core.guardian, after: hooks.after) { [weak core] in core?.replayHidden($0) }
        let crashes = settings.nativeCrashes
        core.connect { [weak self, replay] h in
            h.sessionChanged = { rec in
                if crashes { OuoCrash.setSession(rec.id, startedAtMs: Int64(rec.startedAt.rounded())) }
                replay?.sessionChanged(rec)
            }
            if crashes { h.crashContext = { OuoCrash.setContext($0) } }
            h.opened = { replay?.open(crashed: $0) }
            h.screenChanged = { replay?.screenChanged(path: $0, viewId: $1) }
            h.unhandled = { replay?.capture($0) }
            h.replayDrops = { replay?.takeDrops() ?? [] }
            h.consentChanged = { self?.consentChanged(telemetry: $0, replay: $1) }
            h.disabled = { self?.disabled() }
        }
    }

    private func begin() {
        let background = LaunchRole.isBackground(LaunchRole.current())
        // An SDK started while the app is in use did not see its start.
        let late = Host.isActive
        let appStart = settings.vitals && !late ? OuoVitals.beginRuntime(at: core.now()) : nil
        let crashes = settings.nativeCrashes
        consentChanged(telemetry: !settings.consentRequired, replay: core.replayAllowed)
        core.start(background: background, appStart: appStart) {
            crashes ? OuoCrash.takePendingReport().flatMap(NativeReport.parse) : nil
        }
        Core.io.async { ErrorContext.start() }
        if settings.vitals { OuoVitals.startFrameTracking() }
        if settings.traceRequests { URLSessionHook.install { task in Ouo.with("network") { $0.core.taskWillResume(task) } } }
        #if canImport(UIKit)
        lifecycle.install()
        if settings.vitals, !background, !late {
            OuoVitals.nextFrame { t in Ouo.with("first frame") { $0.core.firstFrame(Runtime.epoch(t)) } }
        }
        if settings.screens { ScreenTracking.install() }
        // Not now: in `App.init` there is no UIApplication yet.
        DispatchQueue.main.async { [weak self] in self?.whileHooked { self?.taps?.install() } }
        #endif
    }

    private func whileHooked(_ body: () -> Void) {
        guard !hookLock.withLock({ unhooked }) else { return }
        core.guardian.run("hooks", body)
    }

    /// Crash and hang capture only while telemetry is allowed: both keep files.
    private func consentChanged(telemetry: Bool, replay allowed: Bool?) {
        if let replay {
            replay.setAllowed(allowed)
        } else if allowed == false {
            // Replay is off in this version of the app: what an earlier one recorded goes all the same.
            OuoReplay.discardPending()
        }
        if telemetry {
            if settings.nativeCrashes {
                OuoCrash.install(diskQueue: Core.io)
                if OuoCrash.installedAfterAnother { Log(enabled: settings.debug).warn("another crash reporter started before ouo: start ouo first, or it misses crashes") }
            }
            if settings.hangs { OuoCrash.startHangTracking { report in Ouo.with("hang") { $0.core.hang(report) } } }
        } else {
            stopCrashes()
            if core.consentDenied { Core.io.async { OuoCrash.discardReports() } }
        }
    }

    private func stopCrashes() {
        if settings.hangs { OuoCrash.stopHangTracking() }
        if settings.nativeCrashes { OuoCrash.uninstall(diskQueue: Core.io) }
    }

    /// Everything that calls into the SDK goes. Swizzled methods stay and pass through: undoing one
    /// would cut off whoever swizzled after us.
    private func unhook() {
        let first = hookLock.withLock { () -> Bool in
            defer { unhooked = true }
            return !unhooked
        }
        guard first else { return }
        URLSessionHook.install(nil)
        stopCrashes()
        Core.io.async { ErrorContext.stop() }
        OuoVitals.stopFrameTracking()
        #if canImport(UIKit)
        lifecycle.remove()
        if let taps { Host.onMain { taps.remove() } }
        #endif
    }

    private func disabled() {
        Self.lock.withLock {
            Self.broken = true
            if Self.running === self { Self.running = nil }
        }
        unhook()
        replay?.end()
        finish()
    }

    /// Once: the SDK may turn itself off while it shuts down.
    private func finish() { finished.once { done.leave() } }

    func flush(completion: @escaping () -> Void) {
        let group = DispatchGroup()
        group.enter()
        core.flush { group.leave() }
        if let replay {
            group.enter()
            replay.flush { group.leave() }
        }
        group.notify(queue: .global(qos: .utility), execute: completion)
    }

    /// A display time (`CACurrentMediaTime`'s clock) on the SDK's clock.
    static func epoch(_ t: CFTimeInterval) -> Double { SteadyClock.nowMs() + (t - CACurrentMediaTime()) * 1000 }

    /// Tests: what `broken` and `running` say goes back to a fresh process.
    static func resetForTests() { lock.withLock { (running, starting, broken) = (nil, false, false) } }
}

/// The app, when there is one: none before `UIApplicationMain` (`App.init`) and in an extension.
enum Host {
    #if canImport(UIKit)
    static var app: UIApplication? {
        let sel = NSSelectorFromString("sharedApplication")
        guard UIApplication.responds(to: sel) else { return nil }
        return UIApplication.perform(sel)?.takeUnretainedValue() as? UIApplication
    }

    /// Known on the main thread only.
    static var isActive: Bool { Thread.isMainThread && app?.applicationState == .active }
    #else
    static var isActive: Bool { false }
    #endif

    static func onMain(_ body: @escaping () -> Void) {
        if Thread.isMainThread { body() } else { DispatchQueue.main.async(execute: body) }
    }
}

/// Whether iOS launched the process for the user or in the background (a background fetch, a push,
/// a location event): a background launch has no session until the app is used, and no app start.
/// Decided from the task's role, which the system sets when it launches the process (what Datadog
/// reads too). Not from `applicationState`: in an app with scenes (every new Xcode project, every
/// SwiftUI `App`) it is `.background` in `didFinishLaunching` even when the user tapped the icon.
enum LaunchRole {
    /// `task_category_policy.role`, nil when the kernel does not answer.
    static func current() -> Int32? {
        var policy = task_category_policy_data_t()
        var count = mach_msg_type_number_t(MemoryLayout<task_category_policy_data_t>.size / MemoryLayout<integer_t>.size)
        var getDefault: boolean_t = 0
        let kr = withUnsafeMutablePointer(to: &policy) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
                task_policy_get(mach_task_self_, task_policy_flavor_t(TASK_CATEGORY_POLICY), $0, &count, &getDefault)
            }
        }
        return kr == KERN_SUCCESS ? policy.role.rawValue : nil
    }

    /// Background only for the roles the system gives background launches; a foreground launch, an
    /// unknown role or no answer count as a launch for the user (the common case, and what keeps
    /// app start and the first screen's TTID).
    static func isBackground(_ role: Int32?) -> Bool {
        guard let role else { return false }
        return [TASK_BACKGROUND_APPLICATION, TASK_DARWINBG_APPLICATION, TASK_NONUI_APPLICATION].map(\.rawValue).contains(role)
    }
}

#if canImport(UIKit)
/// The app's lifecycle notifications: `app.lifecycle`, the background rule of sessions, and the flush
/// on background, inside a background task so the requests get time to leave.
final class Lifecycle: @unchecked Sendable {
    private let lock = NSLock()
    private var observers: [NSObjectProtocol] = []

    func install() {
        let center = NotificationCenter.default
        func on(_ name: Notification.Name, _ body: @escaping (Core) -> Void) {
            let o = center.addObserver(forName: name, object: nil, queue: nil) { _ in Ouo.with("lifecycle") { body($0.core) } }
            lock.withLock { observers.append(o) }
        }
        on(UIApplication.willResignActiveNotification) { $0.willResignActive() }
        on(UIApplication.didBecomeActiveNotification) { $0.didBecomeActive() }
        on(UIApplication.didEnterBackgroundNotification) { c in
            // The task first, so the one flush (disk, then the network) runs inside it.
            let task = BackgroundTask()
            c.didEnterBackground { DispatchQueue.main.async { task.end() } }
        }
        // The first unlock after a reboot: files a background launch could not read.
        on(UIApplication.protectedDataDidBecomeAvailableNotification) { $0.protectedDataAvailable() }
    }

    func remove() {
        let all = lock.withLock { () -> [NSObjectProtocol] in
            defer { observers = [] }
            return observers
        }
        all.forEach(NotificationCenter.default.removeObserver)
    }
}

/// Main thread.
private final class BackgroundTask {
    private var id = UIBackgroundTaskIdentifier.invalid

    /// UIKit holds the handler, and so this, until the task ends: iOS kills an app whose task nobody ends.
    init() { id = Host.app?.beginBackgroundTask(withName: "ouo.flush") { self.end() } ?? .invalid }

    func end() {
        guard id != .invalid else { return }
        Host.app?.endBackgroundTask(id)
        id = .invalid
    }
}
#endif
