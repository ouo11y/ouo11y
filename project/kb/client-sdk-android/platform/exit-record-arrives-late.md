# The exit record arrives after the restart

Seen on the API 36.1 and API 35 emulators with `kill -9` on a foreground app (2026-12-23).

- Android restarts the top activity about 40 ms after the process died. A start that reads `getHistoricalProcessExitReasons` right away can find nothing, or a record whose reason is still `REASON_UNKNOWN`; the signal follows.
- Read once, the termination is lost for good: the next start looks for its own predecessor. `Signals.awaitExitRecord` therefore waits up to one second for a record with a reason, on the SDK's worker thread and without the lock the main thread takes.
- The wait only happens when the run file names another process that never closed, so a first start does not pay it.
- `REASON_UNKNOWN` can also be the final answer. Then the full second passes and the session ends as `terminated`.
- An install over a running app is `REASON_PACKAGE_UPDATED`, `pm clear` leaves no run file: neither is a termination.
