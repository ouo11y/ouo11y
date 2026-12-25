# Gap list: Android against the feature target list

State before this work is `project/agents/sdk-state/findings/audit-android.json` (22 of the 148 requirements that apply were met). The column "Now" is what the code does by reading it; "Proof" is the test that must pass, and says so when it has not run.

| Feature | Before | Now | Where | Proof |
|---|---|---|---|---|
| SES-a..d sessions, timeouts, restart, id | none | done | `sdk-core` `Session` | `SessionTest` |
| ERR-a, ERR-c, ERR-h, ERR-k uncaught, manual, fingerprint, dedupe | uncaught only | done | `Signals`, `ErrorMemory` | `SignalsTest`, C2 |
| ERR-d native crashes (N104) | none | done on Android 12+ | `Tombstone` | `TombstoneTest` on built files; C2 with a real signal |
| ERR-e hangs | done | done | `Signals` | C3 |
| ERR-f terminations | done | done, Android 11+ | `Signals` | C3 |
| ERR-g trail before an error | none | done | the session's records; `ouo.last_events` on feedback | C10 |
| PERF-f, PERF-g start, frames | capture only | done | `Vitals` | `SignalsTest`, C4 |
| PERF-h TTID, TTFD | none | done | `Vitals`, `Screens` | `SignalsTest`, C4 |
| PERF-k, API-c spans | none | done | `Tracer`, `OuoSpan` | `SignalsTest`, C9 |
| NET-a, NET-b, FWK-e OkHttp and propagation | none | done for clients with `.ouo()` | `OuoOkHttp` | `SdkTest`, C5 |
| INT-a, INT-c, INT-e taps, rage, error | none | done | `Touches`, `Frustration` | `SignalsTest`, C6 |
| NAV-c, NAV-e, NAV-f screens, lifecycle | none | done | `Screens`, `OuoNavigation` | `SdkTest`, C7 |
| RPL-b, c, e, g replay, modes, masking | capture only | done | `replay*`, `ReplayPlan` | C8, pixel tests |
| RPL-i Compose replay (N86) | a black screen | done: every window, Compose masked per element; what cannot be read is covered | `replay`, `compose/` | `ComposeMaskTest`, `RecorderTest` |
| USR-a, USR-c user and attributes (N94) | none | done | `Attributes`, `Session` | `PipelineTest` |
| LOG-a, LOG-c, API-e logs, OTel interop | none | done | `OuoOpenTelemetry` | `SdkTest` |
| SMP-a, d, e sampling, bypass, buffer | none | done | `Sampling`, `ReplayPlan` | `PipelineTest` |
| PRV-a consent | none | done, one switch, not per category | `Settings` | `PipelineTest`, `SdkTest` |
| PRV-b..f | replay only | done | `Urls`, `Targets`, `Pipeline` | `ValuesTest`, `PipelineTest` |
| TRN-a, b, d..g delivery | replay only | done | `Pipeline`, `DiskQueue` | `PipelineTest`, C11 |
| CFG-a..d config, switches, drops | none | done | `OuoConfig`, `Drops` | `ValuesTest` |
| API-a events | none | done | `Ouo.addEvent` | C9 |
| SYM-c mapping and NDK symbols | none | partly: `app.build_id` is on the resource; no upload or retrace (N110, PR 210) | `Device` | C1 |
| REL-a, REL-b | none | done; crash-free is counted from records, users by the app's `setUser` | | C1, C2 |

## Golden rule

Not met: **GR-KILL-2 and GR-KILL-3**, switching the SDK off from the server. The collector has no such response and the spec leaves it open (question 5), so no ouo SDK has it. The SDK does turn itself off after 20 internal errors (GR-KILL-1).
