package main

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const token = "phc_goldenfixturetoken000000000000000000000000000"

func sinkServer(t *testing.T, dir string, f fault) *httptest.Server {
	t.Helper()
	assets := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/static/1.0.0/recorder.js" {
			http.NotFound(w, r)
			return
		}
		_, _ = io.WriteString(w, "/* script */")
	}))
	t.Cleanup(assets.Close)
	srv := httptest.NewServer(newTap(dir, nil, newSink(assets.URL, t.TempDir(), f)))
	t.Cleanup(srv.Close)
	return srv
}

func do(t *testing.T, method, url string, body []byte, hdr map[string]string) (*http.Response, string) {
	t.Helper()
	req, err := http.NewRequest(method, url, bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp, string(b)
}

func gz(s string) []byte {
	var b bytes.Buffer
	zw := gzip.NewWriter(&b)
	_, _ = zw.Write([]byte(s))
	_ = zw.Close()
	return b.Bytes()
}

func TestSinkAnswers(t *testing.T) {
	srv := sinkServer(t, t.TempDir(), fault{})
	for _, c := range []struct {
		method, path string
		body         []byte
		status       int
		want         string
	}{
		{"POST", "/e/", []byte(`{}`), 200, `{"status":"Ok"}`},
		{"POST", "/i/v0/e/", []byte(`{}`), 200, `{"status":"Ok"}`},
		{"POST", "/batch", []byte(`{}`), 200, `{"status":"Ok"}`},
		{"POST", "/s/?beacon=1", []byte(`[]`), 204, ``},
		{"POST", "/i/v1/analytics/events", gz(`{"batch":[{"uuid":"u1"},{"uuid":"u2"}]}`), 200, `{"results":{"u1":{"result":"ok"},"u2":{"result":"ok"}}}`},
		{"POST", "/flags/?v=2", []byte(`{}`), 200, `{"errorsWhileComputingFlags":false,"flags":{}}`},
		{"POST", "/flags/?v=4", []byte(`{}`), 200, `{"errorsWhileComputingFlags":false,"flags":{}}`},
		{"POST", "/decide/?v=3", []byte(`{}`), 200, `{"errorsWhileComputingFlags":false,"featureFlags":{},"featureFlagPayloads":{}}`},
		{"GET", "/static/1.0.0/recorder.js", nil, 200, `/* script */`},
		{"GET", "/static/1.0.0/none.js", nil, 404, "404 page not found\n"},
		{"GET", "/nothing", nil, 404, "not found"},
	} {
		resp, body := do(t, c.method, srv.URL+c.path, c.body, nil)
		if resp.StatusCode != c.status || body != c.want {
			t.Errorf("%s %s: got %d %q, want %d %q", c.method, c.path, resp.StatusCode, body, c.status, c.want)
		}
	}
}

func TestSinkRemoteConfig(t *testing.T) {
	srv := sinkServer(t, t.TempDir(), fault{})
	_, body := do(t, "GET", srv.URL+"/array/"+token+"/config", nil, nil)
	var cfg struct {
		Token            string `json:"token"`
		SessionRecording struct {
			Endpoint                   string `json:"endpoint"`
			ConsoleLogRecordingEnabled bool   `json:"consoleLogRecordingEnabled"`
		} `json:"sessionRecording"`
	}
	if err := json.Unmarshal([]byte(body), &cfg); err != nil {
		t.Fatal(err)
	}
	if cfg.Token != token || cfg.SessionRecording.Endpoint != "/s/" || !cfg.SessionRecording.ConsoleLogRecordingEnabled {
		t.Errorf("config %+v", cfg)
	}
	_, js := do(t, "GET", srv.URL+"/array/"+token+"/config.js", nil, nil)
	if !strings.Contains(js, "window._POSTHOG_REMOTE_CONFIG['"+token+"']") || !strings.Contains(js, body) {
		t.Errorf("config.js does not carry the config: %s", js)
	}
}

func TestSinkCORS(t *testing.T) {
	srv := sinkServer(t, t.TempDir(), fault{})
	resp, _ := do(t, "OPTIONS", srv.URL+"/i/v0/e/", nil, map[string]string{"Origin": "http://shop.test",
		"Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type"})
	for k, want := range map[string]string{"Access-Control-Allow-Origin": "http://shop.test", "Access-Control-Allow-Credentials": "true",
		"Access-Control-Allow-Headers": "content-type", "Access-Control-Allow-Methods": "GET,POST,OPTIONS"} {
		if got := resp.Header.Get(k); got != want {
			t.Errorf("%s: %q, want %q", k, got, want)
		}
	}
	if resp, _ := do(t, "POST", srv.URL+"/e/", nil, map[string]string{"Origin": "http://shop.test"}); resp.Header.Get("Access-Control-Allow-Origin") != "http://shop.test" {
		t.Error("origin not echoed on POST")
	}
}

func TestFaults(t *testing.T) {
	srv := sinkServer(t, t.TempDir(), fault{Status: 500, Count: 1, Paths: []string{"/s"}})
	status := func(path string) int {
		resp, _ := do(t, "POST", srv.URL+path, nil, nil)
		return resp.StatusCode
	}
	if a, b, c := status("/e/"), status("/s/"), status("/s/"); a != 200 || b != 500 || c != 200 {
		t.Errorf("got %d %d %d, want 200 500 200", a, b, c)
	}
	if resp, _ := do(t, "POST", srv.URL+"/__tap/fault", []byte(`{"hang":true}`), nil); resp.StatusCode != 204 {
		t.Fatalf("fault control answered %d", resp.StatusCode)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 200*time.Millisecond)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, "POST", srv.URL+"/e/", nil)
	if resp, err := http.DefaultClient.Do(req); err == nil {
		resp.Body.Close()
		t.Error("a hanging sink answered")
	}
	do(t, "POST", srv.URL+"/__tap/fault", []byte(`{}`), nil)
	if got := status("/e/"); got != 200 {
		t.Errorf("after clearing: %d", got)
	}
}

