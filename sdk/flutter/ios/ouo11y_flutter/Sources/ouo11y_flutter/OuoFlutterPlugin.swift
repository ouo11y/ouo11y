import Flutter
import UIKit
#if SWIFT_PACKAGE
import ouo11y_flutter_native
#endif

/// The native half of `ouo11y_flutter`: crashes, hangs and the app start from sdk/ios, and the replay
/// queue. The contract is `doc/native-contract.md`. One instance per Flutter engine; the engine that
/// owns the SDK is the only one whose calls do anything. Main thread only.
public final class OuoFlutterPlugin: NSObject, FlutterPlugin, EngineClient {
    private static let ownership = Ownership()
    private static let replay = ReplayFeed()
    /// Everything that reads or writes files for the crash side, in call order.
    private static let io = DispatchQueue(label: "dev.ouo.flutter", qos: .userInitiated)
    /// The previous run's report, until a Dart side has received it.
    private static var pendingReport: String?

    /// On `io`: a crash of this process has a session to go to.
    private static var armed = false

    private let channel: FlutterMethodChannel
    /// On `io`: `screenAt` is set.
    private var screen = false
    /// The engine is gone: its channel must not be called again.
    private var detached = false
    private var attached = false
    /// When this engine could first show something (epoch ms): the start of a warm launch.
    private var screenAt: Double?
    private var observers: [NSObjectProtocol] = []

    public static func register(with registrar: FlutterPluginRegistrar) {
        let channel = FlutterMethodChannel(name: "dev.ouo/flutter", binaryMessenger: registrar.messenger())
        let plugin = OuoFlutterPlugin(channel: channel)
        registrar.addMethodCallDelegate(plugin, channel: channel)
        // Off the main thread: it is busy with the first frame, and a crash there counts too.
        if let queue = registrar.messenger().makeBackgroundTaskQueue?() {
            FlutterMethodChannel(name: "dev.ouo/flutter/early", binaryMessenger: registrar.messenger(), codec: FlutterStandardMethodCodec.sharedInstance(), taskQueue: queue)
                .setMethodCallHandler { [weak plugin] call, result in
                    plugin?.arm(call.arguments as? [String: Any] ?? [:])
                    result(nil)
                }
        }
        // Flutter calls `detachFromEngine(for:)` only on published plugins.
        registrar.publish(plugin)
    }

    private init(channel: FlutterMethodChannel) {
        self.channel = channel
        super.init()
        screenChanged()
        let names = [UIApplication.willEnterForegroundNotification, UIApplication.didBecomeActiveNotification, UIScene.willEnterForegroundNotification, UIScene.didActivateNotification]
        observers = names.map {
            NotificationCenter.default.addObserver(forName: $0, object: nil, queue: .main) { [weak self] _ in self?.screenChanged() }
        }
    }

    deinit {
        observers.forEach { NotificationCenter.default.removeObserver($0) }
    }

    public func detachFromEngine(for registrar: FlutterPluginRegistrar) {
        detached = true
        observers.forEach { NotificationCenter.default.removeObserver($0) }
        observers = []
        channel.setMethodCallHandler(nil)
        giveBack()
    }

    // MARK: ownership

    /// A scene can be on its way to the foreground while the application still says background.
    var hasScreen: Bool {
        UIApplication.shared.applicationState != .background
            || UIApplication.shared.connectedScenes.contains { $0.activationState == .foregroundActive || $0.activationState == .foregroundInactive }
    }

    func ownershipAvailable() {
        send("onOwnershipAvailable", nil)
    }

    private func screenChanged() {
        guard hasScreen else { return }
        if screenAt == nil {
            screenAt = Self.now()
            Self.io.async { self.screen = true }
        }
        Self.ownership.screenArrived(self)
    }

    private func giveBack() {
        if Self.ownership.owner === self { Self.replay.end(.stop) }
        Self.ownership.release(self)
    }

