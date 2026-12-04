package app

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
)

const (
	sid    = "0123456789abcdef0123456789abcdef"
	rid    = "fedcba9876543210fedcba9876543210"
	stream = "00000000000000000000000000000001"
)

var t0 = time.Date(2026, 12, 4, 10, 0, 0, 0, time.UTC)

// record is one Loki line: its labels (stream labels and structured metadata merged).
type record struct {
	at     time.Time
	labels map[string]string
}

// fakeLoki answers query_range with the records whose event_name matches the query's
// event_name matcher (enough for the selectors the readers write), and an empty vector.
type fakeLoki struct {
	mu      sync.Mutex
	records []record
	queries []string
}

func (f *fakeLoki) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query().Get("query")
	f.mu.Lock()
	f.queries = append(f.queries, q)
	f.mu.Unlock()
	if r.URL.Path == "/loki/api/v1/query" {
		fmt.Fprint(w, `{"status":"success","data":{"resultType":"vector","result":[]}}`)
		return
	}
	type streamT struct {
		Stream map[string]string `json:"stream"`
		Values [][2]string       `json:"values"`
	}
	out := []streamT{}
	for _, rec := range f.records {
		if !selects(q, rec.labels) {
			continue
		}
		out = append(out, streamT{Stream: rec.labels, Values: [][2]string{{fmt.Sprint(rec.at.UnixNano()), ""}}})
	}
	b, _ := json.Marshal(out)
	fmt.Fprintf(w, `{"status":"success","data":{"resultType":"streams","result":%s}}`, b)
}

// selects is a rough LogQL matcher: event_name=~"a|b" / event_name="a" / the negative
// replay matcher, and session_id="...". Dots are written [.] in the readers' patterns.
func selects(q string, l map[string]string) bool {
	name := l["event_name"]
	if i := strings.Index(q, `event_name=~"`); i >= 0 {
		pat := q[i+len(`event_name=~"`):]
		pat = strings.ReplaceAll(pat[:strings.Index(pat, `"`)], "[.]", ".")
		ok := false
		for _, alt := range strings.Split(pat, "|") {
			if alt == name || alt == ".+" {
				ok = true
			}
		}
		if !ok {
			return false
		}
	}
	if strings.Contains(q, `event_name!~"ouo[.]replay[.]chunk"`) && name == "ouo.replay.chunk" {
		return false
	}
	if i := strings.Index(q, `session_id="`); i >= 0 {
		v := q[i+len(`session_id="`):]
		if l["session_id"] != v[:strings.Index(v, `"`)] {
			return false
		}
	}
	return true
}

func lbl(kv ...string) map[string]string {
	m := map[string]string{"ouo_project_id": "shop", "session_id": sid, "service_name": "frontend-web"}
	for i := 0; i+1 < len(kv); i += 2 {
		m[kv[i]] = kv[i+1]
	}
	return m
}

func newTestApp(t *testing.T, loki http.Handler, tempo, muninn http.HandlerFunc) *App {
	t.Helper()
	ls := httptest.NewServer(loki)
	ts := httptest.NewServer(tempo)
	ms := httptest.NewServer(muninn)
	t.Cleanup(func() { ls.Close(); ts.Close(); ms.Close() })
	a := New(Settings{LokiURL: ls.URL, TempoURL: ts.URL, MuninnURL: ms.URL}, "read-token", "")
	a.now = func() time.Time { return t0.Add(time.Hour) }
	a.loki.Now = a.now
	return a
}

// call goes through CallResource, the path Grafana uses, as a user with the given role.
func call(t *testing.T, a *App, role, path string) (int, http.Header, []byte) {
	t.Helper()
	u, _ := url.Parse(path)
	req := &backend.CallResourceRequest{
		PluginContext: backend.PluginContext{User: &backend.User{Login: "u", Role: role}},
		Path:          strings.TrimPrefix(u.Path, "/"), Method: http.MethodGet, URL: path,
	}
	var resp *backend.CallResourceResponse
	err := a.CallResource(backend.WithUser(context.Background(), req.PluginContext.User), req,
		backend.CallResourceResponseSenderFunc(func(r *backend.CallResourceResponse) error { resp = r; return nil }))
	if err != nil {
		t.Fatal(err)
	}
	h := http.Header{}
	for k, v := range resp.Headers {
		h[k] = v
	}
	return resp.Status, h, resp.Body
}

