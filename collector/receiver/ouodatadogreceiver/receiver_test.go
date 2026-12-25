package ouodatadogreceiver

import (
	"bytes"
	"context"
	"errors"
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
	"slices"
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

	"github.com/ouo11y/ouo11y/collector/receiver/ouodatadogreceiver/internal/metadata"
)

const testToken = "pub00000000000000000000000000000000"

// seen is one request a fake intake received.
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
		w.WriteHeader(http.StatusAccepted)
		_, _ = io.WriteString(w, `{"request_id":"1"}`)
	}))
	t.Cleanup(f.Close)
	return f
}

func (f *fakeUpstream) requests() []seen {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.seen)
}

type harness struct {
	t      *testing.T
	r      *datadogReceiver
	sink   *consumertest.LogsSink
	traces *consumertest.TracesSink
	reader *sdkmetric.ManualReader
	base   string
	client *http.Client
}

func start(t *testing.T, upstream string, mutate ...func(*Config)) *harness {
	t.Helper()
	cfg := createDefaultConfig().(*Config)
	cfg.ServerConfig.NetAddr.Endpoint = "127.0.0.1:0"
	cfg.Projects = []ProjectConfig{{ClientTokens: []string{testToken}, Upstream: upstream, OuoProjectID: "web-store"}}
	for _, m := range mutate {
		m(cfg)
	}
	if err := cfg.Validate(); err != nil {
		t.Fatal(err)
	}
	h := &harness{t: t, sink: new(consumertest.LogsSink), traces: new(consumertest.TracesSink), reader: sdkmetric.NewManualReader(), client: &http.Client{
		Transport:     &http.Transport{DisableCompression: true},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}
	set := receivertest.NewNopSettings(metadata.Type)
	set.MeterProvider = sdkmetric.NewMeterProvider(sdkmetric.WithReader(h.reader))
	logs, err := NewFactory().CreateLogs(context.Background(), set, cfg, h.sink)
	if err != nil {
		t.Fatal(err)
	}
	traces, err := NewFactory().CreateTraces(context.Background(), set, cfg, h.traces)
	if err != nil {
		t.Fatal(err)
	}
	if h.r = logs.(*datadogReceiver); traces != h.r {
		t.Fatal("two receivers for one configuration")
	}
	for range 2 { // each pipeline starts it
		if err := h.r.Start(context.Background(), componenttest.NewNopHost()); err != nil {
			t.Fatal(err)
		}
	}
	t.Cleanup(h.stop)
	h.base = "http://" + h.r.addr.String()
	return h
}

// stop shuts the receiver down, which drains the queue: whatever was to be
// translated is in the sinks afterwards.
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

func (h *harness) names() string {
	var out []string
	for _, ld := range h.sink.AllLogs() {
		var r records
		r.add([]batch{{logs: ld}})
		for _, lr := range r.logs {
			out = append(out, lr.EventName())
		}
	}
	return strings.Join(out, ",")
}

const (
	rumPath  = "/api/v2/rum?ddsource=browser&dd-api-key=" + testToken
	rumProxy = "/?ddforward=%2Fapi%2Fv2%2Frum%3Fddsource%3Dbrowser%26dd-api-key%3D" + testToken
	sample   = `{"type":"action","date":1798052711000,"service":"store","session":{"id":"69c97c84-03af-4736-9920-d85a31fb8124"},"view":{"id":"9a210b13-ec9a-437b-80f0-27ea4e685fdd","url":"https://shop.example/"},"action":{"id":"a1","type":"custom","target":{"name":"signup"}},"context":{"plan":"pro"}}`
)

func TestForwardingIsExact(t *testing.T) {
	up := newUpstream(t, func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Add("Vary", "Origin")
		w.Header().Add("Vary", "Accept")
		w.Header().Set("Connection", "X-Hop")
		w.Header().Set("X-Hop", "dropped")
		w.Header()["Content-Type"] = nil
		w.Header()["Date"] = nil
		w.WriteHeader(http.StatusAccepted)
		_, _ = io.WriteString(w, `{"request_id":"1"}`)
	})
	h := start(t, up.URL+"/base/")
	body := gz(t, sample)
	resp, got := h.do(http.MethodPost, rumProxy+"%26ddtags%3Denv%253Aa%2Bb%252Cc&x=1", map[string]string{
		"Content-Type": "text/plain", "Origin": "https://shop.example", "X-Forwarded-For": "203.0.113.7, 10.0.0.1",
		"Accept-Encoding": "gzip, br", "User-Agent": "", "X-Custom": "1", "Te": "trailers", "Cookie": "shop_session=secret",
	}, body)

	reqs := up.requests()
	if len(reqs) != 1 {
		t.Fatalf("%d upstream requests", len(reqs))
	}
	r := reqs[0]
	if want := "/base" + rumPath + "&ddtags=env%3Aa+b%2Cc"; r.method != http.MethodPost || r.uri != want {
		t.Errorf("request line:\n got %s %s\nwant %s", r.method, r.uri, want)
	}
	if r.host != strings.TrimPrefix(up.URL, "http://") {
		t.Errorf("Host = %q", r.host)
	}
	if !bytes.Equal(r.body, body) {
		t.Error("body changed")
	}
	equal := func(a, b []string) bool { return strings.Join(a, "|") == strings.Join(b, "|") }
	want := http.Header{
		"Content-Type": {"text/plain"}, "Origin": {"https://shop.example"}, "X-Forwarded-For": {"203.0.113.7, 10.0.0.1, 127.0.0.1"},
		"Accept-Encoding": {"gzip, br"}, "X-Custom": {"1"}, "Content-Length": r.header["Content-Length"],
	}
	if !maps.EqualFunc(r.header, want, equal) {
		t.Errorf("upstream header:\n got %v\nwant %v", r.header, want)
	}
	if resp.StatusCode != http.StatusAccepted || string(got) != `{"request_id":"1"}` {
		t.Errorf("answer: %d %s", resp.StatusCode, got)
	}
	resp.Header.Del("Content-Length")
	if want := (http.Header{"Access-Control-Allow-Origin": {"*"}, "Vary": {"Origin", "Accept"}}); !maps.EqualFunc(resp.Header, want, equal) {
		t.Errorf("answer header:\n got %v\nwant %v", resp.Header, want)
	}
	h.stop()
	if n := h.names(); n != "signup" {
		t.Errorf("records: %v", n)
	}
	if h.metric("ouo_datadog_requests_total", map[string]string{"ouo.project.id": "web-store", "track": "rum", "outcome": "forwarded", "status_code": "202"}) != 1 {
		t.Error("request not counted")
	}
}

