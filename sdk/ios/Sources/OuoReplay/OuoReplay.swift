import Foundation
import OuoReplayCore
#if canImport(UIKit)
import UIKit
#endif

/// Public entry point. All calls are safe to make from any thread; the work happens on the main
/// thread because UIKit snapshots require it.
public enum OuoReplay {
    /// Main-thread milliseconds of each capture, by whichever recorder runs (overhead comparison).
    public static let captureStats = CaptureStats()

    private static let otlpLock = NSLock()
    private static var sharedDelivery: ReplayDelivery?
    private static var sharedCredential = ""
    private static var counters: [String: Int] = [:]

    /// The process's one replay queue (two on one folder would send the same files). A start with
    /// another URL, credential or folder closes it and makes a new one.
    static func delivery(_ config: OuoReplayConfig) -> ReplayDelivery {
        otlpLock.lock()
        defer { otlpLock.unlock() }
        if let d = sharedDelivery {
            if d.url == config.otlp.logsUrl, d.directory == config.outboxURL, sharedCredential == config.authorization { return d }
            d.close()
        }
        let d = ReplayDelivery(logsUrl: config.otlp.logsUrl, authorization: config.authorization, directory: config.outboxURL, logger: ReplayLogger(enabled: config.debug))
        sharedDelivery = d
        sharedCredential = config.authorization
        return d
    }

    /// Counts something the SDK dropped or could not do (ERR-7), reported by `diagnostics()`.
    static func count(_ key: String, _ n: Int = 1) {
        otlpLock.withLock { counters[key, default: 0] += n }
    }

    /// Problems found in the start options (a wrong type, a value out of range, a mode this build
    /// does not record): counted, and logged when `debug` is on. Never thrown.
    public static func noteOptionProblems(_ problems: [String], debug: Bool = false) {
        guard !problems.isEmpty else { return }
        count("replay.option_problems", problems.count)
        let logger = ReplayLogger(enabled: debug)
        problems.forEach { logger.warn("option: \($0)") }
    }

    /// Masks the React Native view with this tag (`ReplayMaskRegistry`). The
    /// native equivalents are `.ouoMask()` and the accessibility identifier `ouo-mask`.
    public static func mask(reactTag: Int) {
        ReplayMaskRegistry.shared.mask(reactTag: reactTag)
    }

    /// Shows the React Native view with this tag (and what is inside it) although its class is
    /// masked. A mask inside it still masks, and a secure field is always masked.
    public static func unmask(reactTag: Int) {
        ReplayMaskRegistry.shared.unmask(reactTag: reactTag)
    }

    /// Deletes replay records not yet accepted by the collector and stops the OTLP recorder without
    /// an end record (consent withdrawn, PRV-4). `config` names the folders when they are not the
    /// default ones. `completion` runs when the files are gone.
    public static func discardPending(_ config: OuoReplayConfig? = nil, completion: (() -> Void)? = nil) {
        let finish = {
            let existing = otlpLock.withLock { sharedDelivery }
            if let existing {
                existing.discardPending()
            } else {
                ReplayDelivery.discardPending(in: config?.outboxURL ?? ReplayDelivery.defaultDirectory)
            }
            FileReplayStateStore(url: config?.stateURL ?? FileReplayStateStore.defaultURL).clear()
            completion?()
        }
        #if canImport(UIKit)
        onMain {
            if let r = recorder {
                recorder = nil
                r.discard { finish() }
            } else {
                // A stream a `stop` left ending sends no end record; the files go behind it.
                OTLPReplayRecorder.abandonEnding()
                OTLPReplayRecorder.queue.async(execute: finish)
            }
        }
        #else
        finish()
        #endif
    }

    /// Counters of what replay dropped or could not do in this process (ERR-7), by reason.
    public static func diagnostics() -> [String: Int] {
        var out = otlpLock.withLock { counters }
        out["replay.mask_registry_refused"] = ReplayMaskRegistry.shared.refused
        #if canImport(UIKit)
        let live = recorder?.diagnostics() ?? [:]
        out.merge(live) { $0 + $1 }
        #endif
        return out
    }

    #if canImport(UIKit)
    /// Masks `view` in every frame from now on, whatever the options say.
    public static func mask(_ view: UIView) {
        onMain { ViewTreeBuilder.overrides.setObject(true, forKey: view) }
    }

    /// Shows `view` and what is inside it. A mask inside it still masks, and a secure field always is.
    public static func unmask(_ view: UIView) {
        onMain { ViewTreeBuilder.overrides.setObject(false, forKey: view) }
    }

    /// Changed on the main thread, read from any: the JavaScript thread reads `isRecording`, `mode`,
    /// `recorderKind` and `diagnostics()` without a hop to the main thread (a `main.sync` from it
    /// can deadlock, and waits for whatever the main thread does).
    private static let recorderLock = NSLock()
    private static var currentRecorder: OTLPReplayRecorder?
    private static var recorder: OTLPReplayRecorder? {
        get { recorderLock.withLock { currentRecorder } }
        set { recorderLock.withLock { currentRecorder = newValue } }
    }

