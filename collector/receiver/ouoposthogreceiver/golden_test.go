package ouoposthogreceiver

import (
	"encoding/json"
	"flag"
	"fmt"
	"maps"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"go.opentelemetry.io/collector/pdata/plog"
)

var update = flag.Bool("update", false, "write the translated.txt of every golden scenario; review the diff")

// TestGolden replays the real SDK captures of testdata/golden/<sdk>/<scenario>,
// one folder per request in the order they were sent, checks what must hold for
// any of them, and compares the records with the scenario's translated.txt.
func TestGolden(t *testing.T) {
	scenarios, _ := filepath.Glob(filepath.Join("testdata", "golden", "*", "*"))
	ran := false
	for _, dir := range scenarios {
		requests, _ := filepath.Glob(filepath.Join(dir, "*", "request.json"))
		if len(requests) == 0 {
			continue
		}
		ran = true
		slices.Sort(requests)
		t.Run(filepath.ToSlash(dir[len("testdata/golden/"):]), func(t *testing.T) { golden(t, dir, requests) })
	}
	if !ran {
		t.Skip("no captures in testdata/golden")
	}
}

func golden(t *testing.T, dir string, requests []string) {
	tr := newTestTranslator(t)
	var (
		records                                     []plog.LogRecord
		starts, wantSessions, wantEvents, gotEvents = map[string]int{}, map[string]bool{}, 0, 0
		streams                                     = map[string][]int64{}
	)
	for _, file := range requests {
		j, ok := goldenJob(t, file)
		if !ok {
			continue
		}
		before := tr.drops["malformed"] + tr.drops["encoding"] + tr.drops["replay_malformed"]
		text, err := readBody(j.body, j.query, j.encoding, tr.limit)
		if err != nil {
			t.Errorf("%s: %v", file, err)
			continue
		}
		if j.class != classLogs {
			raws, _, _, err := parseEvents(text)
			if err != nil {
				t.Errorf("%s: %v", file, err)
			}
			wantEvents += len(raws)
		}
		for _, ld := range tr.translate(j) {
			for _, rl := range ld.ResourceLogs().All() {
				if v, ok := rl.Resource().Attributes().Get("ouo.project.id"); !ok || v.Str() == "" {
					t.Errorf("%s: a record without ouo.project.id", file)
				}
			}
			records = append(records, allRecords(ld)...)
		}
		if after := tr.drops["malformed"] + tr.drops["encoding"] + tr.drops["replay_malformed"]; after != before {
			t.Errorf("%s: dropped as malformed (drops %v)", file, tr.drops)
		}
	}
	for _, lr := range records {
		a := lr.Attributes().AsRaw()
		if id, ok := a["session.id"].(string); ok {
			wantSessions[id] = true
			if lr.EventName() == "session.start" {
				starts[id]++
			}
		}
		if lr.EventName() == "ouo.replay.chunk" {
			chunkLines(t, lr)
			k := fmt.Sprint(a["ouo.replay.id"], "/", a["ouo.replay.stream.id"])
			streams[k] = append(streams[k], a["ouo.replay.sequence"].(int64))
		}
	}
	for id := range wantSessions {
		if starts[id] != 1 {
			t.Errorf("session %s has %d session.start", id, starts[id])
		}
	}
	for k, seqs := range streams {
		for i, s := range seqs {
			if s != seqs[0]+int64(i) {
				t.Errorf("stream %s has sequences %v", k, seqs)
				break
			}
		}
	}
	for k, n := range tr.events {
		if k != "logs true" && k != "logs false" {
			gotEvents += n
		}
	}
	if gotEvents != wantEvents {
		t.Errorf("%d events counted, %d sent", gotEvents, wantEvents)
	}
	checkTranslated(t, filepath.Join(dir, "translated.txt"), describe(t, records))
	t.Logf("%d requests, %d records, %d sessions, %d replay streams, events %v, drops %v",
		len(requests), len(records), len(wantSessions), len(streams), tr.events, tr.drops)
}

// typedInHarness is what the harness apps type or show as labels: the captures
// hold it (iOS puts it in $elements_chain), the records must not.
var typedInHarness = []string{"Ada Example", "Place order", "Add to cart"}

