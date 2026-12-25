# Replay bytes: frames and video

API 35 emulator, 2026-12-23: a list with pictures, 30 s per case, a fling every 3 s, one frame a second, JPEG quality 50. One run each, so read the direction and not the last digit.

| Case | JPEG frames and patches, KB/min | H.264 video, KB/min |
|---|---|---|
| masked, scrolling | 185 | 214 |
| masked, still | 20 | 21 |
| unmasked, scrolling | 1608 | 1816 |
| unmasked, still | 83 | 107 |

- At one frame a second video has little to predict from, and pays for a key frame per segment. At higher frame rates this turns around.
- Closing the open chunk at a crash took 12 ms on the main thread for frames and 278 ms for video, and once more than 2 s for video on a loaded host. The crash path waits one second at most, so a video segment can be lost there.
- Both speak for `pixel/frames` as the default (checklist N50). Not measured on a device.
