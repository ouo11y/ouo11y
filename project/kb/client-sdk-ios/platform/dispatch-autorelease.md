# Serial queues must empty their autorelease pool per block

By default (`autoreleaseFrequency: .inherit`) a dispatch queue empties the autorelease pool of its thread when it runs dry, not after each block. As long as a next block is waiting, everything autoreleased stays.

The replay queue decodes a frame of 12 MB a second. In a 46-minute soak on a Mac at load 300 the queue fell behind for minutes, and the app grew from 24 MiB to 1.37 GiB before it caught up. A phone would have killed it. On a calm machine nothing shows: the 20-minute soak before it was flat.

So every serial queue of the SDK is made with `autoreleaseFrequency: .workItem`. `ABacklogKeepsNothingAlive` holds the replay queue to it. Do the same for a new queue.
