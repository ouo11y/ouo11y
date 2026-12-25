# sdk-ios / measure

Harnesses that run on a simulator, by hand. Build folders go outside the sources (`sdk/ios/.build/…`). They are the only place with other vendors' SDKs, none ships.

| File | What |
|---|---|
| `App.swift`, `build.sh`, `run.py` | Overhead: one app built without the SDK and with it, launches and a journey in turns. Uses the sampler and the capture server of [`sdk-state/measure`](../../sdk-state/index.md), so its numbers compare with November's |
| `soak.py` | 20 minutes of the same app doing two things a second with the collector coming and going: memory, threads, files, `leaks` |
| `coexist/` | ouo with Sentry, Firebase Performance and opentelemetry-swift in one app: requests, headers, a crash, a shutdown |
| `masking/` | Six screens of SwiftUI and UIKit controls, still and moving, masked as the recorder does it, then read with OCR: a readable word is a leak |
