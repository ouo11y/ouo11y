# Next to another crash reporter

Measured 2026-12-25 with sentry-cocoa 9.38.0 (`project/agents/sdk-ios/measure/coexist/run.sh`), a real `SIGSEGV`.

| Started first | ouo's next launch | Sentry's |
|---|---|---|
| ouo | `SIGSEGV`, with frames | crashed last run |
| Sentry | `WatchdogTermination`, cause `unknown` | crashed last run |

Sentry catches the crash through a Mach exception port, before there is a signal. When it is done it puts back the signal handlers it found when it started. If ouo came later, those are the system's, and ouo's handler never runs. Started first, ouo's are the ones put back. ouo cannot repair this from its side without a Mach port of its own, which would then compete with Sentry's.

So: start ouo first. With `debug` on, the SDK says so when it finds an exception handler already installed.

Requests are not affected by the order: with Sentry, Firebase Performance and opentelemetry-swift's `URLSessionInstrumentation` in one app, every answer reached the app once, a request had exactly one `traceparent`, and one the app set itself was kept. The others go on working after `Ouo.shutdown`.

## Handlers go in once and stay

A reporter that starts after ouo keeps ouo's handler as its previous one and calls it. If ouo then takes its handlers out and puts them in again (consent withdrawn and given, a shutdown and a start), it finds that reporter in place, keeps it as **its** previous one, and the two call each other for ever: an `NSException` overflowed the stack, a `SIGABRT` never ended the process. So `ouo_crash_install` sets the handlers once per process, and `uninstall` only turns the recording off. `OffAndOnAgainBehindALaterReporterEnds` holds it.