    /// Starts the pixel recorder `config.otlp.recorder` names; its replay goes out as OTLP log records
    /// (ADR-0021 decision 5). Calling it again replaces the previous configuration.
    public static func start(_ config: OuoReplayConfig) {
        onMain {
            recorder?.stop()
            let r = OTLPReplayRecorder(config: config, delivery: delivery(config), store: FileReplayStateStore(url: config.stateURL))
            recorder = r
            r.start()
        }
    }

    /// Sends what an earlier run left: its queue, and the stream a crash or a kill left open
    /// (`config.otlp.previousExit`). `start` does it too; this is for a launch that does not record.
    public static func recover(_ config: OuoReplayConfig) {
        onMain {
            guard recorder == nil else { return }
            OTLPReplayRecorder.recover(config, delivery: delivery(config), store: FileReplayStateStore(url: config.stateURL))
        }
    }

    /// Buffer mode (`buffer: { seconds }`): sends the ring and records on as a session.
    /// `trigger` is `error`, `crash`, `anr`, `hang` or `manual`; anything else counts as `manual`.
    /// Does nothing when no buffer is waiting.
    public static func capture(trigger: String) {
        let known = ReplayTrigger(rawValue: trigger)
        if known == nil { count("replay.unknown_trigger") }
        onMain { recorder?.capture(trigger: known ?? .manual) }
    }

    /// The screen the next chunks belong to (`ouo.view.id`).
    public static func setViewId(_ id: String) {
        onMain { recorder?.setViewId(id) }
    }

    /// Stops and ends the stream with `ouo.replay.ended` and this reason.
    public static func stop(reason: ReplayEndReason) {
        onMain {
            recorder?.end(reason)
            recorder = nil
        }
    }

    /// The recorder in use, nil when not started.
    public static var recorderKind: ReplayRecorderKind? { recorder?.kind }

    /// Stops the timer and flushes. Frames are not captured until `resume()`.
    public static func pause() {
        onMain { recorder?.pause() }
    }

    /// Resumes with an immediate frame.
    public static func resume() {
        onMain { recorder?.resume() }
    }

    public static var isRecording: Bool { recorder?.isRecording ?? false }

    /// Flushes the open chunk and drains the upload queue; `completion` runs when done.
    public static func flush(completion: (() -> Void)? = nil) {
        onMain {
            guard let r = recorder else { completion?(); return }
            r.flush(completion: completion)
        }
    }

    /// The session rotated: flushes the old session's chunk, starts a new replay for `newId`.
    public static func sessionDidRotate(newId: String) {
        onMain { recorder?.sessionDidRotate(newId: newId) }
    }

    /// A new screen is showing (a navigation library's route change). In `navigation` mode this is
    /// what takes a frame; in `session` mode it changes nothing.
    public static func screenDidChange() {
        onMain { recorder?.screenDidChange() }
    }

    /// The user sent feedback (mobile SDK spec C10): a frame of the screen as it is now, in every
    /// mode, with reason `feedback`, kept even when the screen did not change.
    public static func frameForFeedback() {
        onMain { recorder?.frameForFeedback() }
    }

    /// The mode the recorder runs in (`auto` resolved for this device), nil when not started.
    public static var mode: ReplayMode? { recorder?.mode }

    /// Stops everything and releases the window observers.
    public static func stop() {
        onMain {
            recorder?.stop()
            recorder = nil
        }
    }

    static func onMain(_ block: @escaping () -> Void) {
        if Thread.isMainThread { block() } else { DispatchQueue.main.async(execute: block) }
    }
    #else
    // macOS / Linux: the capture needs UIKit. The API exists so hosts and `swift build` compile.
    private static var warned = false
    private static func warnOnce() {
        if !warned {
            warned = true
            print("[ouo replay] iOS only: OuoReplay capture is a no-op on this platform")
        }
    }
    public static func start(_ config: OuoReplayConfig) { warnOnce() }
    public static func recover(_ config: OuoReplayConfig) { warnOnce() }
    public static func pause() { warnOnce() }
    public static func resume() { warnOnce() }
    public static var isRecording: Bool { false }
    public static func flush(completion: (() -> Void)? = nil) { warnOnce(); completion?() }
    public static func sessionDidRotate(newId: String) { warnOnce() }
    public static func screenDidChange() { warnOnce() }
    public static func frameForFeedback() { warnOnce() }
    public static var mode: ReplayMode? { nil }
    public static func stop() { warnOnce() }
    public static func capture(trigger: String) { warnOnce() }
    public static func setViewId(_ id: String) { warnOnce() }
    public static func stop(reason: ReplayEndReason) { warnOnce() }
    #endif
}
