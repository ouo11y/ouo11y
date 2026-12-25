# Listing a folder fills the autorelease pool

`FileManager.contentsOfDirectory(at:includingPropertiesForKeys:)` with `resourceValues` leaves about 14 KB of autoreleased objects per file. `DiskQueue` lists its folder at every `put` and every send, so with 500 requests waiting each one left about 7 MB, on whatever thread asked. 500 writes in a row from one thread held 900 MiB (macOS, 2026-12-25).

A pool is emptied when its thread goes idle. On a calm machine that is at once: a 20-minute soak was flat. In a 46-minute soak at a load over 100, with the collector coming and going, the app went from 24 MiB to 1.37 GiB and back. A phone would have killed it.

- `DiskQueue.list` has an `autoreleasepool` of its own. `ListingAFullFolderLeavesNothing` holds it.
- Every serial queue of the SDK is made with `autoreleaseFrequency: .workItem`, so nothing else its blocks autorelease outlives them. By default (`.inherit`) it may, for as long as a next block waits: `ABacklogKeepsNothingAlive`.
- The first explanation was wrong: decoded frames. Encoding 60 frames in a backlog costs 24 MiB on either kind of queue. Measure the suspect alone before you believe it.
