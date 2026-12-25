# Testing process-wide state

`Ouo`, the swizzles, `Guard.inject` and the crash handlers exist once per process, and Swift Testing runs every suite of a target at once. `@Suite(.serialized)` only orders the tests **inside** a suite, so two serialized suites still overlap. Everything that touches such state is therefore nested in one suite: `extension ProcessWide { @Suite struct … }`.

- **A hung test can be a lost completion, not a deadlock.** `sample <pid>` shows no thread in the SDK when a continuation is never resumed. `flush` did this when the replay seam failed; its completion now goes through a `OnceFlag`.
- **Never run two `swift test` in one package folder**: the second waits for the `.build` lock and looks like a hang. Use `--scratch-path` for sanitizer builds.
- **Sanitizers** (`swift build --build-tests --sanitize=thread --scratch-path .build/san-thread`, then `swift test --skip-build` with the same flags): `SegfaultIsWrittenWithFramesAndImagesAndTheProcessStillDies` fails under TSan and ASan only, because their own SIGSEGV handler runs after ours and ends the probe with `abort` (signal 6). The report itself is written.
- **SwiftPM exits with 66** when TSan reported anything, even with every test green: look for `WARNING: ThreadSanitizer` in the log.
- **On the simulator TSan ends the process at the first report**, so xcodebuild restarts the bundle and the count of tests drops. Run it one bundle at a time (`-only-testing:<bundle>`) and read the log for `WARNING: ThreadSanitizer` and `Restarting`.
