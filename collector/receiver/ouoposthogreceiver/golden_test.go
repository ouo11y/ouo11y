package ouoposthogreceiver

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"testing"
	"time"

	"go.opentelemetry.io/collector/pdata/plog"
)

// TestGolden replays the real SDK captures of testdata/golden/<sdk>/<scenario>,
// one folder per request in the order they were sent, and checks what must hold
// for any of them.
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
		t.Run(filepath.ToSlash(dir[len("testdata/golden/"):]), func(t *testing.T) { golden(t, requests) })
	}
	if !ran {
		t.Skip("no captures in testdata/golden")
	}
}

func golden(t *testing.T, requests []string) {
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
	t.Logf("%d requests, %d records, %d sessions, %d replay streams, events %v, drops %v",
		len(requests), len(records), len(wantSessions), len(streams), tr.events, tr.drops)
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
	token := requestToken(req, body, 20<<20)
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
