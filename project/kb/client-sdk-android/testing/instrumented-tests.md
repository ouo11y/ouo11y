# Instrumented tests of a library

- A library's test APK has `targetSdk` = `minSdk` unless `testOptions.targetSdk` is set. With 24 on a new Android, the system puts a "built for an older version of Android" dialog over the first activity; frames, taps and focus then belong to the dialog.
- `settings put global hide_error_dialogs 1` keeps "System UI isn't responding" away on a loaded machine.
- StrictMode: do not decide by "some frame is ours", because the test itself calls the SDK, and not by "the test's frame comes first". The first `dev.ouo` frame below the platform's is the one that did the I/O. Keep a positive control: a deliberate violation that must be reported.
- `android.os.strictmode.Violation` is API 28. A test class that names it does not load on API 24, so it gets its own class with `@SdkSuppress(minSdkVersion = 28)`.
- `ActivityScenario.launch` waits for the main thread to be idle; an app hang longer than its timeout fails the test, not the SDK.
- Two API 35 emulators at a time on a loaded Mac get system-wide ANRs, which kill the instrumentation ("Process crashed") with no stack of ours. API 24 images are light enough to run beside another.
- Shell `pm clear` before a run, or a session of the last run is continued.

## A test that closes its last activity is in the background

There is no session in the background, so an event recorded there is dropped and counted (`no_session`). A test that closes its activities and then calls `Ouo.start` and `addEvent` passes or fails by how fast the system lowers the process' importance: on API 36.1, 10 of 16 runs had no session. Open an activity before you record, and assert `Ouo.sessionId` to see the reason.
