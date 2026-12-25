# Start without disk access

`Context.getFilesDir`, `getSharedPreferences` and even `File.exists` count as disk reads for StrictMode, so `Ouo.start` calls none of them.

- The session id is made in memory and returned; the previous run's state is read on the SDK's thread before the first record is written, so the order of records holds.
- A crash in the first milliseconds has no folder yet. The uncaught handler is installed first and writes to a file of its own, which the next start reads.
- `Context.getNoBackupFilesDir` creates the folder, which is disk access: the path is built from `applicationInfo.dataDir` instead and created on the SDK's thread.
- `Application.getProcessName()` is API 28; below it the SDK asks `ActivityThread.currentProcessName` by reflection, since `/proc/self/cmdline` would be a disk read.
