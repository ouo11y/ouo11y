# NDK crashes from tombstones

- From Android 12 (API 31) `ApplicationExitInfo.getTraceInputStream()` returns the tombstone for `REASON_CRASH_NATIVE`, as the protobuf `tombstone.proto` of AOSP `system/core/debuggerd`. On Android 11 the reason is there and the stream is null.
- The parts needed (signal, abort message, threads with frames, memory mappings with build ids) are read with a small wire-format reader; unknown fields are skipped.
- The stream is available on the next start only, and the system keeps a short list per package.
- `ApplicationExitInfo` covers every process of the package. The SDK keeps its pid in the run state and takes only the exit with that pid, or a second process would report the crash of the first.
- The iOS report format prints a binary image's end address without zero padding, and readers follow React Native's `crash.ts`; the Android report does the same.
- For a test, `adb shell kill -SEGV <pid>` as root on an emulator writes a real tombstone.