func TestRouting(t *testing.T) {
	up, other, pass := newUpstream(t, nil), newUpstream(t, nil), newUpstream(t, nil)
	const otherToken = "pub11111111111111111111111111111111"
	key := func(k string) map[string]string { return map[string]string{"DD-API-KEY": k} }
	for name, tc := range map[string]struct {
		method, target string
		header         map[string]string
		passthrough    bool
		want           *fakeUpstream
		uri            string // "": the target
		status         int
	}{
		"direct path":                      {"POST", rumPath, nil, true, up, "", 202},
		"string proxy":                     {"POST", rumProxy, nil, true, up, rumPath, 202},
		"proxy under a path":               {"POST", "/dd/intake" + rumProxy[1:], nil, true, up, rumPath, 202},
		"token in the header":              {"POST", "/api/v2/rum?ddsource=ios", key(testToken), true, up, "", 202},
		"other project":                    {"POST", "/api/v2/logs", key(otherToken), true, other, "", 202},
		"a track the bridge does not read": {"POST", "/api/v2/profile", key(testToken), true, up, "", 202},
		"older API":                        {"POST", "/api/v0.2/stats", key(testToken), true, up, "", 202},
		"preflight":                        {"OPTIONS", rumPath, nil, true, up, "", 202},
		"unknown token":                    {"POST", "/api/v2/rum", key("pubx"), true, pass, "", 202},
		"no token":                         {"POST", "/api/v2/rum", nil, true, pass, "", 202},
		"unknown token, no passthrough":    {"POST", "/api/v2/rum", key("pubx"), false, nil, "", 403},
		"no target":                        {"POST", "/", key(testToken), true, nil, "", 404},
		"health check":                     {"GET", "/health", nil, true, nil, "", 404},
		"another host":                     {"POST", "/?ddforward=https%3A%2F%2Fevil.example%2Fapi%2Fv2%2Frum", key(testToken), true, nil, "", 404},
		"another host without a scheme":    {"POST", "/?ddforward=%2F%2Fevil.example%2Fapi%2Fv2%2Frum", key(testToken), true, nil, "", 404},
		"user info":                        {"POST", "/?ddforward=%40evil.example%2Fapi%2Fv2%2Frum", key(testToken), true, nil, "", 404},
		"dots":                             {"POST", "/?ddforward=%2Fapi%2Fv2%2F..%2F..%2Fadmin", key(testToken), true, nil, "", 404},
		"escaped dots":                     {"POST", "/?ddforward=%2Fapi%2Fv2%2F%252e%252e%2Fadmin", key(testToken), true, nil, "", 404},
		"backslash":                        {"POST", "/?ddforward=%2Fapi%2Fv2%2F%5Cevil", key(testToken), true, nil, "", 404},
		"line break":                       {"POST", "/?ddforward=%2Fapi%2Fv2%2Frum%3Fa%3D%0D%0AX%3A1", key(testToken), true, nil, "", 404},
		"other API of the host":            {"POST", "/?ddforward=%2Flogin", key(testToken), true, nil, "", 404},
		"other subdomain":                  {"GET", "/?ddforward=%2Fapi%2Fv2%2Fprofiling%2Fquota&ddforwardSubdomain=quota", key(testToken), true, nil, "", 404},
	} {
		t.Run(name, func(t *testing.T) {
			h := start(t, up.URL, func(c *Config) {
				c.Projects = append(c.Projects, ProjectConfig{ClientTokens: []string{otherToken}, Upstream: other.URL, OuoProjectID: "other"})
				if tc.passthrough {
					c.PassthroughUpstream = pass.URL
				}
			})
			all := []*fakeUpstream{up, other, pass}
			before := map[*fakeUpstream]int{}
			for _, u := range all {
				before[u] = len(u.requests())
			}
			resp, _ := h.do(tc.method, tc.target, tc.header, []byte(sample))
			if resp.StatusCode != tc.status {
				t.Errorf("status %d, want %d", resp.StatusCode, tc.status)
			}
			if tc.want == nil && resp.Header.Get("Access-Control-Allow-Origin") != "*" {
				t.Error("a browser cannot read the refusal")
			}
			for _, u := range all {
				reqs := u.requests()[before[u]:]
				if got, want := len(reqs), map[bool]int{true: 1}[u == tc.want]; got != want {
					t.Fatalf("upstream %s got %d requests, want %d", u.URL, got, want)
				}
				if u == tc.want && reqs[0].uri != firstString(tc.uri, tc.target) {
					t.Errorf("forwarded to %s", reqs[0].uri)
				}
			}
			h.stop()
			want := tc.method == "POST" && (tc.want == up || tc.want == other) && !strings.Contains(tc.target, "profile") && !strings.Contains(tc.target, "stats")
			if translated := h.sink.LogRecordCount() > 0; translated != want {
				t.Errorf("translated = %v", translated)
			}
		})
	}
}

