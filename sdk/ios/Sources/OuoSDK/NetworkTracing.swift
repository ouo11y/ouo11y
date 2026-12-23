import Foundation

/// One CLIENT span per `URLSession` request, `traceparent` for the listed origins, and
/// `http.request.failed` or `http.request` on the timeline: the rules of the React Native SDK's fetch
/// instrumentation.
extension Core {
    /// Said once per process: propagation stops if a future iOS drops `setCurrentRequest:`.
    private static let headersUnavailable = OnceFlag()

    func taskWillResume(_ task: URLSessionTask) {
        guard task is URLSessionDataTask || task is URLSessionDownloadTask,
              let request = task.currentRequest ?? task.originalRequest, let url = request.url,
              let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" else { return }
        let full = url.absoluteString
        guard !URLMatch.matches(full, ingestPrefixes), !URLMatch.matches(full, settings.ignoreUrls) else { return }
        let method = (request.httpMethod ?? "GET").uppercased()
        let shown = clean(url: full)
        // The app's hook may have changed the path too: what the attributes say follows it.
        let path = URLComponents(string: shown)?.path ?? ""
        var attrs: Attributes = ["http.request.method": .string(method), "url.full": .string(shown), "url.scheme": .string(scheme), "url.path": .string(path.isEmpty ? "/" : path)]
        if let host = url.host { attrs["server.address"] = .string(host) }
        attrs["server.port"] = .int(Int64(url.port ?? (scheme == "https" ? 443 : 80)))
        let span = OuoSpan(core: self, name: "HTTP \(method)", kind: .client, attributes: attrs, parent: OuoSpan.active?.trace, start: now())
        if URLMatch.matches(full, settings.propagateTo) { propagate(span, request, task) }
        URLSessionHook.onCompletion(task) { [weak self] t in
            self?.guardian.run("network") { self?.taskCompleted(t, span: span, method: method, url: shown) }
        }
    }

    /// What the app set stays (GR: never a second or another `traceparent`).
    private func propagate(_ span: OuoSpan, _ request: URLRequest, _ task: URLSessionTask) {
        var r = request
        var changed = false
        if r.value(forHTTPHeaderField: "traceparent") == nil {
            r.setValue(span.traceparent, forHTTPHeaderField: "traceparent")
            changed = true
        }
        if settings.sessionBaggage, let id = sessionId, let b = Propagation.baggage(r.value(forHTTPHeaderField: "baggage"), session: id) {
            r.setValue(b, forHTTPHeaderField: "baggage")
            changed = true
        }
        if changed, !URLSessionHook.setRequest(r, on: task) {
            Self.headersUnavailable.once { log.warn("this iOS version's URLSessionTask cannot take trace headers: requests are traced, but traceparent is not sent") }
        }
    }

    func taskCompleted(_ task: URLSessionTask, span: OuoSpan, method: String, url: String) {
        let a: Attributes = ["http.request.method": .string(method), "url.full": .string(url)]
        let status = (task.response as? HTTPURLResponse)?.statusCode
        if let status { span.set("http.response.status_code", .int(Int64(status))) }
        if task.countOfBytesSent > 0 { span.set("http.request.body.size", .int(task.countOfBytesSent)) }
        if task.countOfBytesReceived > 0 { span.set("http.response.body.size", .int(task.countOfBytesReceived)) }
        if let e = task.error as NSError? {
            span.setError(e.localizedDescription)
            // Cancelled by the app: not a failure of the network or the server.
            if !(e.domain == NSURLErrorDomain && e.code == NSURLErrorCancelled) {
                let type = "\(e.domain) \(e.code)"
                span.set("error.type", .string(type))
                failed(a.merging(["http.response.status_code": 0, "error.type": .string(type)]) { _, b in b }, span, method, url)
            }
        } else if let status {
            let a = a.merging(["http.response.status_code": .int(Int64(status))]) { _, b in b }
            if status >= 500 {
                span.setError("HTTP \(status)")
                failed(a, span, method, url)
            } else if settings.requestEvents {
                event("http.request", a, body: "\(method) \(url)", trace: span.trace)
            }
        }
        span.end()
    }

    private func failed(_ a: Attributes, _ span: OuoSpan, _ method: String, _ url: String) {
        span.set("ouo.http.failed", true)
        event("http.request.failed", a, severity: .error, body: "\(method) \(url)", trace: span.trace)
    }
}

/// Runs its body once. Thread-safe.
final class OnceFlag: @unchecked Sendable {
    private let lock = NSLock()
    private var done = false
    func once(_ body: () -> Void) {
        let first = lock.withLock { () -> Bool in defer { done = true }; return !done }
        if first { body() }
    }
}
