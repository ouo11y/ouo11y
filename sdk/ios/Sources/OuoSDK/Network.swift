import Foundation
import ObjectiveC

/// `URLSession` instrumentation by swizzling `-[NSURLSessionTask resume]`, the one call every task goes
/// through (completion handlers, delegates, `async` APIs, any session): the hook sees the task before
/// it starts, can replace its `currentRequest` with one that carries `traceparent` (what sentry-cocoa
/// does), and observes `state` to learn the answer. Background sessions are left alone: their tasks
/// outlive the process.
enum URLSessionHook {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var done = Set<ObjectIdentifier>()
    nonisolated(unsafe) private static var checked = false
    nonisolated(unsafe) private static var handler: ((URLSessionTask) -> Void)?
    nonisolated(unsafe) private static var marker = 0

    /// Swizzles once per process; later calls only replace the handler (nil: pass through).
    static func install(_ onResume: ((URLSessionTask) -> Void)?) {
        let first = lock.withLock { () -> Bool in
            handler = onResume
            guard onResume != nil, !checked else { return false }
            checked = true
            return true
        }
        guard first else { return }
        // The task classes are private and may override `resume` at several levels (they differ by OS
        // version): every class of the hierarchy with its own is swizzled (AFNetworking's approach);
        // a task is handled once (`claim`). The classes known today by name at once; then those of
        // real tasks, in case a new iOS has others, elsewhere: a process's first session costs 8 ms.
        ["__NSCFLocalDataTask", "__NSCFLocalDownloadTask", "__NSCFLocalUploadTask", "__NSCFURLSessionTask", "NSURLSessionTask"].compactMap(NSClassFromString).forEach(walk)
        DispatchQueue.global(qos: .utility).async {
            let session = URLSession(configuration: .ephemeral)
            guard let url = URL(string: "https://127.0.0.1/") else { return }
            for t in [session.dataTask(with: url), session.downloadTask(with: url), session.uploadTask(with: URLRequest(url: url), from: Data())] {
                if let c = object_getClass(t) { walk(c) }
                t.cancel()
            }
            session.invalidateAndCancel()
        }
    }

    private static func walk(_ leaf: AnyClass) {
        var cls: AnyClass? = leaf
        while let c = cls {
            if lock.withLock({ done.insert(ObjectIdentifier(c)).inserted }) { swizzleResume(c) }
            if c == URLSessionTask.self { break }
            cls = class_getSuperclass(c)
        }
    }

    private static func swizzleResume(_ c: AnyClass) {
        let sel = NSSelectorFromString("resume")
        guard let m = class_getInstanceMethod(c, sel) else { return }
        // Inherited: the method belongs to the superclass, which the walk reaches next.
        if let s = class_getSuperclass(c), let sm = class_getInstanceMethod(s, sel), method_getImplementation(sm) == method_getImplementation(m) { return }
        typealias Resume = @convention(c) (AnyObject, Selector) -> Void
        let original = unsafeBitCast(method_getImplementation(m), to: Resume.self)
        let block: @convention(block) (AnyObject) -> Void = { obj in
            if let task = obj as? URLSessionTask, !NSStringFromClass(type(of: task)).contains("Background"), claim(task), let h = lock.withLock({ handler }) { h(task) }
            original(obj, sel)
        }
        method_setImplementation(m, imp_implementationWithBlock(block))
    }

    /// True the first time a task is seen (`resume` runs at several class levels, and after `suspend`).
    private static func claim(_ task: URLSessionTask) -> Bool {
        guard objc_getAssociatedObject(task, &marker) == nil else { return false }
        objc_setAssociatedObject(task, &marker, true, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
        return true
    }

    /// Replaces the task's request before it starts; false when this OS's task cannot take one.
    static func setRequest(_ request: URLRequest, on task: URLSessionTask) -> Bool {
        // KVC on a missing key raises an Objective-C exception: ask first.
        guard task.state == .suspended, task.responds(to: NSSelectorFromString("setCurrentRequest:")) else { return false }
        task.setValue(request, forKey: "currentRequest")
        return true
    }

    nonisolated(unsafe) private static var observationKey = 0

    /// Calls `done` once when the task completes (KVO on `state`, kept alive by the task).
    static func onCompletion(_ task: URLSessionTask, _ done: @escaping (URLSessionTask) -> Void) {
        let once = OnceFlag()
        let observation = task.observe(\.state, options: [.new]) { t, _ in
            if t.state == .completed { once.once { done(t) } }
        }
        objc_setAssociatedObject(task, &observationKey, observation, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
    }
}

/// URL lists of the config (`propagateTo`, `ignoreUrls`): prefixes, matched at a boundary, so
/// `https://api.example.com` matches `https://api.example.com/x` and not `https://api.example.com.evil.net`.
enum URLMatch {
    static func matches(_ url: String, _ prefixes: [String]) -> Bool {
        prefixes.contains { p in
            guard !p.isEmpty, url.hasPrefix(p) else { return false }
            if url.count == p.count || p.hasSuffix("/") { return true }
            let next = url[url.index(url.startIndex, offsetBy: p.count)]
            return next == "/" || next == "?" || next == "#"
        }
    }
}

enum Propagation {
    /// The app's `baggage` with `session.id` added; nil when it has one already.
    static func baggage(_ existing: String?, session: String) -> String? {
        let parts = (existing ?? "").split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        if parts.contains(where: { $0.split(separator: "=", maxSplits: 1).first?.trimmingCharacters(in: .whitespaces) == "session.id" }) { return nil }
        return (parts + ["session.id=\(encode(session))"]).joined(separator: ",")
    }

    /// Baggage values are percent-encoded outside printable ASCII without space, `"`, `,`, `;`, `\` and `%`.
    private static let allowed: CharacterSet = {
        var s = CharacterSet(charactersIn: Unicode.Scalar(0x21)...Unicode.Scalar(0x7e))
        s.remove(charactersIn: "\",;\\%")
        return s
    }()

    static func encode(_ v: String) -> String { v.addingPercentEncoding(withAllowedCharacters: allowed) ?? "" }
}
