# Starting without the disk

`Ouo.start` runs in `didFinishLaunching`. It must return with a `session.id`, and may not read a file there. Before the first unlock after a reboot the files exist but cannot be read at all (`NSFileProtectionCompleteUntilFirstUserAuthentication`), and a push can launch the app then.

- The session starts from memory. The previous run's files (session, context, crash report, outbox) are read on the `io` queue; until then records wait in memory (at most 1000), and the previous session's end is emitted when it is known.
- "Cannot be read" and "is not there" are different answers. No file is a fresh install. A file that cannot be read waits for `protectedDataDidBecomeAvailable`, or for the app to come on screen: the device is unlocked then, so a file still unreadable is broken and is dropped. Nothing is written over it before that.
- **Stop, then start.** `shutdown` still sends and writes after it returned. A new instance on the same folder would read half of that, so each instance holds a `DispatchGroup` until its last send is over, and the next one's launch read runs in `group.notify`.
- A crash in the first milliseconds is still attributed: the crash context is set in memory (an async-signal-safe buffer), not written to a file.