    private func send(_ method: String, _ arguments: Any?) {
        guard !detached else { return }
        channel.invokeMethod(method, arguments: arguments)
    }

    // MARK: calls from Dart

    public func handle(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
        let args = call.arguments as? [String: Any] ?? [:]
        if call.method == "attach" { return attach(args, result) }
        guard Self.ownership.owner === self else { return result(nil) }
        let replay = Self.replay
        switch call.method {
        case "stopCrash":
            Self.io.async {
                Self.stopCrash()
                self.answer(result, true)
            }
        case "installCrash":
            guard let session = Args.string(args["sessionId"]), let startedAt = Args.time(args["startedAtMs"]) else { return result(nil) }
            Self.io.async {
                let ok = Self.installCrash(session, startedAt)
                // One watchdog per process; its report goes to whoever owns the SDK when the hang is over.
                OuoCrash.startHangTracking { report in
                    DispatchQueue.main.async { (Self.ownership.owner as? OuoFlutterPlugin)?.send("onHang", ["report": report]) }
                }
                self.answer(result, ok)
            }
        case "setSession":
            if let session = Args.string(args["sessionId"]), !session.isEmpty, let startedAt = Args.time(args["startedAtMs"]) {
                Self.io.async { OuoCrash.setSession(session, startedAtMs: startedAt) }
            }
            result(nil)
        case "errorContext":
            result(Self.errorContext())
        case "replayStart":
            result(replay.start(args))
        case "replayFrame":
            guard let picture = Picture(pixels: (args["pixels"] as? FlutterStandardTypedData).flatMap { $0.type == .uInt8 ? $0.data : nil }, args: args) else { return result(nil) }
            result(replay.frame(picture))
        case "replayTouch":
            if let touch = Touch(args: args) { replay.touch(touch) }
            result(nil)
        case "replayGap":
            replay.gap()
            result(nil)
        case "replayRotate":
            if let session = Args.string(args["sessionId"]) { replay.rotate(to: session) }
            result(nil)
        case "replayCapture":
            replay.capture(trigger: Args.string(args["trigger"]) ?? "")
            result(nil)
        case "replaySetViewId":
            if let id = Args.string(args["id"]) { replay.setViewId(id) }
            result(nil)
        case "replayEnd":
            replay.end(Args.string(args["reason"]) == ReplayEndReason.sessionEnd.rawValue ? .sessionEnd : .stop)
            result(nil)
        case "replayDiscard":
            replay.discard { self.answer(result, nil) }
        case "replayFlush":
            replay.flush { self.answer(result, nil) }
        case "replayDiagnostics":
            result(replay.diagnostics())
        case "detach":
            giveBack()
            result(nil)
        default:
            result(FlutterMethodNotImplemented)
        }
    }

    /// Answers from another thread, unless the engine is gone by then.
    private func answer(_ result: @escaping FlutterResult, _ value: Any?) {
        DispatchQueue.main.async {
            if !self.detached { result(value) }
        }
    }

    private func attach(_ args: [String: Any], _ result: @escaping FlutterResult) {
        let first: Bool
        switch Self.ownership.attach(self) {
        case .otherEngine: return result(["granted": false, "reason": "other_engine"])
        case .headless: return result(["granted": false, "reason": "headless"])
        case .granted(let f): first = f
        }
        // A hot restart: the Dart side that fed this stream is gone.
        Self.replay.end(.stop)
        // The second runtime of an engine (hot restart) starts now.
        let startedAt = attached ? Self.now() : screenAt ?? Self.now()
        attached = true
        var known: [String: Any] = ["granted": true, "firstAttach": first, "resource": Self.resource(), "simulator": Self.isSimulator]
        if let locale = Locale.preferredLanguages.first { known["locale"] = locale }
        let session = Args.string(args["sessionId"]), sessionStart = Args.time(args["startedAtMs"])
        Self.io.async { [known] in
            var answer = known
            let report = OuoCrash.takePendingReport()
            if first, let session, let sessionStart { _ = Self.installCrash(session, sessionStart) }
            ErrorContext.start()
            answer["directory"] = Self.directory()
            if let start = Self.appStart(startedAt) {
                answer["appStart"] = ["processStartMs": start.startMs, "type": start.type.rawValue, "prewarmed": start.prewarmed]
            }
            DispatchQueue.main.async {
                if let report { Self.pendingReport = report }
                guard !self.detached else { return }
                if let report = Self.pendingReport { answer["pendingReport"] = report }
                Self.pendingReport = nil
                result(answer)
            }
        }
    }