func decode[T any](t *testing.T, b []byte) T {
	t.Helper()
	var v T
	if err := json.Unmarshal(b, &v); err != nil {
		t.Fatalf("decode %s: %v", b, err)
	}
	return v
}

func unavailable(w http.ResponseWriter, _ *http.Request) { http.Error(w, "down at 10.0.0.7", 503) }

func shopRecords() []record {
	return []record{
		{t0, lbl("event_name", "browser.navigation", "url_full", "https://shop.example/", "enduser_id", "alice")},
		{t0.Add(time.Second), lbl("event_name", "exception", "severity_text", "ERROR", "exception_message", "boom", "trace_id", "11111111111111111111111111111111")},
		{t0.Add(2 * time.Second), lbl("event_name", "browser.web_vital", "browser_web_vital_name", "lcp", "browser_web_vital_value", "2100", "browser_web_vital_rating", "good")},
		{t0.Add(3 * time.Second), lbl("event_name", "ouo.replay.chunk")},
		{t0, lbl("event_name", "browser.navigation", "url_full", "https://shop.example/", "session_id", "ffffffffffffffffffffffffffffffff", "service_name", "checkout-app")},
	}
}

func TestSessionsRedactIdentityForViewers(t *testing.T) {
	a := newTestApp(t, &fakeLoki{records: shopRecords()}, unavailable, unavailable)

	status, h, body := call(t, a, "Viewer", "/sessions")
	if status != 200 || h.Get("Cache-Control") != "no-store" {
		t.Fatalf("status %d, cache %q: %s", status, h.Get("Cache-Control"), body)
	}
	type list struct {
		Sessions []struct{ ID, Service, User string } `json:"sessions"`
	}
	v := decode[list](t, body)
	if len(v.Sessions) != 2 || v.Sessions[0].User != "" || v.Sessions[1].User != "" {
		t.Fatalf("viewer list: %+v", v)
	}

	_, _, body = call(t, a, "Editor", "/sessions")
	e := decode[list](t, body)
	if len(e.Sessions) != 2 {
		t.Fatalf("editor list: %+v", e)
	}
	for _, s := range e.Sessions {
		if s.ID == sid && s.User != "alice" {
			t.Fatalf("editor should see the user: %+v", s)
		}
	}
}

func TestSessionDetailKeepsPartsThatRead(t *testing.T) {
	muninn := func(w http.ResponseWriter, r *http.Request) {
		if got := r.Header.Get("Authorization"); got != "Bearer read-token" {
			t.Errorf("muninn auth %q", got)
		}
		fmt.Fprintf(w, `{"replays":[{"replay_id":%q,"state":"complete","formats":["rrweb/2"]}]}`, rid)
	}
	a := newTestApp(t, &fakeLoki{records: shopRecords()}, unavailable, muninn)

	status, _, body := call(t, a, "Viewer", "/sessions/shop/"+sid)
	if status != 200 {
		t.Fatalf("status %d: %s", status, body)
	}
	if strings.Contains(string(body), "10.0.0.7") || strings.Contains(string(body), "alice") {
		t.Fatalf("answer leaks a store error or identity: %s", body)
	}
	d := decode[struct {
		Events []struct {
			Name       string            `json:"name"`
			Attributes map[string]string `json:"attributes"`
		} `json:"events"`
		Traces      []any  `json:"traces"`
		TracesError string `json:"traces_error"`
		Replays     []struct {
			ReplayID string `json:"replay_id"`
		} `json:"replays"`
	}](t, body)
	if len(d.Events) != 3 { // the chunk reference is left out
		t.Fatalf("events: %+v", d.Events)
	}
	if d.TracesError != "tempo could not be read" || d.Traces == nil {
		t.Fatalf("traces: %v %q", d.Traces, d.TracesError)
	}
	if len(d.Replays) != 1 || d.Replays[0].ReplayID != rid {
		t.Fatalf("replays: %+v", d.Replays)
	}
}

