package ouodatadogreceiver // import "github.com/ouo11y/ouo11y/collector/receiver/ouodatadogreceiver"

import (
	"bytes"
	"compress/gzip"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"mime/multipart"

	"go.opentelemetry.io/collector/pdata/pcommon"
)

const (
	scopeReplay    = "ouo.replay"
	maxReplayChunk = 1 << 20 // Muninn's limit per chunk body
	maxSegments    = 100     // per request; the SDKs send 1 to 25
	maxSequence    = 999_999_999
)

var errReplayMalformed = errors.New("replay_malformed")

// segmentMeta is what the SDK says about a segment beside it.
type segmentMeta struct {
	Session struct {
		ID str `json:"id"`
	} `json:"session"`
	View struct {
		ID str `json:"id"`
	} `json:"view"`
	Start           *float64 `json:"start"`
	End             *float64 `json:"end"`
	HasFullSnapshot *bool    `json:"has_full_snapshot"`
	IndexInView     *float64 `json:"index_in_view"`
	RecordsCount    *float64 `json:"records_count"`
	Source          str      `json:"source"`
	Type            str      `json:"type"` // "resource" for the images of mobile replays
}

// replay turns a request of the replay track into Muninn chunks (spec section 8).
func (t *translator) replay(j job, body []byte, left *budget, out *output) error {
	segments, metas, images, err := readReplay(j, body)
	if err != nil {
		return err
	}
	for range images {
		t.drop(j.project, "replay_image")
	}
	if len(segments) == 0 && images > 0 {
		return nil
	}
	if len(segments) == 0 || len(segments) != len(metas) {
		return errReplayMalformed
	}
	for i, segment := range segments {
		if t.sessions.duplicate(j.project, "replay", metas[i].identity(segment)) {
			t.drop(j.project, "duplicate")
			continue
		}
		plain, err := left.inflate(segment)
		if err != nil {
			return err
		}
		if plain = bytes.TrimSpace(plain); !json.Valid(plain) {
			t.drop(j.project, "replay_malformed")
			continue
		}
		t.segment(j, metas[i], plain, out)
	}
	return nil
}

// readReplay splits the multipart body into its segments and what the SDK says
// about each: one object from a browser, an array from a mobile SDK.
func readReplay(j job, body []byte) (segments [][]byte, metas []segmentMeta, images int, err error) {
	_, params, err := mime.ParseMediaType(j.contentType)
	if err != nil || params["boundary"] == "" {
		return nil, nil, 0, errReplayMalformed
	}
	mr := multipart.NewReader(bytes.NewReader(body), params["boundary"])
	for {
		part, err := mr.NextRawPart()
		if err == io.EOF {
			return segments, metas, images, nil
		}
		if err != nil {
			return nil, nil, 0, errReplayMalformed
		}
		switch part.FormName() {
		case "segment":
			b, err := io.ReadAll(part)
			if err != nil || len(segments) == maxSegments {
				return nil, nil, 0, errReplayMalformed
			}
			segments = append(segments, b)
		case "image":
			images++
		case "event":
			b, err := io.ReadAll(io.LimitReader(part, maxEventBytes))
			if err != nil {
				return nil, nil, 0, errReplayMalformed
			}
			raws := items(b, maxSegments+1)
			if len(b) > 0 && b[0] == '{' {
				raws = []json.RawMessage{b}
			}
			for _, raw := range raws {
				var m segmentMeta
				if decode(raw, &m) != nil {
					return nil, nil, 0, errReplayMalformed
				}
				metas = append(metas, m)
			}
		}
	}
}