// The capture holds the bytes as sent, and a forwarding tap passes them on unchanged.
func TestForwardRecordsAndCompares(t *testing.T) {
	dirA, dirB := t.TempDir(), t.TempDir()
	b := sinkServer(t, dirB, fault{})
	up, _ := url.Parse(b.URL)
	a := httptest.NewServer(newTap(dirA, up, newSink("", "", fault{})))
	defer a.Close()

	body := gz(`{"api_key":"` + token + `","batch":[]}`)
	resp, got := do(t, "POST", a.URL+"/i/v0/e/?ip=0&_=1&ver=1.0", body, map[string]string{"Content-Type": "text/plain", "Origin": "http://shop.test"})
	if resp.StatusCode != 200 || got != `{"status":"Ok"}` || resp.Header.Get("Access-Control-Allow-Origin") != "http://shop.test" {
		t.Fatalf("through the tap: %d %q %v", resp.StatusCode, got, resp.Header)
	}
	do(t, "GET", a.URL+"/static/1.0.0/recorder.js", nil, nil)

	raw, err := os.ReadFile(filepath.Join(dirA, "000001", "body.bin"))
	if err != nil || !bytes.Equal(raw, body) {
		t.Fatalf("body.bin is not the sent body (%v)", err)
	}
	caps, err := load(dirA)
	if err != nil || len(caps) != 2 {
		t.Fatalf("load: %d %v", len(caps), err)
	}
	if r := caps[0].req; r.Path != "/i/v0/e/" || r.RawQuery != "ip=0&_=1&ver=1.0" || r.BodyLen != len(body) || r.BodySHA256 != sum(body) {
		t.Errorf("request.json: %+v", r)
	}
	if r := caps[1].resp; !r.BodyOmitted || r.Body != "" || r.BodyLen != len("/* script */") {
		t.Errorf("static response: %+v", r)
	}
	var out bytes.Buffer
	if code := compare([]string{dirA, dirB}, &out); code != 0 {
		t.Errorf("compare of a faithful proxy: %d\n%s", code, out.String())
	}
}

func TestCompareFindsDifferences(t *testing.T) {
	write := func(dir string, req recordedRequest, resp recordedResponse) {
		tp := newTap(dir, nil, nil)
		d := filepath.Join(dir, "000001")
		tp.write(d, "request.json", mustJSON(req))
		tp.write(d, "response.json", mustJSON(resp))
	}
	req := recordedRequest{Seq: 1, Method: "POST", Path: "/e/", BodySHA256: sum(nil), Header: map[string][]string{"Authorization": {"Bearer x"}}}
	ok := recordedResponse{Status: 200, BodySHA256: sum(nil)}
	for name, c := range map[string]struct {
		mutate func(*recordedRequest, *recordedResponse)
		want   string
	}{
		"body":     {func(r *recordedRequest, _ *recordedResponse) { r.BodySHA256 = sum([]byte("x")) }, "MISSING"},
		"header":   {func(r *recordedRequest, _ *recordedResponse) { r.Header = nil }, "HEADER"},
		"response": {func(_ *recordedRequest, r *recordedResponse) { r.Status = 500 }, "RESPONSE"},
		"resp hdr": {func(_ *recordedRequest, r *recordedResponse) { r.Header = map[string][]string{"Retry-After": {"1"}} }, "RESPHDR"},
	} {
		a, b := t.TempDir(), t.TempDir()
		write(a, req, ok)
		r2, p2 := req, ok
		c.mutate(&r2, &p2)
		write(b, r2, p2)
		var out bytes.Buffer
		if code := compare([]string{a, b}, &out); code != 1 || !strings.Contains(out.String(), c.want) {
			t.Errorf("%s: exit %d, output %q", name, code, out.String())
		}
	}
}

// An unreachable upstream must look like a dropped connection, not like a 502.
func TestForwardUpstreamDown(t *testing.T) {
	up, _ := url.Parse("http://127.0.0.1:1")
	dir := t.TempDir()
	srv := httptest.NewServer(newTap(dir, up, newSink("", "", fault{})))
	defer srv.Close()
	if resp, err := http.Post(srv.URL+"/e/", "text/plain", nil); err == nil {
		resp.Body.Close()
		t.Errorf("got %d, want a dropped connection", resp.StatusCode)
	}
	caps, _ := load(dir)
	if len(caps) != 1 || caps[0].resp.Status != 0 || caps[0].resp.Error == "" {
		t.Errorf("capture: %+v", caps)
	}
}
