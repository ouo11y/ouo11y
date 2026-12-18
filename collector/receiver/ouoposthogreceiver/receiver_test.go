package ouoposthogreceiver

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"go.opentelemetry.io/collector/client"
	"go.opentelemetry.io/collector/component/componenttest"
	"go.opentelemetry.io/collector/consumer"
	"go.opentelemetry.io/collector/consumer/consumertest"
	"go.opentelemetry.io/collector/pdata/plog"
	"go.opentelemetry.io/collector/receiver/receivertest"
	"go.opentelemetry.io/otel/attribute"
	sdkmetric "go.opentelemetry.io/otel/sdk/metric"
	"go.opentelemetry.io/otel/sdk/metric/metricdata"

	"github.com/ouo11y/ouo11y/collector/receiver/ouoposthogreceiver/internal/metadata"
)

const testToken = "phc_test"

// seen is one request a fake upstream received.
type seen struct {
	method, uri, host string
	header            http.Header
	body              []byte
}

type fakeUpstream struct {
	*httptest.Server
	mu   sync.Mutex
	seen []seen
}

func newUpstream(t *testing.T, h http.HandlerFunc) *fakeUpstream {
	t.Helper()
	f := &fakeUpstream{}
	f.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		b, _ := io.ReadAll(req.Body)
		f.mu.Lock()
		f.seen = append(f.seen, seen{req.Method, req.RequestURI, req.Host, req.Header.Clone(), b})
		f.mu.Unlock()
		if h != nil {
			h(w, req)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"status":"Ok"}`)
	}))
	t.Cleanup(f.Close)
	return f
}

func (f *fakeUpstream) requests() []seen {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]seen(nil), f.seen...)
}

type harness struct {
	t      *testing.T
	r      *posthogReceiver
	sink   *consumertest.LogsSink
	reader *sdkmetric.ManualReader
	base   string
	client *http.Client
}

func start(t *testing.T, upstream string, mutate ...func(*Config)) *harness {
	t.Helper()
	cfg := createDefaultConfig().(*Config)
	cfg.ServerConfig.NetAddr.Endpoint = "127.0.0.1:0"
	cfg.Projects = []ProjectConfig{{Tokens: []string{testToken}, Upstream: upstream, OuoProjectID: "web-store", ServiceName: "store"}}
	for _, m := range mutate {
		m(cfg)
	}
	if err := cfg.Validate(); err != nil {
		t.Fatal(err)
	}
	h := &harness{t: t, sink: new(consumertest.LogsSink), reader: sdkmetric.NewManualReader(), client: &http.Client{
		Transport:     &http.Transport{DisableCompression: true},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}
	set := receivertest.NewNopSettings(metadata.Type)
	set.MeterProvider = sdkmetric.NewMeterProvider(sdkmetric.WithReader(h.reader))
	r, err := NewFactory().CreateLogs(context.Background(), set, cfg, h.sink)
	if err != nil {
		t.Fatal(err)
	}
	h.r = r.(*posthogReceiver)
	if err := r.Start(context.Background(), componenttest.NewNopHost()); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(h.stop)
	h.base = "http://" + h.r.addr.String()
	return h
}

// stop shuts the receiver down, which drains the queue: whatever was to be
// translated is in the sink afterwards.
func (h *harness) stop() {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := h.r.Shutdown(ctx); err != nil {
		h.t.Error(err)
	}
}

func (h *harness) do(method, target string, header map[string]string, body []byte) (*http.Response, []byte) {
	h.t.Helper()
	req, err := http.NewRequest(method, h.base+target, bytes.NewReader(body))
	if err != nil {
		h.t.Fatal(err)
	}
	for k, v := range header {
		req.Header.Set(k, v)
	}
	resp, err := h.client.Do(req)
	if err != nil {
		h.t.Fatalf("%s %s: %v", method, target, err)
	}
	defer resp.Body.Close()
	b, err := io.ReadAll(resp.Body)
	if err != nil {
		h.t.Fatal(err)
	}
	return resp, b
}

// metric sums the points of a counter whose attributes include want.
func (h *harness) metric(name string, want map[string]string) int64 {
	h.t.Helper()
	var rm metricdata.ResourceMetrics
	if err := h.reader.Collect(context.Background(), &rm); err != nil {
		h.t.Fatal(err)
	}
	var sum int64
	for _, sm := range rm.ScopeMetrics {
		for _, m := range sm.Metrics {
			data, ok := m.Data.(metricdata.Sum[int64])
			if m.Name != name || !ok {
				continue
			}
		points:
			for _, p := range data.DataPoints {
				for k, v := range want {
					if got, _ := p.Attributes.Value(attribute.Key(k)); got.Emit() != v {
						continue points
					}
				}
				sum += p.Value
			}
		}
	}
	return sum
}

func (h *harness) names() []string {
	var out []string
	for _, ld := range h.sink.AllLogs() {
		for _, lr := range allRecords(ld) {
			out = append(out, lr.EventName())
		}
	}
	return out
}

const sampleBatch = `{"api_key":"phc_test","batch":[{"uuid":"u1","event":"signup","properties":{"$lib":"web","$session_id":"01a1c380-ee3a-7f3c-86a1-56e08bd74251","plan":"pro"}}]}`

func TestForwardingIsExact(t *testing.T) {
	up := newUpstream(t, func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "https://shop.example")
		w.Header().Set("Access-Control-Allow-Credentials", "true")
		w.Header().Add("Vary", "Origin")
		w.Header().Add("Vary", "Accept")
		w.Header().Set("X-Odd", "kept")
		w.Header().Set("Connection", "X-Hop")
		w.Header().Set("X-Hop", "dropped")
		w.Header()["Content-Type"] = nil
		w.Header()["Date"] = nil
		w.WriteHeader(http.StatusAccepted)
		_, _ = io.WriteString(w, `{"status":"Ok"}`)
	})
	h := start(t, up.URL+"/base/")
	body := gz(t, sampleBatch)
	resp, got := h.do(http.MethodPost, "/i/v0/e/?ip=0&_=1794281375000&ver=1.447.6&x=a%2Fb+c;d", map[string]string{
		"Content-Type": "text/plain", "Origin": "https://shop.example", "X-Forwarded-For": "203.0.113.7, 10.0.0.1",
		"Accept-Encoding": "gzip, br", "User-Agent": "", "X-Custom": "1", "Te": "trailers",
	}, body)

	reqs := up.requests()
	if len(reqs) != 1 {
		t.Fatalf("%d upstream requests", len(reqs))
	}
	r := reqs[0]
	if r.method != http.MethodPost || r.uri != "/base/i/v0/e/?ip=0&_=1794281375000&ver=1.447.6&x=a%2Fb+c;d" {
		t.Errorf("request line: %s %s", r.method, r.uri)
	}
	if r.host != strings.TrimPrefix(up.URL, "http://") {
		t.Errorf("Host = %q", r.host)
	}
	if sha256.Sum256(r.body) != sha256.Sum256(body) {
		t.Error("body changed")
	}
	want := http.Header{
		"Content-Type": {"text/plain"}, "Origin": {"https://shop.example"}, "X-Forwarded-For": {"203.0.113.7, 10.0.0.1, 127.0.0.1"},
		"Accept-Encoding": {"gzip, br"}, "X-Custom": {"1"}, "Content-Length": r.header["Content-Length"],
	}
	if !maps.EqualFunc(r.header, want, equalValues) {
		t.Errorf("upstream header:\n got %v\nwant %v", r.header, want)
	}

	if resp.StatusCode != http.StatusAccepted || string(got) != `{"status":"Ok"}` {
		t.Errorf("answer: %d %s", resp.StatusCode, got)
	}
	resp.Header.Del("Content-Length")
	wantResp := http.Header{
		"Access-Control-Allow-Origin": {"https://shop.example"}, "Access-Control-Allow-Credentials": {"true"},
		"Vary": {"Origin", "Accept"}, "X-Odd": {"kept"},
	}
	if !maps.EqualFunc(resp.Header, wantResp, equalValues) {
		t.Errorf("answer header:\n got %v\nwant %v", resp.Header, wantResp)
	}
	h.stop()
	if n := h.names(); strings.Join(n, ",") != "session.start,signup" {
		t.Errorf("records: %v", n)
	}
	if h.metric("ouo_posthog_requests_total", map[string]string{"ouo.project.id": "web-store", "class": "events", "outcome": "forwarded", "status_code": "202"}) != 1 {
		t.Error("request not counted")
	}
}

func equalValues(a, b []string) bool { return strings.Join(a, "|") == strings.Join(b, "|") }

func TestPathsAreNotCleaned(t *testing.T) {
	up := newUpstream(t, nil)
	h := start(t, up.URL)
	for _, p := range []string{"//e/", "/api/a%2Fb/../c?token=phc_test", "/flags/?token=phc_test&"} {
		h.do(http.MethodPost, p, nil, []byte(sampleBatch))
		reqs := up.requests()
		if got := reqs[len(reqs)-1].uri; got != p {
			t.Errorf("sent %q, upstream saw %q", p, got)
		}
	}
}

func TestRouting(t *testing.T) {
	up, assets := newUpstream(t, nil), newUpstream(t, nil)
	pass, passAssets := newUpstream(t, nil), newUpstream(t, nil)
	row := func(c *Config) { c.Projects[0].AssetsUpstream = assets.URL }
	passthrough := func(c *Config) {
		c.PassthroughUpstream, c.PassthroughAssetsUpstream = pass.URL, passAssets.URL
	}
	for name, tc := range map[string]struct {
		method, target, body string
		passthrough          bool
		want                 *fakeUpstream
		status               int
	}{
		"capture":                        {"POST", "/e/", sampleBatch, true, up, 200},
		"other with a token":             {"GET", "/api/surveys/?token=phc_test", "", true, up, 200},
		"flags":                          {"POST", "/flags/?v=2", `{"token":"phc_test"}`, false, up, 200},
		"V1 ai events are only passed":   {"POST", "/i/v1/ai/events?token=phc_test", `{}`, false, up, 200},
		"config from the assets host":    {"GET", "/array/phc_test/config.js", "", true, assets, 200},
		"script without a token":         {"GET", "/static/array.js", "", true, passAssets, 200},
		"script, no passthrough":         {"GET", "/static/array.js", "", false, assets, 200},
		"preflight without a token":      {"OPTIONS", "/e/", "", false, up, 200},
		"legacy GET capture":             {"GET", "/e/?data=e30%3D&token=phc_test", "", false, up, 200},
		"unknown token":                  {"POST", "/e/", `{"api_key":"phc_x"}`, true, pass, 200},
		"unknown token's assets":         {"GET", "/array/phc_x/config", "", true, passAssets, 200},
		"unknown token, no passthrough":  {"POST", "/e/", `{"api_key":"phc_x"}`, false, nil, 401},
		"no token, no passthrough":       {"POST", "/s/", `[]`, false, nil, 401},
		"other, no passthrough":          {"POST", "/flags/", `{"token":"phc_x"}`, false, nil, 404},
		"unknown assets, no passthrough": {"GET", "/array/phc_x/config", "", false, nil, 404},
	} {
		t.Run(name, func(t *testing.T) {
			m := []func(*Config){row}
			if tc.passthrough {
				m = append(m, passthrough)
			}
			h := start(t, up.URL, m...)
			all := []*fakeUpstream{up, assets, pass, passAssets}
			before := map[*fakeUpstream]int{}
			for _, u := range all {
				before[u] = len(u.requests())
			}
			resp, body := h.do(tc.method, tc.target, nil, []byte(tc.body))
			if resp.StatusCode != tc.status {
				t.Errorf("status %d, want %d", resp.StatusCode, tc.status)
			}
			if tc.status == 401 && string(body) != `{"type":"authentication_error","code":"invalid_api_key"}` {
				t.Errorf("body %s", body)
			}
			for _, u := range all {
				if got, want := len(u.requests())-before[u], map[bool]int{true: 1}[u == tc.want]; got != want {
					t.Errorf("upstream %s got %d requests, want %d", u.URL, got, want)
				}
			}
			h.stop()
			if translated := len(h.names()) > 0; translated != (name == "capture") {
				t.Errorf("translated = %v", translated)
			}
		})
	}
}

func TestDefaultAssetsUpstream(t *testing.T) {
	for in, want := range map[string]string{
		"https://us.i.posthog.com": "https://us-assets.i.posthog.com", "https://eu.i.posthog.com/": "https://eu-assets.i.posthog.com",
		"https://posthog.example.com/ph/": "https://posthog.example.com/ph",
	} {
		p, err := newProject(ProjectConfig{Upstream: in})
		if err != nil || p.assets.String() != want {
			t.Errorf("%s: %v %v", in, p.assets, err)
		}
	}
}

func TestUpstreamDownAbortsTheConnection(t *testing.T) {
	up := newUpstream(t, nil)
	up.Close()
	h := start(t, up.URL)
	_, err := h.client.Post(h.base+"/e/", "text/plain", strings.NewReader(sampleBatch))
	if err == nil {
		t.Fatal("the SDK got an answer although PostHog was unreachable")
	}
	h.stop()
	if n := h.names(); len(n) != 0 {
		t.Errorf("translated %v", n)
	}
	if h.metric("ouo_posthog_requests_total", map[string]string{"outcome": "upstream_error"}) != 1 {
		t.Error("not counted")
	}
}

func TestUpstreamTimeout(t *testing.T) {
	release := make(chan struct{})
	up := newUpstream(t, func(http.ResponseWriter, *http.Request) { <-release })
	defer close(release)
	h := start(t, up.URL, func(c *Config) { c.UpstreamTimeout = 50 * time.Millisecond })
	if _, err := h.client.Post(h.base+"/e/", "text/plain", strings.NewReader(sampleBatch)); err == nil {
		t.Fatal("the SDK got an answer although PostHog did not")
	}
}

// A body PostHog breaks off must not look complete to the SDK.
func TestCutAnswerStaysCut(t *testing.T) {
	up := newUpstream(t, func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, "half")
		_ = http.NewResponseController(w).Flush()
		panic(http.ErrAbortHandler)
	})
	h := start(t, up.URL)
	resp, err := h.client.Get(h.base + "/static/array.js")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if b, err := io.ReadAll(resp.Body); err == nil {
		t.Errorf("complete answer %q", b)
	}
}

// Scripts and flag answers stream; the timeout covers the headers only.
func TestAnswersStream(t *testing.T) {
	second := make(chan struct{})
	up := newUpstream(t, func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, "first")
		_ = http.NewResponseController(w).Flush()
		<-second
		_, _ = io.WriteString(w, "second")
	})
	h := start(t, up.URL, func(c *Config) { c.UpstreamTimeout = 100 * time.Millisecond })
	resp, err := h.client.Get(h.base + "/static/array.js")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	buf := make([]byte, 5)
	if _, err := io.ReadFull(resp.Body, buf); err != nil || string(buf) != "first" {
		t.Fatalf("%q %v", buf, err)
	}
	time.Sleep(150 * time.Millisecond)
	close(second)
	if rest, err := io.ReadAll(resp.Body); err != nil || string(rest) != "second" {
		t.Errorf("%q %v", rest, err)
	}
}

// A page that unloads hangs up right after its beacon.
func TestClientHangUpDoesNotCancelTheForward(t *testing.T) {
	arrived, done := make(chan struct{}), make(chan error, 1)
	up := newUpstream(t, func(w http.ResponseWriter, req *http.Request) {
		close(arrived)
		select {
		case <-req.Context().Done():
			done <- errors.New("the forward was cancelled")
		case <-time.After(200 * time.Millisecond):
			_, _ = io.WriteString(w, `{"status":"Ok"}`)
			done <- nil
		}
	})
	h := start(t, up.URL)
	ctx, cancel := context.WithCancel(context.Background())
	go func() { <-arrived; cancel() }()
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, h.base+"/e/", strings.NewReader(sampleBatch))
	if _, err := h.client.Do(req); err == nil {
		t.Fatal("expected the client to hang up")
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	h.stop()
	if n := h.names(); len(n) != 2 {
		t.Errorf("records: %v", n)
	}
}

func TestTranslationFollowsTheAnswer(t *testing.T) {
	const replay = `[{"uuid":"r1","event":"$snapshot","properties":{"token":"phc_test","$lib":"web","$session_id":"01a1c380-ee3a-7f3c-86a1-56e08bd74251","$snapshot_data":[{"type":4,"timestamp":1794281369224,"data":{}}]}}]`
	const v1 = `{"created_at":"2026-12-18T10:00:00Z","batch":[
		{"uuid":"a","event":"kept","distinct_id":"d","session_id":"01a1c380-ee3a-7f3c-86a1-56e08bd74251","properties":{"$lib":"posthog-ios","token":"a push token"}},
		{"uuid":"b","event":"dropped","distinct_id":"d","properties":{"$lib":"posthog-ios"}},
		{"uuid":"c","event":"again","distinct_id":"d","properties":{"$lib":"posthog-ios"}}]}`
	results := `{"results":{"a":{"result":"ok"},"b":{"result":"drop"},"c":{"result":"retry"}}}`
	for name, tc := range map[string]struct {
		target, body string
		status       int
		answer       []byte
		want         string
	}{
		"5xx":                        {"/e/", sampleBatch, 503, nil, ""},
		"4xx":                        {"/e/", sampleBatch, 400, nil, ""},
		"redirect":                   {"/e/", sampleBatch, 302, nil, ""},
		"replay":                     {"/s/", replay, 200, []byte(`{"status":"Ok"}`), "session.start,ouo.replay.chunk"},
		"replay over quota":          {"/s/", replay, 200, []byte(`{"status":"Ok","quota_limited":["recordings"]}`), ""},
		"V1 per event":               {"/i/v1/analytics/events", v1, 200, []byte(results), "session.start,kept"},
		"V1 per event, gzip answer":  {"/i/v1/analytics/events", v1, 200, gz(t, results), "session.start,kept"},
		"V1 with unreadable results": {"/i/v1/analytics/events", v1, 200, []byte("?"), "session.start,kept,dropped,again"},
	} {
		t.Run(name, func(t *testing.T) {
			up := newUpstream(t, func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Location", "/elsewhere")
				w.WriteHeader(tc.status)
				_, _ = w.Write(tc.answer)
			})
			h := start(t, up.URL)
			resp, got := h.do(http.MethodPost, tc.target, map[string]string{"Authorization": "Bearer phc_test"}, []byte(tc.body))
			if resp.StatusCode != tc.status || !bytes.Equal(got, tc.answer) {
				t.Errorf("answer %d %q", resp.StatusCode, got)
			}
			h.stop()
			if n := strings.Join(h.names(), ","); n != tc.want {
				t.Errorf("records %q, want %q", n, tc.want)
			}
		})
	}
}

func TestBodyLimit(t *testing.T) {
	up := newUpstream(t, nil)
	h := start(t, up.URL, func(c *Config) { c.ServerConfig.MaxRequestBodySize = 100 })
	if resp, _ := h.do(http.MethodPost, "/e/", nil, []byte(sampleBatch)); resp.StatusCode != http.StatusRequestEntityTooLarge {
		t.Errorf("status %d", resp.StatusCode)
	}
	if n := len(up.requests()); n != 0 {
		t.Errorf("forwarded %d", n)
	}
}

func TestLargeBodyIsForwardedNotTranslated(t *testing.T) {
	up := newUpstream(t, nil)
	h := start(t, up.URL, func(c *Config) { c.MaxTranslateBytes = 100 })
	h.do(http.MethodPost, "/e/", nil, []byte(sampleBatch))
	h.stop()
	if len(up.requests()) != 1 || len(h.names()) != 0 || h.metric("ouo_posthog_translate_dropped_total", map[string]string{"reason": "too_large"}) != 1 {
		t.Error("expected one forward and one too_large drop")
	}
}

func TestAnswerLocally(t *testing.T) {
	h := start(t, upstreamNone, func(c *Config) {
		c.Projects[0].RemoteConfig = map[string]any{"surveys": true}
	})
	for name, tc := range map[string]struct {
		method, target, body string
		status               int
		contains             string
	}{
		"capture":        {"POST", "/e/", sampleBatch, 200, `{"status":"Ok"}`},
		"beacon":         {"POST", "/e/?beacon=1", sampleBatch, 204, ""},
		"V1":             {"POST", "/i/v1/analytics/events?token=phc_test", `{"batch":[]}`, 200, `{"results":{}}`},
		"flags":          {"POST", "/flags/?v=2", `{"token":"phc_test"}`, 200, `"flags":{}`},
		"decide":         {"POST", "/decide?v=3", `{"token":"phc_test"}`, 200, `"featureFlagPayloads":{}`},
		"config":         {"GET", "/array/phc_test/config", "", 200, `"sessionRecording":{"endpoint":"/s/"}`},
		"config clicks":  {"GET", "/array/phc_test/config", "", 200, `"autocapture_opt_out":false`},
		"config row key": {"GET", "/array/phc_test/config", "", 200, `"surveys":true`},
		"config.js":      {"GET", "/array/phc_test/config.js", "", 200, `window._POSTHOG_REMOTE_CONFIG["phc_test"]={config:{`},
		"script":         {"GET", "/static/array.js", "", 404, ""},
		"array.js":       {"GET", "/array/phc_test/array.js", "", 404, ""},
		"other":          {"GET", "/api/surveys?token=phc_test", "", 404, ""},
		"preflight":      {"OPTIONS", "/e/", "", 204, ""},
	} {
		t.Run(name, func(t *testing.T) {
			resp, body := h.do(tc.method, tc.target, map[string]string{"Origin": "https://shop.example", "Access-Control-Request-Headers": "content-type,x-a"}, []byte(tc.body))
			if resp.StatusCode != tc.status || !strings.Contains(string(body), tc.contains) {
				t.Errorf("%d %s", resp.StatusCode, body)
			}
			if resp.Header.Get("Access-Control-Allow-Origin") != "https://shop.example" || resp.Header.Get("Access-Control-Allow-Credentials") != "true" {
				t.Errorf("CORS: %v", resp.Header)
			}
			if tc.method == "OPTIONS" && (resp.Header.Get("Access-Control-Allow-Headers") != "content-type,x-a" || resp.Header.Get("Access-Control-Allow-Methods") != "GET, POST, OPTIONS") {
				t.Errorf("preflight: %v", resp.Header)
			}
		})
	}
	h.stop()
	// The beacon or the capture came first; the other is a resend of the same uuid.
	if n := strings.Join(h.names(), ","); n != "session.start,signup" {
		t.Errorf("records %q", n)
	}
}

func TestLocalModeServesScriptsFromAssetsUpstream(t *testing.T) {
	assets := newUpstream(t, nil)
	h := start(t, upstreamNone, func(c *Config) { c.Projects[0].AssetsUpstream = assets.URL })
	h.do(http.MethodGet, "/static/array.js", nil, nil)
	h.do(http.MethodGet, "/array/phc_test/config", nil, nil)
	if r := assets.requests(); len(r) != 1 || r[0].uri != "/static/array.js" {
		t.Errorf("%v", r)
	}
}

type authConsumer struct {
	consumertest.Consumer
	got chan client.Info
}

func (c authConsumer) ConsumeLogs(ctx context.Context, _ plog.Logs) error {
	c.got <- client.FromContext(ctx)
	return nil
}

func TestClientInfo(t *testing.T) {
	h := start(t, upstreamNone)
	c := authConsumer{consumertest.NewNop(), make(chan client.Info, 1)}
	h.r.next = c
	h.do(http.MethodPost, "/e/", map[string]string{"X-Forwarded-For": "203.0.113.7"}, []byte(sampleBatch))
	info := <-c.got
	if info.Auth.GetAttribute("username") != "web-store" || info.Addr.String() != "127.0.0.1" || info.Metadata.Get("x-forwarded-for")[0] != "203.0.113.7" {
		t.Errorf("%+v", info)
	}
}

func TestQueueBounds(t *testing.T) {
	block := make(chan struct{})
	h := start(t, upstreamNone, func(c *Config) { c.TranslateQueueSize, c.TranslateQueueBytes = 1, 2000 })
	next := consumerFunc(func() { <-block })
	h.r.next = next
	// One in the worker, one in the queue, the third does not fit.
	for range 3 {
		h.do(http.MethodPost, "/e/", nil, []byte(sampleBatch))
		time.Sleep(50 * time.Millisecond)
	}
	if h.metric("ouo_posthog_translate_dropped_total", map[string]string{"reason": "queue_full"}) != 1 {
		t.Error("queue_full not counted")
	}
	h.do(http.MethodPost, "/e/", nil, []byte(strings.Replace(sampleBatch, "pro", strings.Repeat("x", 2500), 1)))
	if h.metric("ouo_posthog_translate_dropped_total", map[string]string{"reason": "queue_bytes"}) != 1 {
		t.Error("queue_bytes not counted")
	}
	close(block)
}

type consumerFunc func()

func (f consumerFunc) ConsumeLogs(context.Context, plog.Logs) error { f(); return nil }
func (consumerFunc) Capabilities() consumer.Capabilities            { return consumer.Capabilities{} }

func TestPanicDropsTheRequestOnly(t *testing.T) {
	h := start(t, upstreamNone)
	calls := 0
	h.r.next = consumerFunc(func() {
		if calls++; calls == 1 {
			panic("translator bug")
		}
	})
	h.do(http.MethodPost, "/e/", nil, []byte(sampleBatch))
	h.do(http.MethodPost, "/e/", nil, []byte(strings.Replace(sampleBatch, "u1", "u2", 1)))
	h.stop()
	if calls != 2 || h.metric("ouo_posthog_translate_dropped_total", map[string]string{"reason": "panic"}) != 1 {
		t.Errorf("calls %d", calls)
	}
}

func TestConfigValidate(t *testing.T) {
	ok := func() *Config {
		c := createDefaultConfig().(*Config)
		c.Projects = []ProjectConfig{{Tokens: []string{"phc_a"}, Upstream: "https://us.i.posthog.com", OuoProjectID: "a", ServiceName: "a"}}
		return c
	}
	if err := ok().Validate(); err != nil {
		t.Fatal(err)
	}
	for want, m := range map[string]func(*Config){
		"projects must not be empty": func(c *Config) { c.Projects = nil },
		"tokens must not be empty":   func(c *Config) { c.Projects[0].Tokens = nil },
		"bare PostHog project token": func(c *Config) { c.Projects[0].Tokens = []string{"a b"} },
		"already used":               func(c *Config) { c.Projects = append(c.Projects, c.Projects[0]) },
		"upstream must be":           func(c *Config) { c.Projects[0].Upstream = "us.i.posthog.com" },
		"assets_upstream must":       func(c *Config) { c.Projects[0].AssetsUpstream = "ftp://x" },
		"only used with upstream":    func(c *Config) { c.Projects[0].RemoteConfig = map[string]any{"a": 1} },
		"ouo_project_id must match":  func(c *Config) { c.Projects[0].OuoProjectID = "A" },
		"service_name must not":      func(c *Config) { c.Projects[0].ServiceName = "" },
		"passthrough_upstream must":  func(c *Config) { c.PassthroughUpstream = "x" },
		"needs passthrough_upstream": func(c *Config) { c.PassthroughAssetsUpstream = "https://x" },
		"must be positive":           func(c *Config) { c.State.MaxSessions = 0 },
	} {
		c := ok()
		m(c)
		if err := c.Validate(); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("want %q, got %v", want, err)
		}
	}
}
