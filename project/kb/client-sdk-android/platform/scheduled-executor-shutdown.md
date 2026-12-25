# Shutting down a scheduled executor

- `ScheduledThreadPoolExecutor.shutdown()` drops tasks handed over with `execute` that have not begun: they are delayed tasks with delay 0, and `getExecuteExistingDelayedTasksAfterShutdownPolicy` covers them only when they are due. A plain `ThreadPoolExecutor` runs them.
- The SDK queued "close the outbox" and then shut the executor down, so two threads leaked on every `Ouo.shutdown`. `ThreadWorker.close` now posts the `shutdown()` itself as the last task.
