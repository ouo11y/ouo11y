package ouoposthogreceiver // import "github.com/ouo11y/ouo11y/collector/receiver/ouoposthogreceiver"

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"time"

	"go.opentelemetry.io/collector/pdata/pcommon"
)

const (
	scopeReplay     = "ouo.replay"
	maxReplayChunk  = 1 << 20  // Muninn's limit per chunk body
	maxInflated     = 64 << 20 // per request, against gzip bombs
	rrwebCompressed = "2024-10"
)

// snapshotEvent is one recorded event: an rrweb event, or a mobile one with the
// same envelope.
type snapshotEvent struct {
	line []byte // compact JSON
	kind int
	ts   int64
}

const (
	rrwebFullSnapshot = 2
	rrwebCustom       = 5
)

// snapshot turns a $snapshot event into Muninn chunks (spec section 8).
func (r *record) snapshot(p props, rawSession string) {
	project := r.out.project
	if rawSession == "" {
		r.t.drop(project, "replay_no_session")
		return
	}
	mobile := p.str("$snapshot_source") == platformMobile
	events, masked, err := readSnapshot(p["$snapshot_data"], mobile, &r.out.inflated)
	if err != nil {
		r.t.drop(project, err.Error())
		return
	}
	streamID := firstString(r.windowID, rawSession)
	w := r.sess.stream(streamID, r.out.observed, r.t.sessions.knownSince)
	if w == nil {
		r.t.drop(project, "replay_windows")
		return
	}
	if masked != nil {
		w.masked = *masked
	}

	for _, c := range chunks(events) {
		if c.body == nil {
			r.t.drop(project, "replay_too_large")
			continue
		}
		seq := w.sequence
		w.sequence++
		if c.keyframe {
			w.keyframe = seq
		}
		if c.start == 0 {
			c.start, c.end = r.at.UnixMilli(), r.at.UnixMilli()
		}
		r.startSession()
		r.translated = true
		r.out.reserve(len(c.body))
		lr := r.out.record(r.res, scopeReplay)
		lr.SetEventName("ouo.replay.chunk")
		lr.SetTimestamp(pcommon.NewTimestampFromTime(time.UnixMilli(c.start)))
		lr.Body().SetEmptyBytes().FromRaw(c.body)
		sum := sha256.Sum256(c.body)
		a := lr.Attributes()
		a.PutStr("event.name", "ouo.replay.chunk")
		a.PutStr("session.id", r.sess.id)
		a.PutStr("ouo.replay.id", r.sess.id)
		a.PutStr("ouo.replay.stream.id", hexID(streamID))
		a.PutInt("ouo.replay.sequence", seq)
		a.PutInt("ouo.replay.segment.index", w.keyframe)
		a.PutBool("ouo.replay.keyframe", c.keyframe)
		a.PutInt("ouo.replay.start_time", c.start)
		a.PutInt("ouo.replay.end_time", c.end)
		a.PutStr("ouo.replay.format", "rrweb/2")
		if mobile {
			a.PutStr("ouo.replay.format", "posthog-mobile/1")
		}
		a.PutStr("ouo.replay.encoding", "gzip")
		a.PutStr("ouo.replay.sha256", hex.EncodeToString(sum[:]))
		a.PutInt("ouo.replay.byte_size", int64(len(c.body)))
		a.PutBool("ouo.replay.masked", w.masked)
		a.PutStr("ouo.replay.mode", "session")
		a.PutStr("ouo.replay.source.vendor", "posthog")
		a.PutStr("ouo.replay.source.id", truncate(rawSession, maxNameBytes))
	}
}

var (
	errReplayMalformed = errors.New("replay_malformed")
	errReplayTooLarge  = errors.New("replay_too_large")
)

// readSnapshot reads $snapshot_data (an array, or one event). Web events are
// made plain rrweb again; mobile events stay as sent. masked is set when the
// data holds the recorder's options.
func readSnapshot(data json.RawMessage, mobile bool, inflated *int64) (events []snapshotEvent, masked *bool, err error) {
	raws := items(data, maxSnapshotEvents+1)
	if len(data) > 0 && data[0] == '{' {
		raws = []json.RawMessage{data}
	}
	if len(raws) > maxSnapshotEvents {
		return nil, nil, errReplayTooLarge
	}
	for _, raw := range raws {
		var head struct {
			Type      int        `json:"type"`
			Timestamp flexString `json:"timestamp"`
			CV        flexString `json:"cv"`
		}
		if json.Unmarshal(raw, &head) != nil {
			return nil, nil, errReplayMalformed
		}
		if !mobile && head.CV != "" {
			if raw, err = inflateEvent(raw, string(head.CV), inflated); err != nil {
				return nil, nil, err
			}
		}
		var line bytes.Buffer
		if json.Compact(&line, raw) != nil {
			return nil, nil, errReplayMalformed
		}
		e := snapshotEvent{line: line.Bytes(), kind: head.Type}
		if ts := parseTime(string(head.Timestamp)); !ts.IsZero() {
			e.ts = ts.UnixMilli()
		}
		if !mobile && head.Type == rrwebCustom {
			if m := recorderMasking(raw); m != nil {
				masked = m
			}
		}
		events = append(events, e)
	}
	if len(events) == 0 {
		return nil, nil, errReplayMalformed
	}
	return events, masked, nil
}

