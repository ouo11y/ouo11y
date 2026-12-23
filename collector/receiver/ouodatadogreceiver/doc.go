// Package ouodatadogreceiver implements the Datadog SDK bridge (ADR-0031,
// docs/specs/datadog-bridge.md): an HTTP endpoint a Datadog SDK uses as its
// proxy (browser) or custom endpoint (mobile).
//
// Every request is forwarded byte for byte to the project's Datadog intake and
// the answer is returned unchanged, so the SDK behaves as if it talked to
// Datadog directly. Requests the intake accepted are then translated, off the
// request path, into ouo log records, spans and replay chunks.
//
// receiver.go is the HTTP edge, request.go what it reads from a request,
// json.go the tolerant readers of its payloads, translate.go (with view.go,
// error.go, resource.go, logs.go and replay.go) the translation, state.go what
// it remembers per Datadog session. That memory is the reason the receiver runs
// as exactly one replica.
package ouodatadogreceiver // import "github.com/ouo11y/ouo11y/collector/receiver/ouodatadogreceiver"
