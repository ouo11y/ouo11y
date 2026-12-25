# Testing a Flutter plugin that does real I/O

- `testWidgets` runs in fake time. A future that started there finishes only when the test pumps or calls `idle()`; waiting for it in `runAsync` hangs. Start and finish it on the same side.
- The test binding replaces `HttpOverrides`: set `HttpOverrides.global = null` to reach a local server.
- `WebSocket.connect` keeps one static `HttpClient`. The test runner makes it first, so it is never traced in a test; pass `customClient`.
- `withSpan` must hand back the app's own type of future. `future.then(...)` of a `Future<dynamic>` cast to `Future<String>` throws at runtime; `whenComplete` keeps the type.
- `flutter analyze` and `flutter test` share a startup lock with every other Flutter process on the machine: parallel commands wait for each other for a second or two, then run together.
- zsh does not split `${1:-a b}` into two words.

On an Android emulator:

- Start it with `-gpu host`. With the default software renderer a frame takes 300 to 500 ms, and every timing check measures the emulator.
- `adb push` into `/sdcard/Android/data/<app>` makes folders the app cannot enter. `chmod -R 777` the app's folder after the push.
- A native crash handler installed on a worker thread is not there yet when the app dies 50 ms after its start. Install it with the first answer from native code, not after the session exists.
- A `PointerCancelEvent` has no position. A navigation cancels the touch that caused it, so use the last position that was seen.
- "No masked colour found" says nothing alone. Run the same search on a plain screenshot, where it must find each colour, and ask for a least number of pictures: our first run had 7 because the test app had failed.