func (t *translator) segment(j job, m segmentMeta, plain []byte, out *output) {
	if m.Session.ID == "" || m.View.ID == "" {
		t.drop(j.project, "replay_no_session")
		return
	}
	sess := t.sessions.get(j.project, string(m.Session.ID), j.receivedAt)
	v := t.sessions.view(sess, string(m.View.ID))
	seq, keyframe, ok := v.stream.advance(v.id, m)
	if !ok {
		t.drop(j.project, "replay_malformed")
		return
	}
	var gz bytes.Buffer
	zw := gzip.NewWriter(&gz)
	_, _ = zw.Write(plain)
	_ = zw.Close()
	if gz.Len() > maxReplayChunk {
		// Muninn has room for the SDK's usual segments, but one of them may hold a huge page.
		t.drop(j.project, "replay_too_large")
		return
	}
	res := sess.res
	if res.platform == "" { // the recording came before any view
		res = newResource(firstString(string(m.Source), j.source), "")
		res.service, res.sdkVersion = firstString(j.project.ServiceName, "unknown_service"), j.sdkVersion
	}
	start, end := epoch(m.Start), epoch(m.End)
	if start.IsZero() || start.Sub(out.observed) > maxFuture {
		start = out.observed
	}
	if end.Before(start) {
		end = start
	}

	lr := out.record(res, scopeReplay)
	lr.SetEventName("ouo.replay.chunk")
	lr.SetTimestamp(pcommon.NewTimestampFromTime(start))
	lr.Body().SetEmptyBytes().FromRaw(gz.Bytes())
	sum := sha256.Sum256(gz.Bytes())
	a := lr.Attributes()
	a.PutStr("event.name", "ouo.replay.chunk")
	a.PutStr("session.id", sess.id)
	a.PutStr("ouo.view.id", v.id)
	a.PutStr("ouo.replay.id", sess.id)
	a.PutStr("ouo.replay.stream.id", v.stream.id)
	a.PutInt("ouo.replay.sequence", seq)
	a.PutInt("ouo.replay.segment.index", keyframe)
	a.PutBool("ouo.replay.keyframe", m.full())
	a.PutInt("ouo.replay.start_time", start.UnixMilli())
	a.PutInt("ouo.replay.end_time", end.UnixMilli())
	a.PutStr("ouo.replay.format", "datadog-browser/1")
	if res.platform == platformMobile {
		a.PutStr("ouo.replay.format", "datadog-mobile/1")
	}
	a.PutStr("ouo.replay.encoding", "gzip")
	a.PutStr("ouo.replay.sha256", hex.EncodeToString(sum[:]))
	a.PutInt("ouo.replay.byte_size", int64(gz.Len()))
	a.PutBool("ouo.replay.masked", sess.masked)
	a.PutStr("ouo.replay.mode", "session")
	a.PutStr("ouo.replay.source.vendor", "datadog")
	a.PutStr("ouo.replay.source.id", truncate(string(m.Session.ID), maxNameBytes))
	t.count(j.project, "replay_segment", true)
}

// identity is what stays the same when a segment is sent again: a mobile SDK
// writes its JSON anew for every attempt, with the keys in another order.
func (m segmentMeta) identity(segment []byte) []byte {
	if m.Start == nil || m.End == nil || m.RecordsCount == nil {
		return segment
	}
	index := -1.0
	if m.IndexInView != nil {
		index = *m.IndexInView
	}
	return fmt.Appendf(nil, "%q %q %v %v %v %v", m.Session.ID, m.View.ID, *m.Start, *m.End, *m.RecordsCount, index)
}

func (m segmentMeta) full() bool { return m.HasFullSnapshot != nil && *m.HasFullSnapshot }

// advance returns the sequence number of the view's next segment. A browser
// numbers them itself, so a chunk keeps its place whatever the bridge
// remembers; one that comes late does not know its keyframe and names itself.
// A mobile SDK does not number them, and Muninn refuses a second chunk for a
// number, so a bridge that forgot the view goes on in a new stream.
func (s *stream) advance(viewID string, m segmentMeta) (seq, keyframe int64, ok bool) {
	if m.IndexInView != nil {
		if *m.IndexInView < 0 || *m.IndexInView > maxSequence {
			return 0, 0, false
		}
		s.id, seq = viewID, int64(*m.IndexInView)
	} else {
		if s.id == "" {
			var id [16]byte
			_, _ = rand.Read(id[:])
			s.id = hex.EncodeToString(id[:])
		}
		seq = s.sequence
		s.sequence++
	}
	if seq < s.keyframe {
		return seq, seq, true
	}
	if m.full() {
		s.keyframe = seq
	}
	return seq, s.keyframe, true
}
