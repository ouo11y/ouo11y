# Testing a Flutter plugin that does real I/O

- `testWidgets` runs in fake time. A future that started there finishes only when the test pumps or calls `idle()`; waiting for it in `runAsync` hangs. Start and finish it on the same side.
- The test binding replaces `HttpOverrides`: set `HttpOverrides.global = null` to reach a local server.
- `WebSocket.connect` keeps one static `HttpClient`. The test runner makes it first, so it is never traced in a test; pass `customClient`.
- `withSpan` must hand back the app's own type of future. `future.then(...)` of a `Future<dynamic>` cast to `Future<String>` throws at runtime; `whenComplete` keeps the type.
- `flutter analyze` and `flutter test` share a startup lock with every other Flutter process on the machine: parallel commands wait for each other for a second or two, then run together.
- zsh does not split `${1:-a b}` into two words.
