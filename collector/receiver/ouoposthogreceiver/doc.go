// Package ouoposthogreceiver implements the PostHog SDK bridge (ADR-0030,
// docs/specs/posthog-bridge.md): an HTTP endpoint a PostHog SDK uses as its
// api_host.
//
// Every request is forwarded byte for byte to the project's PostHog and the
// answer is returned unchanged, so the SDK behaves as if it talked to PostHog
// directly. Capture requests PostHog accepted are then translated, off the
// request path, into ouo log records and replay chunks.
//
// receiver.go is the HTTP edge, request.go what it reads from a request, scan.go
// the JSON scanner that keeps hostile bodies cheap,
// translate.go (with exception.go, elements.go, logs.go and replay.go) the
// translation, state.go what it remembers per PostHog session. That memory is
// the reason the receiver runs as exactly one replica.
package ouoposthogreceiver // import "github.com/ouo11y/ouo11y/collector/receiver/ouoposthogreceiver"