func TestSessionNotFoundAndBadID(t *testing.T) {
	a := newTestApp(t, &fakeLoki{}, unavailable, unavailable)
	if status, _, body := call(t, a, "Viewer", "/sessions/shop/"+sid); status != 404 {
		t.Fatalf("unknown session: %d %s", status, body)
	}
	if status, _, body := call(t, a, "Viewer", "/sessions/shop/not-an-id"); status != 400 {
		t.Fatalf("bad id: %d %s", status, body)
	}
}

func TestChunkPassesBytesAndFormat(t *testing.T) {
	// A body under 1 KiB goes out as it is; ServeChunk gzips larger ones for a gzip client.
	muninn := func(w http.ResponseWriter, r *http.Request) {
		want := "/api/v1/projects/shop/sessions/" + sid + "/replays/" + rid + "/streams/" + stream + "/chunks/3"
		if r.URL.Path != want {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("X-Ouo-Replay-Format", "rrweb/2")
		fmt.Fprint(w, `{"type":4}`+"\n")
	}
	a := newTestApp(t, &fakeLoki{}, unavailable, muninn)
	status, h, body := call(t, a, "Viewer", "/sessions/shop/"+sid+"/replays/"+rid+"/streams/"+stream+"/chunks/3")
	if status != 200 || h.Get("X-Ouo-Replay-Format") != "rrweb/2" || string(body) != `{"type":4}`+"\n" {
		t.Fatalf("chunk: %d %v %q", status, h, body)
	}
	if status, _, _ := call(t, a, "Viewer", "/sessions/shop/"+sid+"/replays/"+rid+"/streams/"+stream+"/chunks/x"); status != 400 {
		t.Fatalf("bad seq: %d", status)
	}
}

func TestStoreErrorsAreNotShown(t *testing.T) {
	a := newTestApp(t, http.HandlerFunc(unavailable), unavailable, unavailable)
	status, _, body := call(t, a, "Admin", "/sessions")
	if status != 502 || strings.Contains(string(body), "10.0.0.7") || !strings.Contains(string(body), "loki could not be read") {
		t.Fatalf("%d %s", status, body)
	}
}

func TestFunnelValidatesSteps(t *testing.T) {
	a := newTestApp(t, &fakeLoki{records: shopRecords()}, unavailable, unavailable)
	if status, _, body := call(t, a, "Viewer", "/funnel?steps=page:/"); status != 400 {
		t.Fatalf("one step: %d %s", status, body)
	}
	if status, _, body := call(t, a, "Viewer", "/funnel/dropped?steps=page:/,event:checkout&step=x"); status != 400 {
		t.Fatalf("bad step: %d %s", status, body)
	}
	status, _, body := call(t, a, "Viewer", "/funnel?steps="+url.QueryEscape("page:/,event:add_to_cart"))
	if status != 200 {
		t.Fatalf("funnel: %d %s", status, body)
	}
	f := decode[struct {
		Steps []struct{ Sessions int } `json:"steps"`
	}](t, body)
	if len(f.Steps) != 2 || f.Steps[0].Sessions != 2 {
		t.Fatalf("funnel: %s", body)
	}
}

func TestHealthSlicesTheRange(t *testing.T) {
	loki := &fakeLoki{records: shopRecords()}
	a := newTestApp(t, loki, unavailable, unavailable)
	from, to := t0.Add(-time.Hour).UnixMilli(), t0.Add(time.Hour).UnixMilli()
	status, _, body := call(t, a, "Viewer", fmt.Sprintf("/health?from=%d&to=%d&slices=4", from, to))
	if status != 200 {
		t.Fatalf("%d %s", status, body)
	}
	h := decode[struct {
		Totals struct{ Total, Errored int } `json:"totals"`
		Series []struct {
			From   time.Time           `json:"from"`
			Totals struct{ Total int } `json:"totals"`
		} `json:"series"`
	}](t, body)
	if h.Totals.Total != 2 || h.Totals.Errored != 1 || len(h.Series) != 4 {
		t.Fatalf("health: %s", body)
	}
	sum := 0
	for _, p := range h.Series {
		sum += p.Totals.Total
	}
	if sum != 2 || !h.Series[2].From.Equal(t0) {
		t.Fatalf("slices: %s", body)
	}
	if status, _, _ := call(t, a, "Viewer", "/health?slices=99"); status != 400 {
		t.Fatalf("slices bound: %d", status)
	}
}

func TestVitalsSummarisesWebAndMobile(t *testing.T) {
	recs := shopRecords()
	for i, v := range []string{"1500", "3000", "5000"} {
		rating := []string{"good", "needs-improvement", "poor"}[i]
		recs = append(recs, record{t0.Add(time.Duration(i) * time.Minute), lbl("event_name", "browser.web_vital", "browser_web_vital_name", "lcp", "browser_web_vital_value", v, "browser_web_vital_rating", rating)})
	}
	mob := func(kv ...string) record {
		return record{t0, lbl(append([]string{"service_name", "shop-app", "session_id", "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"}, kv...)...)}
	}
	recs = append(recs,
		mob("event_name", "ouo.app.start", "ouo_app_start_type", "cold", "ouo_app_start_duration_ms", "1800"),
		mob("event_name", "ouo.screen.display", "app_screen_name", "Cart", "ouo_screen_ttid_ms", "400"),
		mob("event_name", "app.jank", "ouo_frames_total", "100", "ouo_frames_slow", "10", "ouo_frames_frozen", "1"),
		mob("event_name", "ouo.stall", "ouo_stall_count", "2", "ouo_stall_total_ms", "900", "ouo_stall_longest_ms", "600"),
	)
	loki := &fakeLoki{records: recs}
	a := newTestApp(t, loki, unavailable, unavailable)
	status, _, body := call(t, a, "Viewer", "/vitals?project=shop")
	if status != 200 {
		t.Fatalf("%d %s", status, body)
	}
	v := decode[VitalsAnswer](t, body)
	if len(v.Web) != 1 || v.Web[0].Name != "lcp" || v.Web[0].Dist.Count != 4 || v.Web[0].Good != 2 || v.Web[0].Poor != 1 || v.Web[0].Dist.P75 != 3000 {
		t.Fatalf("web: %+v", v.Web)
	}
	if len(v.WebByService) != 1 || v.WebByService[0].Service != "frontend-web" {
		t.Fatalf("by service: %+v", v.WebByService)
	}
	m := v.Mobile
	if len(m.AppStart) != 1 || m.AppStart[0].Name != "cold" || m.AppStart[0].Dist.P50 != 1800 || m.TTID.Count != 1 ||
		m.Screens[0].Name != "Cart" || m.Frames.SlowRatio != 0.1 || m.Stalls.Count != 2 || m.Stalls.LongestMs != 600 {
		t.Fatalf("mobile: %+v", m)
	}
	for _, q := range loki.queries {
		if !strings.Contains(q, `ouo_project_id="shop"`) {
			t.Fatalf("project filter missing: %s", q)
		}
	}
	if status, _, _ := call(t, a, "Viewer", `/vitals?service=`+url.QueryEscape(`a"}`)); status != 400 {
		t.Fatalf("bad service: %d", status)
	}
}

func TestDistNearestRank(t *testing.T) {
	d := distOf([]float64{5, 1, 4, 2, 3})
	if d.Count != 5 || d.P50 != 3 || d.P75 != 4 || d.P90 != 5 || d.Max != 5 {
		t.Fatalf("%+v", d)
	}
	if (distOf(nil) != Dist{}) {
		t.Fatal("empty")
	}
}

func TestMeSaysWhetherIdentityShows(t *testing.T) {
	a := newTestApp(t, &fakeLoki{}, unavailable, unavailable)
	for role, want := range map[string]bool{"Viewer": false, "Editor": true, "Admin": true, "None": false} {
		_, _, body := call(t, a, role, "/me")
		if m := decode[struct{ Identity bool }](t, body); m.Identity != want {
			t.Fatalf("%s: %s", role, body)
		}
	}
}
