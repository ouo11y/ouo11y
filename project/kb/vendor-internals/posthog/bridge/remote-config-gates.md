# posthog-js waits for remote config

posthog-js 1.467.0, checked 2026-12-18 in Chromium against a bridge with `upstream: none` ([tests/posthog-bridge](../../../../../tests/posthog-bridge/README.md), `npm run failures`) and in `dist/module.js`.

posthog-js reads `GET /array/{token}/config` at start. A key that is missing is not "default on":

| Signal | Sent when the config says | Key missing |
|---|---|---|
| `$autocapture`, `$rageclick` | `autocapture_opt_out: false` | **no click is ever sent**, without any message |
| `$web_vitals` | `capturePerformance: {"web_vitals": true}` | not sent |
| `$dead_click` | `captureDeadClicks: true` (loads `/static/{version}/dead-clicks-autocapture.js`) | not sent |
| `$exception` | `autocaptureExceptions: true` | only `captureException` |
| `$snapshot` | `sessionRecording: {"endpoint": "/s/"}` (loads `/static/{version}/lazy-recorder.js`) | not recorded |
| `$pageview`, `$pageleave`, custom events | nothing: sent at once | sent |

`elementsChainAsString: true` makes it send `$elements_chain`; without it, the older `$elements` array.

So whatever stands in for PostHog (the bridge without an upstream, a fake in a test) must say each of these. The bridge's first default document had only replay and exceptions: an app behind it showed page views, errors and recordings, but no click. A check that a page view arrives does not find this. The `/static/*` scripts have to come from somewhere too: `assets_upstream`, or no replay, vitals or dead clicks.
