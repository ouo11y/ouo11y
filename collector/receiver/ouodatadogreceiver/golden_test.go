package ouodatadogreceiver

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
	"strings"
	"testing"
	"time"

	"go.opentelemetry.io/collector/pdata/pcommon"
	"go.opentelemetry.io/collector/pdata/plog"
	"go.opentelemetry.io/collector/pdata/ptrace"
)

var (
	update   = flag.Bool("update", false, "write the translated.txt of every golden scenario; review the diff")
	captures = flag.String("captures", filepath.Join("testdata", "golden"), "folder of <sdk>/<scenario>/<request> captures")
)

// goldenProject is one value, as a row of the project table is: a sweep groups by it.
var goldenProject = testProject()

// TestGolden replays the real SDK captures of testdata/golden, one folder per
// request in the order they were sent, checks what must hold for any of them,
// and compares the records with the scenario's translated.txt.
func TestGolden(t *testing.T) {
	scenarios, _ := filepath.Glob(filepath.Join(*captures, "*", "*"))
	ran := false
	for _, dir := range scenarios {
		requests, _ := filepath.Glob(filepath.Join(dir, "*", "request.json"))
		if len(requests) == 0 {
			continue
		}
		ran = true
		slices.Sort(requests)
		t.Run(filepath.Base(filepath.Dir(dir))+"/"+filepath.Base(dir), func(t *testing.T) { golden(t, dir, requests) })
	}
	if !ran {
		t.Fatal("no captures in ", *captures)
	}
}

func golden(t *testing.T, dir string, requests []string) {
	tr := newTestTranslator()
	var got records
	var last time.Time
	for _, file := range requests {
		j, ok := goldenJob(t, file)
		if !ok {
			continue
		}
		last = j.receivedAt
		got.add(tr.translate(j))
	}
	tr.sessions.cfg.ViewIdle = 0
	got.add(tr.sweep(last))
	for _, r := range []string{"malformed", "encoding", "replay_malformed", "panic", "event_too_large", "too_many_events", "too_large"} {
		if tr.drops[r] > 0 {
			t.Errorf("%d dropped as %s", tr.drops[r], r)
		}
	}

	starts, sessionIDs, streams := map[string]int{}, map[string]bool{}, map[string][]int64{}
	for _, lr := range got.logs {
		a := lr.Attributes().AsRaw()
		if id, ok := a["session.id"].(string); ok {
			sessionIDs[id] = true
			if lr.EventName() == "session.start" {
				starts[id]++
			}
		}
		if lr.EventName() == "ouo.replay.chunk" {
			k := fmt.Sprint(a["ouo.replay.id"], "/", a["ouo.replay.stream.id"])
			streams[k] = append(streams[k], a["ouo.replay.sequence"].(int64))
		}
	}
	for id := range sessionIDs {
		if starts[id] != 1 {
			t.Errorf("session %s has %d session.start", id, starts[id])
		}
	}
	for k, seqs := range streams {
		slices.Sort(seqs) // a retry may be accepted after the segment behind it
		for i, s := range seqs {
			if s != int64(i) {
				t.Errorf("stream %s has sequences %v", k, seqs)
				break
			}
		}
	}
	checkTranslated(t, filepath.Join(dir, "translated.txt"), describe(got))
	t.Logf("%d requests, %d records, %d spans, %d sessions, %d replay streams, events %v, drops %v",
		len(requests), len(got.logs), len(got.spans), len(sessionIDs), len(streams), tr.events, tr.drops)
}

// records are all the log records and spans of some batches.
type records struct {
	logs  []plog.LogRecord
	spans []ptrace.Span
	res   []pcommon.Map
}

func (r *records) add(bs []batch) {
	for _, b := range bs {
		if b.isSpans {
			for _, rs := range b.traces.ResourceSpans().All() {
				r.res = append(r.res, rs.Resource().Attributes())
				for _, ss := range rs.ScopeSpans().All() {
					for _, sp := range ss.Spans().All() {
						r.spans = append(r.spans, sp)
					}
				}
			}
			continue
		}
		for _, rl := range b.logs.ResourceLogs().All() {
			r.res = append(r.res, rl.Resource().Attributes())
			for _, sl := range rl.ScopeLogs().All() {
				for _, lr := range sl.LogRecords().All() {
					r.logs = append(r.logs, lr)
				}
			}
		}
	}
}

// describe writes everything as text, a line per resource, record and span. The
// sizes and hashes of chunks are left out: they change with Go's gzip.
func describe(got records) string {
	var b strings.Builder
	line := func(a map[string]any) {
		for _, k := range slices.Sorted(maps.Keys(a)) {
			if !slices.Contains([]string{"event.name", "ouo.replay.sha256", "ouo.replay.byte_size"}, k) {
				v := fmt.Sprint(a[k])
				if strings.HasPrefix(fmt.Sprint(a["ouo.replay.format"]), "datadog-mobile") && k == "ouo.replay.stream.id" {
					v = "(random)"
				}
				fmt.Fprintf(&b, " %s=%q", k, truncate(v, 240))
			}
		}
		b.WriteByte('\n')
	}
	seen := map[string]bool{}
	for _, r := range got.res {
		if k := fmt.Sprint(r.AsRaw()); !seen[k] {
			seen[k] = true
			b.WriteString("resource")
			line(r.AsRaw())
		}
	}
	for _, lr := range got.logs {
		fmt.Fprintf(&b, "%s %s %s", lr.Timestamp().AsTime().Format("15:04:05.000"), lr.EventName(), lr.SeverityText())
		if body := lr.Body(); body.Type() == pcommon.ValueTypeStr {
			fmt.Fprintf(&b, " body=%q", truncate(body.Str(), 160))
		}
		if !lr.TraceID().IsEmpty() {
			fmt.Fprintf(&b, " trace=%s/%s", lr.TraceID(), lr.SpanID())
		}
		line(lr.Attributes().AsRaw())
	}
	for _, sp := range got.spans {
		fmt.Fprintf(&b, "%s span %q %s %s %s/%s parent=%q took=%s", sp.StartTimestamp().AsTime().Format("15:04:05.000"), sp.Name(), sp.Kind(), sp.Status().Code(),
			sp.TraceID(), sp.SpanID(), sp.ParentSpanID(), sp.EndTimestamp().AsTime().Sub(sp.StartTimestamp().AsTime()))
		line(sp.Attributes().AsRaw())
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
func goldenJob(t testing.TB, file string) (job, bool) {
	t.Helper()
	dir := filepath.Dir(file)
	var rq struct {
		Time     time.Time   `json:"time"`
		Method   string      `json:"method"`
		Path     string      `json:"path"`
		RawQuery string      `json:"raw_query"`
		Header   http.Header `json:"header"`
	}
	var rs struct {
		Status int `json:"status"`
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
	req := &http.Request{Method: rq.Method, URL: &url.URL{Path: rq.Path, RawQuery: rq.RawQuery}, Header: rq.Header}
	target, err := parseTarget(req)
	if err == nil && target.token == "" {
		t.Errorf("%s: no token found", dir)
	}
	if err != nil || rq.Method != http.MethodPost || rs.Status/100 != 2 || !translated(target.track) {
		return job{}, false
	}
	return newJob(goldenProject, target, req, body, rq.Time), true
}
