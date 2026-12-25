package ouodatadogreceiver

import (
	"bytes"
	"compress/gzip"
	"compress/zlib"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"io"
	"mime/multipart"
	"strings"
	"testing"
)

type part struct{ name, content string }

func multipartJob(t *testing.T, parts ...part) (string, func(*job)) {
	t.Helper()
	var b bytes.Buffer
	w := multipart.NewWriter(&b)
	for _, p := range parts {
		f, err := w.CreateFormFile(p.name, "blob")
		if err != nil {
			t.Fatal(err)
		}
		_, _ = io.WriteString(f, p.content)
	}
	_ = w.Close()
	return b.String(), func(j *job) { j.contentType = w.FormDataContentType() }
}

func deflate(s string) string {
	var b bytes.Buffer
	w := zlib.NewWriter(&b)
	_, _ = io.WriteString(w, s)
	_ = w.Close()
	return b.String()
}

func meta(view, more string) string {
	return fmt.Sprintf(`{"session":{"id":%q},"view":{"id":%q},"start":%d,"end":%d%s}`, sid, view, at, at+5000, more)
}

func (tt *testTranslator) replaySend(t *testing.T, parts ...part) records {
	t.Helper()
	body, m := multipartJob(t, parts...)
	return tt.send("replay", body, m)
}

func TestBrowserReplay(t *testing.T) {
	tr := newTestTranslator()
	segment := `{"records":[{"type":4,"timestamp":1}],"source":"browser"}` + "\n"
	got := tr.replaySend(t, part{"segment", deflate(segment)}, part{"event", meta(vid, `,"index_in_view":7,"has_full_snapshot":true,"source":"browser"`)})
	lr := got.one(t, "ouo.replay.chunk")
	wantAttrs(t, lr.Attributes(), map[string]any{
		"ouo.replay.id": sidHex, "ouo.replay.stream.id": hexID(vid), "ouo.replay.sequence": 7, "ouo.replay.segment.index": 7, "ouo.replay.keyframe": true,
		"ouo.replay.format": "datadog-browser/1", "ouo.replay.start_time": at, "ouo.replay.end_time": at + 5000, "ouo.replay.masked": true,
	})
	zr, err := gzip.NewReader(bytes.NewReader(lr.Body().Bytes().AsRaw()))
	if err != nil {
		t.Fatal(err)
	}
	if b, _ := io.ReadAll(zr); string(b) != strings.TrimSpace(segment) {
		t.Errorf("chunk %s", b)
	}
	// A retry has another boundary but the same segment.
	if got = tr.replaySend(t, part{"segment", deflate(segment)}, part{"event", meta(vid, `,"index_in_view":7`)}); len(got.logs) != 0 || tr.drops["duplicate"] != 1 {
		t.Error(got.names(), tr.drops)
	}
}

// Mobile segments have no number of their own. A bridge that forgot the view
// must not give one out again.
func TestMobileReplay(t *testing.T) {
	tr := newTestTranslator()
	send := func(tr *testTranslator, n int) records {
		return tr.replaySend(t, part{"segment", deflate(fmt.Sprintf(`{"n":%d}`, n))}, part{"segment", deflate(fmt.Sprintf(`{"n":%d}`, n+1))},
			part{"event", "[" + meta(vid, `,"has_full_snapshot":true,"source":"ios"`) + "," + meta(vid, `,"source":"ios"`) + "]"})
	}
	a, b, c := send(tr, 0), send(tr, 2), send(newTestTranslator(), 4)
	for i, lr := range append(a.logs, b.logs...) {
		wantAttrs(t, lr.Attributes(), map[string]any{"ouo.replay.sequence": i, "ouo.replay.segment.index": i / 2 * 2, "ouo.replay.format": "datadog-mobile/1"})
	}
	stream := func(r records) any { return r.logs[0].Attributes().AsRaw()["ouo.replay.stream.id"] }
	if stream(a) != stream(b) || stream(a) == stream(c) {
		t.Error("streams", stream(a), stream(b), stream(c))
	}
}

