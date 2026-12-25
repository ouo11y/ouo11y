# An ANR on an emulator: the SDK or the host?

A 20 minute soak ended with an ANR one minute in, on an API 35 emulator (software GPU) on a loaded Mac: "Input dispatching timed out ... Waited 5005ms for FocusEvent". What settled whose it was:

1. **The dump.** `/data/anr/*` (or `/data/system/procexitstore/*.gz`, `adb root`). The main thread was in `HardwareRenderer.destroy` during a rotation and waited for `RenderThread`, which waited in `BufferQueueProducer::dequeueBuffer`, inside `eglSwapBuffers` of an ordinary frame: the compositor had not given a buffer back. No thread of the SDK was running and no `PixelCopy` was in flight.
2. **A control, because replay does use `RenderThread`.** The same rotations and scrolls on the sample without the SDK and with replay on, in turns, four times 90 s each: no ANR in either. The longest frame (`Davey! duration=`) was 4,832 ms without the SDK (1,284 rotations) and 2,983 ms with replay (1,542 rotations). An ANR needs 5,000 ms.

So the stall is the emulator's. On a phone it is still to be measured.

- `dumpsys activity exit-info <package>` tells why a process ended, with the ANR's subject. A soak that only looks at memory would have missed it: `soak.mjs` also compares the process id.
- `logcat -d` over a long run is larger than Node's 1 MB default for `execFileSync`: set `maxBuffer`.