// inflateEvent undoes posthog-js's partial compression (cv 2024-10): a gzip
// stream as a latin1 string in `data`, or in fields of `data`.
func inflateEvent(raw json.RawMessage, cv string, inflated *int64) (json.RawMessage, error) {
	var ev map[string]json.RawMessage
	if cv != rrwebCompressed || json.Unmarshal(raw, &ev) != nil {
		return nil, errReplayMalformed
	}
	delete(ev, "cv")
	data := ev["data"]
	if len(data) > 0 && data[0] == '"' {
		plain, err := inflateString(data, inflated)
		if err != nil {
			return nil, err
		}
		ev["data"] = plain
		return marshalPlain(ev)
	}
	var fields map[string]json.RawMessage
	if json.Unmarshal(data, &fields) != nil {
		return nil, errReplayMalformed
	}
	for _, k := range []string{"texts", "attributes", "removes", "adds"} {
		if v := fields[k]; len(v) > 0 && v[0] == '"' {
			plain, err := inflateString(v, inflated)
			if err != nil {
				return nil, err
			}
			fields[k] = plain
		}
	}
	b, err := marshalPlain(fields)
	if err != nil {
		return nil, err
	}
	ev["data"] = b
	return marshalPlain(ev)
}

func inflateString(v json.RawMessage, inflated *int64) (json.RawMessage, error) {
	if *inflated > maxInflated {
		return nil, errReplayTooLarge
	}
	var s string
	if json.Unmarshal(v, &s) != nil {
		return nil, errReplayMalformed
	}
	b := make([]byte, 0, len(s))
	for _, c := range s {
		if c > 0xff {
			return nil, errReplayMalformed
		}
		b = append(b, byte(c))
	}
	zr, err := gzip.NewReader(bytes.NewReader(b))
	if err != nil {
		return nil, errReplayMalformed
	}
	out, err := io.ReadAll(io.LimitReader(zr, maxInflated-*inflated+1))
	*inflated += int64(len(out)) // also what fails: it was as much work
	if err != nil {
		return nil, errReplayMalformed
	}
	if *inflated > maxInflated {
		return nil, errReplayTooLarge
	}
	if !json.Valid(out) {
		return nil, errReplayMalformed
	}
	return out, nil
}

// marshalPlain is json.Marshal without HTML escaping, which would grow recorded pages.
func marshalPlain(v any) (json.RawMessage, error) {
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	if enc.Encode(v) != nil {
		return nil, errReplayMalformed
	}
	return b.Bytes(), nil
}

// recorderMasking reads posthog-js's $session_options event: whether the
// recorder masks inputs or text. nil when the event is another one.
func recorderMasking(raw json.RawMessage) *bool {
	var ev struct {
		Data struct {
			Tag     string `json:"tag"`
			Payload struct {
				Options *struct {
					MaskAllInputs    json.RawMessage `json:"maskAllInputs"`
					MaskTextSelector flexString      `json:"maskTextSelector"`
				} `json:"sessionRecordingOptions"`
			} `json:"payload"`
		} `json:"data"`
	}
	if json.Unmarshal(raw, &ev) != nil || ev.Data.Tag != "$session_options" || ev.Data.Payload.Options == nil {
		return nil
	}
	o := ev.Data.Payload.Options
	masked := string(o.MaskAllInputs) != "false" || o.MaskTextSelector != ""
	return &masked
}

// chunk is one ouo.replay.chunk body. body is nil for a single event that does
// not fit in a chunk.
type chunk struct {
	body       []byte
	start, end int64
	keyframe   bool
}

// chunks packs events into gzip NDJSON, halving what is over the limit.
func chunks(events []snapshotEvent) []chunk {
	var c chunk
	var gz bytes.Buffer
	zw := gzip.NewWriter(&gz)
	for _, e := range events {
		_, _ = zw.Write(e.line)
		_, _ = zw.Write([]byte{'\n'})
		if e.ts > 0 && (c.start == 0 || e.ts < c.start) {
			c.start = e.ts
		}
		c.end = max(c.end, e.ts)
		c.keyframe = c.keyframe || e.kind == rrwebFullSnapshot
	}
	_ = zw.Close()
	if gz.Len() <= maxReplayChunk {
		c.body = gz.Bytes()
		return []chunk{c}
	}
	if len(events) == 1 {
		return []chunk{{}}
	}
	half := len(events) / 2
	return append(chunks(events[:half]), chunks(events[half:])...)
}
