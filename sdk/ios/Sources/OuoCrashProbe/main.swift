// Test helper for OuoCrashTests: installs ouo's crash handlers in a fresh process, then crashes.
//
//   OuoCrashProbe <report dir> <session id> <segv|abort|nsexception|trap|none> [chain-marker-file]
//
// With a marker file, a "previous" signal handler and NSException handler are installed first
// (standing in for Sentry): each appends a line to the file, so the test can check ouo chained to
// them instead of swallowing the crash.
// OUO_PROBE_AFTER=off|again: a reporter that chains starts after ouo, then ouo is turned off (and on again).
// The kind `slow-disk` does not crash: exit 0 when `install` and `setSession` return while the disk hangs.
import Foundation
import OuoCrash

let args = CommandLine.arguments
guard args.count >= 4 else {
    FileHandle.standardError.write("usage: OuoCrashProbe <dir> <session> <kind> [marker]\n".data(using: .utf8)!)
    exit(2)
}
let dir = URL(fileURLWithPath: args[1])
let kind = args[3]

nonisolated(unsafe) var markerFD: Int32 = -1
if args.count >= 5 {
    markerFD = open(args[4], O_WRONLY | O_CREAT | O_APPEND, 0o644)
    var sa = sigaction()
    sa.__sigaction_u.__sa_sigaction = { sig, _, _ in
        let line = "previous signal handler \(sig)\n"
        _ = line.withCString { write(markerFD, $0, strlen($0)) }
        signal(sig, SIG_DFL)
        raise(sig)
    }
    sa.sa_flags = SA_SIGINFO
    for s in [SIGSEGV, SIGBUS, SIGABRT, SIGTRAP, SIGILL] { sigaction(s, &sa, nil) }
    NSSetUncaughtExceptionHandler { e in
        let line = "previous exception handler \(e.name.rawValue)\n"
        _ = line.withCString { write(markerFD, $0, strlen($0)) }
    }
}

if kind == "slow-disk" {
    // Opening a pipe nobody writes to blocks: the read of the previous run's state never ends.
    mkfifo(dir.appendingPathComponent("run.json").path, 0o644)
    let disk = DispatchQueue(label: "disk")
    OuoCrash.install(directory: dir, diskQueue: disk)
    Thread.sleep(forTimeInterval: 0.3)
    alarm(5) // Waited for the disk: killed.
    OuoCrash.install(directory: dir, diskQueue: disk)
    OuoCrash.setSession(args[2], startedAtMs: 1)
    OuoCrash.setContext(Data("{}".utf8))
    OuoCrash.uninstall(diskQueue: disk)
    _exit(0)
}

OuoCrash.install(directory: dir)
OuoCrash.setSession(args[2], startedAtMs: 1_760_000_000_123)
// The host's screen context, as the crash handler must write it into the report.
if let context = ProcessInfo.processInfo.environment["OUO_PROBE_CONTEXT"] {
    OuoCrash.setContext(Data("{\"first\":true}".utf8))
    OuoCrash.setContext(Data(context.utf8))
}

nonisolated(unsafe) var before: [Int32: sigaction] = [:]
nonisolated(unsafe) var exceptionBefore: (@convention(c) (NSException) -> Void)?
if let after = ProcessInfo.processInfo.environment["OUO_PROBE_AFTER"] {
    // As a crash reporter does: puts back what it found, then passes the crash on.
    var sa = sigaction()
    sa.__sigaction_u.__sa_sigaction = { sig, _, _ in
        _ = "later signal handler\n".withCString { write(markerFD, $0, strlen($0)) }
        for (s, old) in before { var old = old; sigaction(s, &old, nil) }
        raise(sig)
    }
    sa.sa_flags = SA_SIGINFO
    for s in [SIGSEGV, SIGBUS, SIGABRT, SIGTRAP, SIGILL] {
        var old = sigaction()
        sigaction(s, &sa, &old)
        before[s] = old
    }
    exceptionBefore = NSGetUncaughtExceptionHandler()
    NSSetUncaughtExceptionHandler { e in
        _ = "later exception handler\n".withCString { write(markerFD, $0, strlen($0)) }
        exceptionBefore?(e)
    }
    OuoCrash.uninstall()
    if after == "again" { OuoCrash.install(directory: dir) }
    alarm(5)
}

@inline(never) func crashSegv() {
    let p = UnsafeMutablePointer<Int>(bitPattern: 0x10)!
    p.pointee = 42
}

@inline(never) func level2(_ kind: String) {
    switch kind {
    case "segv": crashSegv()
    case "abort": abort()
    case "trap": fatalError("probe trap")
    case "nsexception":
        NSException(name: NSExceptionName("OuoProbeException"), reason: "probe reason \"quoted\"", userInfo: nil).raise()
    default: break
    }
}

@inline(never) func level1(_ kind: String) { level2(kind) }

level1(kind)
print("no crash")
exit(0)
