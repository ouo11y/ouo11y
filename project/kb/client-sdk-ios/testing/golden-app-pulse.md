# A pulse in step with the capture

A frame that looks like the one before sends nothing, so a still screen's replay ends at its last change. The golden apps therefore show a box that changes colour every 500 ms, and C8.3 (the replay ends within 1.5 s of the crash) relies on it.

With **two** colours the box is back at the same one every second, which is the capture interval. Whether two frames differ then depends on the phase. C8.3 failed in 1 of 8 repeats, at any machine load, with one frame and then none for 2.5 s. With five colours frames 1, 1.5 or 2 s apart always differ.

A check that depends on sampling needs a signal whose period is not a multiple of the sampling interval. Android's golden app follows the same README line and can have the same flake.