    /// The first Dart start of the process, before its `attach`. Any thread.
    private func arm(_ args: [String: Any]) {
        guard let session = Args.string(args["sessionId"]), let startedAt = Args.time(args["startedAtMs"]) else { return }
        Self.io.async {
            guard self.screen, !Self.armed else { return }
            let report = OuoCrash.takePendingReport()
            _ = Self.installCrash(session, startedAt)
            // `attach` hands it over: its own turn on the main thread comes after this one.
            if let report { DispatchQueue.main.async { Self.pendingReport = report } }
        }
    }

    private static func installCrash(_ session: String, _ startedAt: EpochMillis) -> Bool {
        let ok: Bool
        if armed {
            // Once per process: with another SDK's handlers in between, a second `install` would have
            // theirs and ours call each other for ever.
            ok = OuoCrash.reportURL.path.withCString { ouo_crash_install($0) }
        } else {
            ok = OuoCrash.install()
            armed = true
        }
        if !session.isEmpty { OuoCrash.setSession(session, startedAtMs: startedAt) }
        return ok
    }

    /// The handlers stay, for the same reason; without a path for the report they only pass a crash on.
    private static func stopCrash() {
        guard OuoCrash.isInstalled else { return }
        _ = "".withCString { ouo_crash_install($0) }
        // `run.json` goes on: the next launch drops what it says of this session.
        OuoCrash.setSession("consent-withdrawn", startedAtMs: 0)
    }

    // MARK: device

    private static func now() -> Double { Date().timeIntervalSince1970 * 1000 }

    /// A process iOS started more than this before its first screen (a push, a background task) was not
    /// started for this launch: the Android rule, `AppStart.COLD_WINDOW_MS`.
    private static let coldWindowMs = 10_000.0

    private static func appStart(_ screenAt: Double) -> AppStartInfo? {
        guard let start = OuoVitals.beginRuntime(at: screenAt) else { return nil }
        if start.type == .cold, screenAt - start.startMs > coldWindowMs {
            return AppStartInfo(type: .warm, startMs: screenAt, prewarmed: start.prewarmed)
        }
        return start
    }

    /// The folder of the Dart queue, beside the crash and replay folders and out of the backups.
    private static func directory() -> String {
        var url = OuoCrash.defaultDirectory.deletingLastPathComponent().appendingPathComponent("flutter", isDirectory: true)
        try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? url.setResourceValues(values)
        return url.path
    }

    private static func errorContext() -> [String: Any] {
        var context: [String: Any] = ["networkType": ErrorContext.networkType]
        if let bytes = ErrorContext.memoryFootprintBytes { context["memoryFootprintBytes"] = Int64(clamping: bytes) }
        if let bytes = ErrorContext.memoryAvailableBytes { context["memoryAvailableBytes"] = Int64(clamping: bytes) }
        return context
    }

    private static func resource() -> [String: Any] {
        [
            "os.name": "iOS",
            "os.version": UIDevice.current.systemVersion,
            "device.manufacturer": "Apple",
            "device.model.identifier": ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] ?? machine(),
        ]
    }

    private static var isSimulator: Bool {
        #if targetEnvironment(simulator)
        return true
        #else
        return false
        #endif
    }

    /// `hw.machine`: `iPhone17,1`.
    private static func machine() -> String {
        var info = utsname()
        uname(&info)
        return withUnsafeBytes(of: &info.machine) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
    }
}