// Every SDK sends again what was answered with a 503; browser-rum gives up
// what got no answer at all while the browser is online.
func TestUpstreamDownIsA503(t *testing.T) {
	up := newUpstream(t, nil)
	up.Close()
	h := start(t, up.URL)
	resp, _ := h.do(http.MethodPost, rumPath, nil, []byte(sample))
	if resp.StatusCode != http.StatusServiceUnavailable || resp.Header.Get("Access-Control-Allow-Origin") != "*" {
		t.Errorf("%d %v", resp.StatusCode, resp.Header)
	}
	h.stop()
	if n := h.names(); n != "" {
		t.Errorf("translated %v", n)
	}
	if h.metric("ouo_datadog_requests_total", map[string]string{"outcome": "upstream_error", "status_code": "503"}) != 1 {
		t.Error("not counted")
	}
}

func TestUpstreamTimeout(t *testing.T) {
	release := make(chan struct{})
	up := newUpstream(t, func(http.ResponseWriter, *http.Request) { <-release })
	defer close(release)
	h := start(t, up.URL, func(c *Config) { c.UpstreamTimeout = 50 * time.Millisecond })
	if resp, _ := h.do(http.MethodPost, rumPath, nil, []byte(sample)); resp.StatusCode != http.StatusServiceUnavailable {
		t.Errorf("status %d", resp.StatusCode)
	}
}

// An answer Datadog breaks off must not look complete to the SDK.
func TestCutAnswerStaysCut(t *testing.T) {
	up := newUpstream(t, func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, "half")
		_ = http.NewResponseController(w).Flush()
		panic(http.ErrAbortHandler)
	})
	h := start(t, up.URL)
	resp, err := h.client.Post(h.base+rumPath, "text/plain", strings.NewReader(sample))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if b, err := io.ReadAll(resp.Body); err == nil {
		t.Errorf("complete answer %q", b)
	}
}

