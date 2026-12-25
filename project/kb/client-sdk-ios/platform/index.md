# client-sdk-ios / platform

| Entry | What |
|---|---|
| [start-without-disk.md](start-without-disk.md) | A session id at `start` with no file read on the main thread, and a stop followed by a start |
| [opentelemetry-swift.md](opentelemetry-swift.md) | Why the SDK links no OpenTelemetry package, and how the two live in one app |
| [other-crash-reporters.md](other-crash-reporters.md) | Sentry and ouo in one app: who gets the crash, by order of start |
| [dispatch-autorelease.md](dispatch-autorelease.md) | Why every serial queue empties its autorelease pool per block: 1.37 GiB on a starved machine without it |