// A mobile SDK writes a segment anew when it sends it again.
func TestMobileReplayRetry(t *testing.T) {
	tr := newTestTranslator()
	m := part{"event", "[" + meta(vid, `,"records_count":2`) + "]"}
	tr.replaySend(t, part{"segment", deflate(`{"a":1,"b":2}`)}, m).one(t, "ouo.replay.chunk")
	if got := tr.replaySend(t, part{"segment", deflate(`{"b":2,"a":1}`)}, m); len(got.logs) != 0 || tr.drops["duplicate"] != 1 {
		t.Error(got.names(), tr.drops)
	}
	tr.replaySend(t, part{"segment", deflate(`{"b":2,"a":1}`)}, part{"event", "[" + meta(vid, `,"records_count":3`) + "]"}).one(t, "ouo.replay.chunk")
}

func TestReplayMasking(t *testing.T) {
	for level, masked := range map[string]bool{"allow": false, "mask": true, "mask-user-input": true, "": true} {
		tr := newTestTranslator()
		tr.send("rum", viewEvent("browser", 1, "", `,"privacy":{"replay_level":"`+level+`"}`))
		got := tr.replaySend(t, part{"segment", "{}"}, part{"event", meta(vid, `,"index_in_view":0`)})
		wantAttrs(t, got.one(t, "ouo.replay.chunk").Attributes(), map[string]any{"ouo.replay.masked": masked})
	}
}

func TestReplayDrops(t *testing.T) {
	random := make([]byte, 1<<20)
	_, _ = rand.Read(random)
	for reason, parts := range map[string][]part{
		"replay_too_large":  {{"segment", `{"a":"` + hex.EncodeToString(random) + `"}`}, {"event", meta(vid, "")}},
		"replay_image":      {{"image", "png"}, {"event", `{"type":"resource"}`}},
		"replay_malformed":  {{"segment", "not JSON"}, {"event", meta(vid, "")}},
		"replay_no_session": {{"segment", "{}"}, {"event", `{}`}},
		"too_large":         {{"segment", deflate(strings.Repeat(" ", 30<<20))}, {"segment", deflate(strings.Repeat(" ", 31<<20))}, {"event", "[" + meta(vid, "") + "," + meta(vid, "") + "]"}},
	} {
		tr := newTestTranslator()
		if got := tr.replaySend(t, parts...); len(got.logs) != 0 || tr.drops[reason] == 0 {
			t.Errorf("%s: records %q, drops %v", reason, got.names(), tr.drops)
		}
	}
	tr := newTestTranslator()
	for _, parts := range [][]part{{{"segment", "{}"}}, {{"event", meta(vid, "")}}, {{"segment", "{}"}, {"event", "[" + meta(vid, "") + "," + meta(vid, "") + "]"}}, {{"segment", "{}"}, {"event", meta(vid, `,"index_in_view":-1`)}}} {
		tr.replaySend(t, parts...)
	}
	if tr.drops["replay_malformed"] != 4 {
		t.Error(tr.drops)
	}
}

// Muninn takes 16 MiB in one export.
// A segment that comes late does not move the keyframe back for the next ones.
func TestLateSegment(t *testing.T) {
	var s stream
	for _, c := range []struct {
		seq, keyframe float64
		full          bool
	}{{0, 0, true}, {5, 5, true}, {3, 3, false}, {6, 5, false}} {
		if seq, keyframe, ok := s.advance("v", segmentMeta{IndexInView: &c.seq, HasFullSnapshot: &c.full}); !ok || float64(seq) != c.seq || float64(keyframe) != c.keyframe {
			t.Errorf("%v: got %d, %d, %v", c, seq, keyframe, ok)
		}
	}
}

func TestReplayIsSplit(t *testing.T) {
	var parts []part
	var metas []string
	for i := range 24 {
		b := make([]byte, 400_000)
		_, _ = rand.Read(b)
		parts = append(parts, part{"segment", `{"a":"` + hex.EncodeToString(b) + `"}`})
		metas = append(metas, meta(vid, fmt.Sprintf(`,"index_in_view":%d`, i)))
	}
	body, m := multipartJob(t, append(parts, part{"event", "[" + strings.Join(metas, ",") + "]"})...)
	j := job{project: testProject(), target: target{track: "replay"}, body: []byte(body), receivedAt: testNow}
	m(&j)
	batches := newTestTranslator().translate(j)
	var r records
	r.add(batches)
	if len(batches) < 2 || len(r.logs) != 24 {
		t.Errorf("%d batches, %d chunks", len(batches), len(r.logs))
	}
}
