# A crash keeps its replay

A chunk is up to 5 s of replay and lived in memory until it closed, so a crash lost the seconds that explain it (check C8.3). A signal handler cannot compress or write a protobuf. The chunk therefore has to be on disk before the crash.

- `ReplayStream` hands every unsent chunk to its store after each frame and each touch tick: one small file per chunk in `ouo/replay/open-stream/`, written atomically off the main thread, and deleted when the chunk is queued.
- The next launch sends what is left, then `ouo.replay.ended` with `partial` (`endOpenStream`). It also runs when the new session does not record (`OuoReplay.recover`).
- A buffer nobody triggered (`onErrorSampleRate`) is sent only when the run ended in a crash, with trigger `crash`; otherwise it is deleted (SMP-11, SMP-12). So an app that records on error gets the replay of a crash too.
- Withdrawn consent deletes the files with the state (`clear`).
- A kill between "sent" and "the store heard of it" is safe: a chunk below the next sequence is skipped.
- React Native and Flutter get this through the shared source. The replay of the crash ends 0.3 to 0.5 s from it in the golden apps.
- A frame that is still being encoded is lost. It is done on the `utility` queue, and on a Mac at load 100 to 260 the first frame took 2 s there (33 ms on the main thread), and 2 of 14 launches that crashed 2.5 s after their first screen had no frame on disk. The queue stays at `utility`: raising it would take that CPU from the app. On an overloaded machine C8.3 can therefore fail with "0 replays"; run it alone.
