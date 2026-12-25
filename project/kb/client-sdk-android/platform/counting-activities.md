# Counting started activities

A library that starts late (from a background thread, or from the first activity's `onCreate`) does not see the callbacks that came before it.

- A counter of `onActivityStarted` minus `onActivityStopped` that begins at 0 or at a guessed 1 goes wrong when the first screen is a splash screen: its `stopped` arrives without a counted `started`, the counter reaches 0 while the next screen shows, and the app looks like it is in the background. Replay stopped for good after the first chunk that way.
- Keep the set of started activities instead (weak keys). A `stopped` for an activity that is not in the set changes nothing.
- Ask which activity is showing on the main thread at the moment of the start, not on the calling thread before posting to it.