// An answer whose body stops coming holds neither the SDK nor the translation.
func TestStalledAnswer(t *testing.T) {
	release := make(chan struct{})
	up := newUpstream(t, func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusAccepted)
		_, _ = io.WriteString(w, "{")
		_ = http.NewResponseController(w).Flush()
		<-release
	})
	defer close(release)
	h := start(t, up.URL, func(c *Config) { c.UpstreamTimeout = 100 * time.Millisecond })
	resp, err := http.Post(h.base+rumPath, "text/plain", strings.NewReader(sample))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if _, err := io.ReadAll(resp.Body); err == nil {
		t.Error("the answer looks complete")
	}
	h.stop()
	if got := h.names(); got != "signup" {
		t.Errorf("records %q", got)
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
			w.WriteHeader(http.StatusAccepted)
			done <- nil
		}
	})
	h := start(t, up.URL)
	ctx, cancel := context.WithCancel(context.Background())
	go func() { <-arrived; cancel() }()
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, h.base+rumPath, strings.NewReader(sample))
	if _, err := h.client.Do(req); err == nil {
		t.Fatal("expected the client to hang up")
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	h.stop()
	if n := h.names(); n != "signup" {
		t.Errorf("records: %v", n)
	}
}

// Only what Datadog took is translated: the SDK sends the rest again.
func TestTranslationFollowsTheAnswer(t *testing.T) {
	for status, want := range map[int]string{200: "signup", 202: "signup", 302: "", 400: "", 403: "", 408: "", 413: "", 429: "", 500: "", 503: ""} {
		up := newUpstream(t, func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Location", "/elsewhere")
			w.Header().Set("Retry-After", "7")
			w.WriteHeader(status)
			_, _ = io.WriteString(w, "x")
		})
		h := start(t, up.URL)
		resp, got := h.do(http.MethodPost, rumPath, nil, []byte(sample))
		if resp.StatusCode != status || string(got) != "x" || resp.Header.Get("Retry-After") != "7" {
			t.Errorf("answer %d %q", resp.StatusCode, got)
		}
		h.stop()
		if n := h.names(); n != want {
			t.Errorf("%d: records %q, want %q", status, n, want)
		}
	}
}

func TestBodyLimits(t *testing.T) {
	up := newUpstream(t, nil)
	h := start(t, up.URL, func(c *Config) { c.ServerConfig.MaxRequestBodySize, c.MaxTranslateBytes = 1000, 100 })
	h.do(http.MethodPost, rumPath, nil, []byte(sample))
	if n := len(up.requests()); n != 1 {
		t.Errorf("forwarded %d", n)
	}
	if resp, _ := h.do(http.MethodPost, rumPath, nil, bytes.Repeat([]byte("x"), 1001)); resp.StatusCode != http.StatusRequestEntityTooLarge {
		t.Errorf("status %d", resp.StatusCode)
	}
	if n := len(up.requests()); n != 1 {
		t.Errorf("forwarded %d", n)
	}
	h.stop()
	if h.names() != "" || h.metric("ouo_datadog_translate_dropped_total", map[string]string{"reason": "too_large"}) != 1 {
		t.Error("expected one too_large drop")
	}
}

func TestAnswerLocally(t *testing.T) {
	h := start(t, upstreamNone)
	resp, body := h.do(http.MethodPost, rumProxy, nil, []byte(sample))
	if resp.StatusCode != 202 || string(body) != "{}" || resp.Header.Get("Access-Control-Allow-Origin") != "*" {
		t.Errorf("%d %s %v", resp.StatusCode, body, resp.Header)
	}
	resp, _ = h.do(http.MethodOptions, "/api/v2/profile?dd-api-key="+testToken, map[string]string{"Access-Control-Request-Headers": "content-type"}, nil)
	if resp.StatusCode != 204 || resp.Header.Get("Access-Control-Allow-Headers") != "content-type" || resp.Header.Get("Access-Control-Allow-Methods") != "GET, POST, OPTIONS" {
		t.Errorf("preflight: %d %v", resp.StatusCode, resp.Header)
	}
	h.stop()
	if n := h.names(); n != "signup" {
		t.Errorf("records %q", n)
	}
}

type consumerFunc func(context.Context)

func (f consumerFunc) ConsumeLogs(ctx context.Context, _ plog.Logs) error { f(ctx); return nil }
func (consumerFunc) Capabilities() consumer.Capabilities                  { return consumer.Capabilities{} }

func TestClientInfo(t *testing.T) {
	h := start(t, upstreamNone)
	got := make(chan client.Info, 1)
	h.r.logs = consumerFunc(func(ctx context.Context) { got <- client.FromContext(ctx) })
	h.do(http.MethodPost, rumPath, map[string]string{"X-Forwarded-For": "203.0.113.7"}, []byte(sample))
	info := <-got
	if info.Auth.GetAttribute("username") != "web-store" || info.Addr.String() != "127.0.0.1" || info.Metadata.Get("x-forwarded-for")[0] != "203.0.113.7" {
		t.Errorf("%+v", info)
	}
}

