# An ANR on an emulator: the SDK or the host?

A 20 minute soak ended with an ANR one minute in, on an API 35 emulator (software GPU) on a loaded Mac: "Input dispatching timed out ... Waited 5005ms for FocusEvent". What says whose it was:

1. **The dump.** `/data/anr/*` (or `/data/system/procexitstore/*.gz`, `adb root`). The main thread was in `HardwareRenderer.destroy` during a rotation and waited for `RenderThread`, which waited in `BufferQueueProducer::dequeueBuffer`, inside `eglSwapBuffers` of an ordinary frame: the compositor had not given a buffer back. No thread of the SDK was running and no `PixelCopy` was in flight.
2. **A control, because replay does use `RenderThread`.** The same rotations and scrolls on the sample without the SDK and with replay on, in turns, four times 90 s each: no ANR in either. The longest frame (`Davey! duration=`) was 4,832 ms without the SDK (1,284 rotations) and 2,983 ms with replay (1,542 rotations). An ANR needs 5,000 ms.

Six minutes per variant were too short to mean anything. The fifth soak had the same ANR again, so the control ran longer: the soak's own rounds, in turns, 36 minutes per variant.

- Without the SDK: 6 ANRs in 587 rounds, at least three with the same stacks as the soaks'. With the SDK and replay: 5 in 579.
- Frames over 3 s: 10 without, 21 with. 10 of the 21 came in one stretch when the launcher and system UI hung too.

So the emulator does this without the SDK. A small effect of replay on a starved graphics stack is not ruled out; a phone has to settle it.

- **Alternate short turns.** In turns of 5 minutes one bad stretch of the shared Mac hit one variant only and looked like the SDK's fault (4 ANRs against 1). In turns of 1 minute it spread over both.
- `kill -STOP` of `surfaceflinger` for 9 s makes the app without the SDK ANR on demand, which shows the cause is possible.

- `dumpsys activity exit-info <package>` tells why a process ended, with the ANR's subject. A soak that only looks at memory would have missed it: `soak.mjs` also compares the process id.
- `logcat -d` over a long run is larger than Node's 1 MB default for `execFileSync`: set `maxBuffer`.