// describe writes records as text: a line per record with its attributes, and a
// line per replay stream. Chunk sizes and hashes are left out: they change with
// Go's gzip.
func describe(t *testing.T, records []plog.LogRecord) string {
	var b strings.Builder
	type stream struct {
		format, masked                   string
		first, next, events, start, last int64
		keyframes, segments              []int64
	}
	streams := map[string]*stream{}
	for _, lr := range records {
		a := lr.Attributes().AsRaw()
		if lr.EventName() == "ouo.replay.chunk" {
			k := fmt.Sprint("replay session=", a["session.id"], " stream=", a["ouo.replay.stream.id"])
			seq, start, end := a["ouo.replay.sequence"].(int64), a["ouo.replay.start_time"].(int64), a["ouo.replay.end_time"].(int64)
			s := streams[k]
			if s == nil {
				s = &stream{format: fmt.Sprint(a["ouo.replay.format"]), first: seq, next: seq, start: start}
				streams[k] = s
			}
			if seq != s.next || a["ouo.replay.format"] != s.format {
				t.Errorf("%s: sequence %d (%v) after %d (%s)", k, seq, a["ouo.replay.format"], s.next-1, s.format)
			}
			s.next, s.masked = seq+1, fmt.Sprint(a["ouo.replay.masked"])
			s.events += int64(len(chunkLines(t, lr)))
			s.start, s.last = min(s.start, start), max(s.last, end)
			if a["ouo.replay.keyframe"] == true {
				s.keyframes = append(s.keyframes, seq)
			}
			if seg := a["ouo.replay.segment.index"].(int64); !slices.Contains(s.segments, seg) {
				s.segments = append(s.segments, seg)
			}
			continue
		}
		fmt.Fprintf(&b, "%s %s %s", lr.Timestamp().AsTime().Format("15:04:05.000"), lr.EventName(), lr.SeverityText())
		if body := lr.Body().AsString(); body != "" {
			fmt.Fprintf(&b, " body=%q", truncate(body, 160))
		}
		for _, k := range slices.Sorted(maps.Keys(a)) {
			v := fmt.Sprint(a[k])
			for _, typed := range typedInHarness {
				if strings.Contains(v, typed) {
					t.Errorf("%s %s holds text of the screen: %q", lr.EventName(), k, v)
				}
			}
			if k != "event.name" && k != "ouo.posthog.event_uuid" {
				fmt.Fprintf(&b, " %s=%q", k, truncate(v, 160))
			}
		}
		b.WriteByte('\n')
	}
	for _, k := range slices.Sorted(maps.Keys(streams)) {
		s := streams[k]
		fmt.Fprintf(&b, "%s format=%s masked=%s sequences=%d..%d keyframes=%v segments=%v events=%d time=%d..%d\n",
			k, s.format, s.masked, s.first, s.next-1, s.keyframes, s.segments, s.events, s.start, s.last)
	}
	return b.String()
}

// checkTranslated compares the records of a capture with the reviewed ones.
func checkTranslated(t *testing.T, file, got string) {
	t.Helper()
	if *update {
		if err := os.WriteFile(file, []byte(got), 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	b, err := os.ReadFile(file)
	if err != nil {
		t.Fatalf("%v (go test -run TestGolden -update writes it)", err)
	}
	g, w := strings.Split(got, "\n"), strings.Split(string(b), "\n")
	for i := range max(len(g), len(w)) {
		if i >= len(g) || i >= len(w) || g[i] != w[i] {
			line := func(s []string) string { return strings.Join(s[min(i, len(s)):min(i+1, len(s))], "") }
			t.Errorf("%s:%d\n got %s\nwant %s", file, i+1, line(g), line(w))
			return
		}
	}
}

// goldenJob builds the job the receiver would have queued, and whether it would.
func goldenJob(t *testing.T, file string) (job, bool) {
	t.Helper()
	dir := filepath.Dir(file)
	var rq struct {
		Time     json.RawMessage `json:"time"`
		Method   string          `json:"method"`
		Path     string          `json:"path"`
		RawQuery string          `json:"raw_query"`
		Header   http.Header     `json:"header"`
	}
	var rs struct {
		Status int             `json:"status"`
		Body   json.RawMessage `json:"body"`
	}
	for name, v := range map[string]any{"request.json": &rq, "response.json": &rs} {
		b, err := os.ReadFile(filepath.Join(dir, name))
		if err == nil {
			err = json.Unmarshal(b, v)
		}
		if err != nil {
			t.Fatalf("%s: %v", dir, err)
		}
	}
	body, err := os.ReadFile(filepath.Join(dir, "body.bin"))
	if err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
	c := classify(rq.Path)
	if !c.capture() || rq.Method != http.MethodPost || rs.Status/100 != 2 {
		return job{}, false
	}
	req := &http.Request{Method: rq.Method, URL: &url.URL{Path: rq.Path, RawQuery: rq.RawQuery}, Header: rq.Header}
	token, _ := requestToken(req, body, 20<<20)
	if token == "" {
		t.Errorf("%s: no token found", dir)
	}
	received := parseTime(rawString(rq.Time))
	if received.IsZero() { // the SDK's own time is the next best
		if received = sentAt(req); received.IsZero() {
			received = time.Now()
		}
	}
	answer := []byte(rs.Body)
	if s, err := strconv.Unquote(string(rs.Body)); err == nil {
		answer = []byte(s)
	}
	return job{
		project: testProject(), class: c, token: token, body: body, query: req.URL.Query(), encoding: rq.Header.Get("Content-Encoding"),
		sentAt: sentAt(req), receivedAt: received, answer: parseAnswer(answer),
	}, true
}