func TestQueueBounds(t *testing.T) {
	block := make(chan struct{})
	h := start(t, upstreamNone, func(c *Config) { c.TranslateQueueSize, c.TranslateQueueBytes = 1, 2000 })
	h.r.logs = consumerFunc(func(context.Context) { <-block })
	// One in the worker, one in the queue, the third does not fit.
	for range 3 {
		h.do(http.MethodPost, rumPath, nil, []byte(sample))
		time.Sleep(50 * time.Millisecond)
	}
	if h.metric("ouo_datadog_translate_dropped_total", map[string]string{"reason": "queue_full"}) != 1 {
		t.Error("queue_full not counted")
	}
	h.do(http.MethodPost, rumPath, nil, []byte(strings.Replace(sample, "pro", strings.Repeat("x", 2500), 1)))
	if h.metric("ouo_datadog_translate_dropped_total", map[string]string{"reason": "queue_bytes"}) != 1 {
		t.Error("queue_bytes not counted")
	}
	close(block)
}

func TestPanicDropsTheRequestOnly(t *testing.T) {
	h := start(t, upstreamNone)
	calls := 0
	h.r.logs = consumerFunc(func(context.Context) {
		if calls++; calls == 1 {
			panic("translator bug")
		}
	})
	h.do(http.MethodPost, rumPath, nil, []byte(sample))
	h.do(http.MethodPost, rumPath, nil, []byte(strings.Replace(sample, "a1", "a2", 1)))
	h.stop()
	if calls != 2 || h.metric("ouo_datadog_translate_dropped_total", map[string]string{"reason": "panic"}) != 1 {
		t.Errorf("calls %d", calls)
	}
}

// slowReader hands out a body in two halves, with a pause before each.
type slowReader struct {
	parts []string
	pause time.Duration
}

func (s *slowReader) Read(p []byte) (int, error) {
	if len(s.parts) == 0 {
		return 0, io.EOF
	}
	time.Sleep(s.pause)
	n := copy(p, s.parts[0])
	if s.parts[0] = s.parts[0][n:]; s.parts[0] == "" {
		s.parts = s.parts[1:]
	}
	return n, nil
}

// confighttp's default write timeout of 30 s would cut the answer to an upload
// that Datadog had taken (found in the review of PR 252).
func TestSlowUploadGetsItsAnswer(t *testing.T) {
	if testing.Short() {
		t.Skip("takes 33 s")
	}
	t.Parallel()
	up := newUpstream(t, nil)
	h := start(t, up.URL)
	half := len(sample) / 2
	resp, err := h.client.Post(h.base+rumPath, "text/plain", &slowReader{parts: []string{sample[:half], sample[half:]}, pause: 16500 * time.Millisecond})
	if err != nil {
		t.Fatalf("Datadog got %d requests, the SDK no answer: %v", len(up.requests()), err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusAccepted {
		t.Errorf("status %d", resp.StatusCode)
	}
}

func TestConfigValidate(t *testing.T) {
	ok := func() *Config {
		c := createDefaultConfig().(*Config)
		c.Projects = []ProjectConfig{{ClientTokens: []string{testToken}, Upstream: "https://browser-intake-datadoghq.com", OuoProjectID: "a"}}
		return c
	}
	if err := ok().Validate(); err != nil {
		t.Fatal(err)
	}
	for want, m := range map[string]func(*Config){
		"projects must not be empty":      func(c *Config) { c.Projects = nil },
		"client_tokens must not be empty": func(c *Config) { c.Projects[0].ClientTokens = nil },
		"bare Datadog client token":       func(c *Config) { c.Projects[0].ClientTokens = []string{"a b"} },
		"already used":                    func(c *Config) { c.Projects = append(c.Projects, c.Projects[0]) },
		"upstream must be":                func(c *Config) { c.Projects[0].Upstream = "browser-intake-datadoghq.com" },
		"ouo_project_id must match":       func(c *Config) { c.Projects[0].OuoProjectID = "A" },
		"passthrough_upstream must":       func(c *Config) { c.PassthroughUpstream = "x" },
		"must be positive":                func(c *Config) { c.State.ViewIdle = 0 },
	} {
		c := ok()
		m(c)
		if err := c.Validate(); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("want %q, got %v", want, err)
		}
	}
}
