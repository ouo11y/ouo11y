package ouoposthogreceiver

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"math/rand/v2"
	"reflect"
	"strings"
	"testing"
	"time"

	"go.opentelemetry.io/collector/pdata/plog"
)

// chunkLines reads a chunk back and checks what Muninn checks of it.
func chunkLines(t *testing.T, lr plog.LogRecord) []map[string]any {
	t.Helper()
	body := lr.Body().Bytes().AsRaw()
	a := lr.Attributes().AsRaw()
	sum := sha256.Sum256(body)
	if a["ouo.replay.sha256"] != hex.EncodeToString(sum[:]) || a["ouo.replay.byte_size"] != int64(len(body)) || len(body) == 0 || len(body) > 1<<20 {
		t.Errorf("hash or size of a %d byte chunk: %v", len(body), a)
	}
	for _, k := range []string{"session.id", "ouo.replay.id", "ouo.replay.stream.id"} {
		if s, _ := a[k].(string); !hex32Re.MatchString(s) {
			t.Errorf("%s = %v", k, a[k])
		}
	}
	zr, err := gzip.NewReader(bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	text, err := io.ReadAll(zr)
	if err != nil {
		t.Fatal(err)
	}
	var out []map[string]any
	for line := range strings.SplitSeq(strings.TrimSuffix(string(text), "\n"), "\n") {
		var m map[string]any
		if err := json.Unmarshal([]byte(line), &m); err != nil {
			t.Fatalf("%v in %q", err, line)
		}
		out = append(out, m)
	}
	return out
}

// latin1 is posthog-js's gzipToString: gzip, then one character per byte.
func latin1(t testing.TB, v any) string {
	b, _ := json.Marshal(v)
	var s strings.Builder
	for _, c := range gz(t, string(b)) {
		s.WriteRune(rune(c))
	}
	return s.String()
}

func snapshotBody(uuid, session, window string, events any, extra ...string) string {
	b, _ := json.Marshal(events)
	win := ""
	if window != "" {
		win = fmt.Sprintf(`,"$window_id":%q`, window)
	}
	return fmt.Sprintf(`[{"uuid":%q,"event":"$snapshot","timestamp":"2026-11-10T03:29:35Z","properties":{"token":"phc_test","$lib":"web","$session_id":%q%s,"$snapshot_data":%s%s}}]`,
		uuid, session, win, b, strings.Join(extra, ""))
}

func chunksOnly(recs []plog.LogRecord) (out []plog.LogRecord) {
	for _, r := range recs {
		if r.EventName() == "ouo.replay.chunk" {
			out = append(out, r)
		}
	}
	return out
}

type obj = map[string]any

func TestReplayFixture(t *testing.T) {
	var f fixture
	loadFixture(t, "web-s-snapshot-raw.json", &f)
	recs := chunksOnly(func() (out []plog.LogRecord) {
		for _, ld := range newTestTranslator(t).translate(f.job(t)) {
			out = append(out, allRecords(ld)...)
		}
		return out
	}())
	lr := single(t, recs, "ouo.replay.chunk")
	wantAttrs(t, lr, map[string]any{
		"session.id": sidHex, "ouo.replay.id": sidHex, "ouo.replay.stream.id": hexID(wid), "ouo.replay.sequence": 0, "ouo.replay.segment.index": 0,
		"ouo.replay.keyframe": true, "ouo.replay.start_time": 1794281369224, "ouo.replay.format": "rrweb/2", "ouo.replay.encoding": "gzip",
		"ouo.replay.masked": true, "ouo.replay.mode": "session", "ouo.replay.source.vendor": "posthog", "ouo.replay.source.id": sid,
	})
	lines := chunkLines(t, lr)

	// The kb holds the same request decoded by another program.
	var decoded struct {
		Selection []obj `json:"selection"`
	}
	loadFixture(t, "web-s-snapshot-decoded.json", &decoded)
	full := 0
	for _, want := range decoded.Selection {
		if want["type"] != 2.0 {
			continue
		}
		for _, got := range lines {
			if got["type"] == 2.0 && got["timestamp"] == want["timestamp"] {
				full++
				if !reflect.DeepEqual(got["data"], want["data"]) {
					t.Error("full snapshot differs")
				}
			}
		}
	}
	if full == 0 {
		t.Error("no full snapshot compared")
	}
	for _, l := range lines {
		if _, ok := l["cv"]; ok {
			t.Errorf("cv left in %.200v", l)
		}
	}
}

func TestReplayInflation(t *testing.T) {
	page := obj{"node": obj{"textContent": "é <b> & \u2028"}, "initialOffset": obj{"top": 0.0}}
	adds := []any{obj{"parentId": 1.0}}
	plain := []any{
		obj{"type": 2.0, "timestamp": 1000000000000.0, "data": page},
		obj{"type": 3.0, "timestamp": 1000000000001.0, "data": obj{"source": 0.0, "texts": []any{}, "attributes": []any{}, "removes": []any{}, "adds": adds}},
		obj{"type": 3.0, "timestamp": 1000000000002.0, "data": obj{"source": 8.0, "id": 4.0, "adds": adds}},
		obj{"type": 3.0, "timestamp": 1000000000003.0, "data": obj{"source": 2.0, "x": 1.5}},
	}
	wire := []any{
		obj{"type": 2, "timestamp": 1000000000000, "cv": "2024-10", "data": latin1(t, page)},
		obj{"type": 3, "timestamp": 1000000000001, "cv": "2024-10", "data": obj{"source": 0, "texts": latin1(t, []any{}), "attributes": []any{}, "removes": latin1(t, []any{}), "adds": latin1(t, adds)}},
		obj{"type": 3, "timestamp": 1000000000002, "cv": "2024-10", "data": obj{"source": 8, "id": 4, "adds": latin1(t, adds)}},
		plain[3],
	}
	lr := single(t, chunksOnly(newTestTranslator(t).body(classReplay, testNow, snapshotBody("a", sid, wid, wire))), "ouo.replay.chunk")
	var got []any
	for _, l := range chunkLines(t, lr) {
		got = append(got, l)
	}
	if !reflect.DeepEqual(got, plain) {
		t.Errorf("\n got %v\nwant %v", got, plain)
	}
	wantAttrs(t, lr, map[string]any{"ouo.replay.start_time": 1000000000000, "ouo.replay.end_time": 1000000000003, "ouo.replay.keyframe": true})

	for name, bad := range map[string]any{
		"not gzip":   obj{"type": 2, "cv": "2024-10", "data": "plain"},
		"not latin1": obj{"type": 2, "cv": "2024-10", "data": "\u1f8b"},
		"new cv":     obj{"type": 2, "cv": "2030-01", "data": latin1(t, page)},
		"no data":    obj{"type": 2, "cv": "2024-10"},
	} {
		tr := newTestTranslator(t)
		if recs := tr.body(classReplay, testNow, snapshotBody("a", sid, wid, []any{bad})); len(recs) != 0 || tr.drops["replay_malformed"] != 1 {
			t.Errorf("%s: %d records, drops %v", name, len(recs), tr.drops)
		}
	}
	tr := newTestTranslator(t)
	tr.body(classReplay, testNow, snapshotBody("b", sid, wid, []any{}))
	tr.body(classReplay, testNow, snapshotBody("c", "", wid, wire))
	if tr.drops["replay_malformed"] != 1 || tr.drops["replay_no_session"] != 1 {
		t.Errorf("drops %v", tr.drops)
	}
}

func TestReplayMasking(t *testing.T) {
	options := func(o obj) []any {
		return []any{obj{"type": 5, "timestamp": 1000000000000, "data": obj{"tag": "$session_options", "payload": obj{"sessionRecordingOptions": o}}}}
	}
	for _, tc := range []struct {
		options []any
		want    bool
	}{
		{[]any{obj{"type": 4, "timestamp": 1000000000000}}, true},
		{options(obj{"maskAllInputs": true}), true},
		{options(obj{}), true},
		{options(obj{"maskAllInputs": false}), false},
		{options(obj{"maskAllInputs": false, "maskTextSelector": "*"}), true},
	} {
		tr := newTestTranslator(t)
		tr.body(classReplay, testNow, snapshotBody("a", sid, wid, tc.options))
		// The options are known for the rest of the stream, not for another tab.
		next := chunksOnly(tr.body(classReplay, testNow, snapshotBody("b", sid, wid, []any{obj{"type": 3, "timestamp": 1000000000001}})))
		tab := chunksOnly(tr.body(classReplay, testNow, snapshotBody("c", sid, "other", []any{obj{"type": 3, "timestamp": 1000000000001}})))
		wantAttrs(t, next[0], map[string]any{"ouo.replay.masked": tc.want, "ouo.replay.sequence": 1})
		wantAttrs(t, tab[0], map[string]any{"ouo.replay.masked": true, "ouo.replay.sequence": 0})
	}
}

func TestMobileReplay(t *testing.T) {
	// V1 keeps replay in the properties; $lib can be missing.
	body := `[{"uuid":"a","api_key":"phc_test","event":"$snapshot","distinct_id":"d","properties":{"$session_id":"` + sid + `","$snapshot_source":"mobile",
		"$snapshot_data":[{"type":4,"timestamp":1794281369224,"data":{"href":"Home","width":390,"height":844}},{"type":2,"timestamp":1794281369225,"data":{"wireframes":[{"id":1, "cv":"2024-10"}]},"cv":"2024-10"}]}}]`
	tr := newTestTranslator(t)
	recs := tr.body(classReplay, testNow, body)
	if len(recs) != 2 || recs[0].EventName() != "session.start" {
		t.Fatalf("%d records", len(recs))
	}
	wantAttrs(t, recs[1], map[string]any{"ouo.replay.format": "posthog-mobile/1", "ouo.replay.keyframe": true, "ouo.replay.masked": true, "ouo.replay.stream.id": sidHex})
	if lines := chunkLines(t, recs[1]); lines[1]["cv"] != "2024-10" {
		t.Error("a mobile event was changed")
	}
}

func TestReplaySequenceAndKeyframes(t *testing.T) {
	tr := newTestTranslator(t)
	send := func(uuid, window string, kind int) plog.LogRecord {
		t.Helper()
		return single(t, chunksOnly(tr.body(classReplay, testNow, snapshotBody(uuid, sid, window, []any{obj{"type": kind, "timestamp": 1000000000000}}))), "ouo.replay.chunk")
	}
	for i, tc := range []struct {
		window         string
		kind, seq, idx int
	}{{"w", 4, 0, 0}, {"w", 2, 1, 1}, {"w", 3, 2, 1}, {"x", 2, 0, 0}, {"w", 2, 3, 3}, {"x", 3, 1, 0}, {"w", 3, 4, 3}} {
		wantAttrs(t, send(fmt.Sprint(i), tc.window, tc.kind), map[string]any{
			"ouo.replay.sequence": tc.seq, "ouo.replay.segment.index": tc.idx, "ouo.replay.keyframe": tc.kind == 2,
		})
	}
	if recs := tr.body(classReplay, testNow, snapshotBody("6", sid, "w", []any{obj{"type": 3}})); len(recs) != 0 || tr.drops["duplicate"] != 1 {
		t.Error("a resent snapshot was not skipped")
	}
}

func TestReplayIsSplit(t *testing.T) {
	rnd := rand.New(rand.NewPCG(1, 2))
	noise := func(n int) string {
		b := make([]byte, n)
		for i := range b {
			b[i] = byte(rnd.IntN(256))
		}
		return hex.EncodeToString(b)
	}
	events := []any{obj{"type": 2, "timestamp": 1000000000000, "data": noise(300 << 10)}}
	for i := range 20 {
		events = append(events, obj{"type": 3, "timestamp": 1000000000001 + i, "data": noise(300 << 10)})
	}
	tr := newTestTranslator(t)
	var recs []plog.LogRecord
	j := job{project: testProject(), class: classReplay, token: testToken, body: []byte(snapshotBody("a", sid, wid, events)), receivedAt: testNow}
	j.project.OuoProjectID = "web-store"
	batches := tr.translate(j)
	for _, ld := range batches {
		size := 0
		for _, lr := range chunksOnly(allRecords(ld)) {
			size += lr.Body().Bytes().Len()
			recs = append(recs, lr)
		}
		if size > maxBatchBytes {
			t.Errorf("export of %d bytes", size)
		}
	}
	n := 0
	for i, lr := range recs {
		for _, l := range chunkLines(t, lr) {
			if want := 1000000000000.0 + float64(n); l["timestamp"] != want {
				t.Fatalf("event %d out of order", n)
			}
			n++
		}
		wantAttrs(t, lr, map[string]any{"ouo.replay.sequence": i, "ouo.replay.keyframe": i == 0, "ouo.replay.segment.index": 0})
	}
	if n != len(events) || len(recs) < 6 {
		t.Errorf("%d events in %d chunks", n, len(recs))
	}

	// An event that fits in no chunk is the only one lost.
	recs = chunksOnly(tr.body(classReplay, testNow, snapshotBody("b", sid, "big", []any{
		obj{"type": 2, "timestamp": 1}, obj{"type": 3, "timestamp": 2, "data": noise(2 << 20)}, obj{"type": 3, "timestamp": 3},
	})))
	if len(recs) != 2 || tr.drops["replay_too_large"] != 1 {
		t.Errorf("%d chunks, drops %v", len(recs), tr.drops)
	}
	wantAttrs(t, recs[1], map[string]any{"ouo.replay.sequence": 1})
}

func TestReplayAfterARestart(t *testing.T) {
	restart := sidTime.Add(10 * time.Minute)
	tr := newTestTranslator(t)
	last := int64(-1)
	send := func(uuid, session string, at time.Time, kind int) plog.LogRecord {
		t.Helper()
		return single(t, chunksOnly(tr.body(classReplay, at, snapshotBody(uuid, session, "", []any{obj{"type": kind, "timestamp": at.UnixMilli()}}))), "ouo.replay.chunk")
	}
	seq := func(lr plog.LogRecord) int64 { v, _ := lr.Attributes().Get("ouo.replay.sequence"); return v.Int() }
	for i := range 5 {
		last = seq(send(fmt.Sprint(i), sid, sidTime.Add(time.Duration(i)*time.Second), 2-i%2))
	}
	if last != 4 {
		t.Fatalf("last %d", last)
	}
	for n := range 3 { // three restarts in a row, ten seconds apart
		at := restart.Add(time.Duration(n) * 10 * time.Second)
		tr.sessions = newSessions(StateConfig{MaxSessions: 100, TTL: 4 * time.Hour}, at)
		a, b := send("x", sid, at.Add(time.Second), 3), send("y", sid, at.Add(2*time.Second), 3)
		if seq(a) <= last || seq(b) != seq(a)+1 || seq(b) > 999_999_999 {
			t.Errorf("restart %d: %d, %d after %d", n, seq(a), seq(b), last)
		}
		// Not the old segment: its keyframe is unknown.
		wantAttrs(t, b, map[string]any{"ouo.replay.segment.index": seq(a), "ouo.replay.keyframe": false})
		last = seq(b)
	}
	// A session that began after the restart is new.
	fresh := "01a1c390-0000-7000-8000-000000000001"
	if n := seq(send("z", fresh, uuidTime(fresh).Add(time.Second), 2)); n != 0 {
		t.Errorf("a new session starts at %d", n)
	}
	// An id that carries no time may be an old one.
	if n := seq(send("q", "my-session", restart.Add(time.Hour), 2)); n == 0 {
		t.Error("an undated session started at 0")
	}
}
