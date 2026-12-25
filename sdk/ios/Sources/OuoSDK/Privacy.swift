import Foundation

/// URL sanitising (client SDK spec PRV-9..11), the rules of the other ouo SDKs: credentials and query
/// values are replaced by `REDACTED`, the fragment goes, then the app's `sanitizeUrl` runs.
struct URLSanitizer {
    static let redacted = "REDACTED"
    var queryAllow: Set<String> = []
    var keepFragment = false
    /// The app's hook. Runs outside the SDK's locks.
    var hook: ((String) -> String)?

    func clean(_ url: String) -> String {
        let out = rules(url)
        return hook?(out) ?? out
    }

    private func rules(_ url: String) -> String {
        var rest = Substring(url)
        var fragment: String?
        if let h = rest.firstIndex(of: "#") {
            fragment = String(rest[rest.index(after: h)...])
            rest = rest[..<h]
        }
        var query: String?
        if let q = rest.firstIndex(of: "?") {
            query = String(rest[rest.index(after: q)...])
            rest = rest[..<q]
        }
        var out = credentials(String(rest))
        if let query { out += "?" + redact(query) }
        if keepFragment, let fragment {
            out += "#" + (fragment.contains("=") ? redact(fragment) : fragment)
        }
        return out
    }

    private func credentials(_ s: String) -> String {
        guard let scheme = s.range(of: "://") else { return s }
        let end = s[scheme.upperBound...].firstIndex(of: "/") ?? s.endIndex
        guard let at = s[scheme.upperBound..<end].lastIndex(of: "@") else { return s }
        return s[..<scheme.upperBound] + "\(Self.redacted):\(Self.redacted)" + s[at...]
    }

    private func redact(_ query: String) -> String {
        query.split(separator: "&", omittingEmptySubsequences: false).map { part -> String in
            if part.isEmpty { return "" }
            let raw = String(part.prefix { $0 != "=" })
            let key = raw.replacingOccurrences(of: "+", with: " ").removingPercentEncoding ?? raw
            if queryAllow.contains(key) || queryAllow.contains(raw) { return String(part) }
            return part.contains("=") ? "\(raw)=\(Self.redacted)" : Self.redacted
        }.joined(separator: "&")
    }

    private static let inText = try? NSRegularExpression(pattern: #"\b[a-z][a-z0-9+.-]*://[^\s()<>"']+"#, options: [.caseInsensitive])
    private static let position = try? NSRegularExpression(pattern: #"(:\d+){1,2}$"#)

    /// Cleans every URL inside `text` (an error's message or stack); a `:line:column` tail stays.
    func cleanText(_ text: String) -> String {
        guard text.contains("://"), let re = Self.inText else { return text }
        let ns = text as NSString
        var out = ""
        var from = 0
        for m in re.matches(in: text, range: NSRange(location: 0, length: ns.length)) {
            out += ns.substring(with: NSRange(location: from, length: m.range.location - from))
            let url = ns.substring(with: m.range) as NSString
            var tail = ""
            var head = url as String
            // Only after a query or a path: `http://host:80` ends in its port.
            if let p = Self.position?.firstMatch(in: head, range: NSRange(location: 0, length: url.length)),
               url.substring(to: p.range.location).dropFirst(8).contains(where: { $0 == "/" || $0 == "?" }) {
                tail = url.substring(from: p.range.location)
                head = url.substring(to: p.range.location)
            }
            out += clean(head) + tail
            from = m.range.location + m.range.length
        }
        return out + ns.substring(from: from)
    }
}

/// Attributes from the app: what is accepted, and the N94 user and session attributes.
enum AppAttributes {
    /// The SDK's namespaces; an app cannot write them (SIG-3). `ouo.exception.fingerprint` groups errors.
    static func reserved(_ key: String) -> Bool {
        (key.hasPrefix("ouo.") && key != "ouo.exception.fingerprint") || key.hasPrefix("session.") || key == "event.name"
    }

    static func accept(_ raw: [String: Any]?, also allowed: Set<String> = [], drop: (String) -> Void) -> Attributes {
        var out: Attributes = [:]
        for (k, v) in raw ?? [:] {
            guard !k.isEmpty, let value = AttributeValue(any: v) else { drop(DropReason.invalid); continue }
            if reserved(k), !allowed.contains(k) { drop(DropReason.reservedName); continue }
            out[k] = value
        }
        return out
    }

    static let prefix = "ouo.attr."
    static let maxKeys = 20
    static let maxValue = 128

    /// `^[A-Za-z][A-Za-z0-9_]{0,39}$`: no dot or dash, which Loki rewrites.
    static func validKey(_ k: String) -> Bool {
        guard let first = k.unicodeScalars.first, k.utf8.count <= 40 else { return false }
        func letter(_ c: Unicode.Scalar) -> Bool { ("a"..."z").contains(c) || ("A"..."Z").contains(c) }
        return letter(first) && k.unicodeScalars.allSatisfy { letter($0) || ("0"..."9").contains($0) || $0 == "_" }
    }

    /// Adds `raw` to `set`, at most `maxKeys` with `other`'s.
    static func merge(_ raw: [String: Any], into set: inout Attributes, other: Attributes, drop: (String) -> Void) {
        for k in raw.keys.sorted() {
            guard validKey(k), var v = AttributeValue(any: raw[k]!) else { drop(DropReason.invalid); continue }
            if case .string(let s) = v { v = .string(String(s.prefix(maxValue))) }
            let known = Set(set.keys).union(other.keys)
            guard known.contains(k) || known.count < maxKeys else { drop(DropReason.invalid); continue }
            set[k] = v
        }
    }
}

/// Size limits of a record (spec TRN-4, ERR-8): each string, then the whole record.
enum Limits {
    static let stack = 25 * 1024
    static let string = 4 * 1024
    static let record = 64_000
    /// JSON the readers parse: cut in the middle it would be useless. Only the record limit applies.
    private static let whole: Set<String> = ["ouo.crash.frames", "ouo.crash.images", "ouo.last_events"]

    /// Cuts `a` in place; returns the keys removed to fit the record.
    static func apply(_ a: inout Attributes) -> [String] {
        var total = 0
        for (k, v) in a {
            guard case .string(let s) = v else { total += k.utf8.count + 8; continue }
            let limit = k == "exception.stacktrace" ? stack : whole.contains(k) ? Int.max : string
            if s.utf8.count > limit { a[k] = .string(cutUtf8(s, limit)) }
            total += k.utf8.count + min(s.utf8.count, limit)
        }
        var removed: [String] = []
        while total > record, let big = a.max(by: { $0.value.text.utf8.count < $1.value.text.utf8.count }) {
            total -= big.key.utf8.count + big.value.text.utf8.count
            a[big.key] = nil
            removed.append(big.key)
        }
        return removed
    }
}
