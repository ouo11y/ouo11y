package main

import (
	"bytes"
	"context"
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

func sinkServer(t *testing.T, dir string, f fault) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(newTap(dir, nil, &sink{fault: f}))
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

func TestSinkAnswers(t *testing.T) {
	srv := sinkServer(t, t.TempDir(), fault{})
	for path, want := range map[string]int{
		"/api/v2/rum?ddsource=browser":                        202,
		"/api/v2/replay":                                      202,
		"/?ddforward=%2Fapi%2Fv2%2Flogs%3Fddsource%3Dbrowser": 202,
		"/intake?ddforward=%2Fother%3Fa%3Db":                  404,
		"/api/v0.2/stats":                                     202,
		"/nothing":                                            404,
	} {
		resp, body := do(t, "POST", srv.URL+path, []byte(`{}`), nil)
		if resp.StatusCode != want || resp.Header.Get("Access-Control-Allow-Origin") != "*" {
			t.Errorf("%s: got %d %q %v, want %d", path, resp.StatusCode, body, resp.Header, want)
		}
	}
}

func TestFaults(t *testing.T) {
	srv := sinkServer(t, t.TempDir(), fault{Status: 500, Count: 1, Paths: []string{"/api/v2/replay"}})
	status := func(path string) int {
		resp, _ := do(t, "POST", srv.URL+path, nil, nil)
		return resp.StatusCode
	}
	if a, b, c := status("/api/v2/rum"), status("/api/v2/replay"), status("/api/v2/replay"); a != 202 || b != 500 || c != 202 {
		t.Errorf("got %d %d %d, want 202 500 202", a, b, c)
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
	if got := status("/api/v2/rum"); got != 202 {
		t.Errorf("after clearing: %d", got)
	}
}

// The capture holds the bytes as sent, and a forwarding tap passes them on unchanged.
func TestForwardRecordsAndCompares(t *testing.T) {
	dirA, dirB := t.TempDir(), t.TempDir()
	b := sinkServer(t, dirB, fault{})
	up, _ := url.Parse(b.URL)
	a := httptest.NewServer(newTap(dirA, up, &sink{}))
	defer a.Close()

	// The SDK side asks its proxy; the bridge would ask the intake for the ddforward target.
	body := []byte("deflated bytes")
	resp, _ := do(t, "POST", a.URL+"/?ddforward=%2Fapi%2Fv2%2Frum%3Fddsource%3Dbrowser", body, map[string]string{"Content-Type": "text/plain"})
	if resp.StatusCode != 202 {
		t.Fatalf("through the tap: %d", resp.StatusCode)
	}
	do(t, "POST", b.URL+"/api/v2/rum?ddsource=browser", body, map[string]string{"Content-Type": "text/plain"})
	_ = os.RemoveAll(filepath.Join(dirB, "000001"))

	raw, err := os.ReadFile(filepath.Join(dirA, "000001", "body.bin"))
	if err != nil || !bytes.Equal(raw, body) {
		t.Fatalf("body.bin is not the sent body (%v)", err)
	}
	caps, err := load(dirA)
	if err != nil || len(caps) != 1 {
		t.Fatalf("load: %d %v", len(caps), err)
	}
	if r := caps[0].req; r.BodyLen != len(body) || r.BodySHA256 != sum(body) {
		t.Errorf("request.json: %+v", r)
	}
	var out bytes.Buffer
	if code := compare([]string{dirA, dirB}, &out); code != 1 || !strings.Contains(out.String(), "matched byte-identical: 1") {
		t.Errorf("compare: %d\n%s", code, out.String())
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

// A chunked body may go on with its length, but only with the right one.
func TestCompareChunked(t *testing.T) {
	for length, want := range map[string]int{"5": 0, "6": 1} {
		a, b := t.TempDir(), t.TempDir()
		for dir, h := range map[string]map[string][]string{a: {"X": {"1"}}, b: {"X": {"1"}, "Content-Length": {length}}} {
			tp := newTap(dir, nil, nil)
			tp.write(filepath.Join(dir, "000001"), "request.json", mustJSON(recordedRequest{Seq: 1, Method: "POST", Path: "/", BodyLen: 5, Header: h}))
			tp.write(filepath.Join(dir, "000001"), "response.json", mustJSON(recordedResponse{Status: 202}))
		}
		var out bytes.Buffer
		if code := compare([]string{a, b}, &out); code != want {
			t.Errorf("length %s: exit %d\n%s", length, code, out.String())
		}
	}
}

// Only the bridge's own 503 explains a request that Datadog never got.
func TestCompareWhileUpstreamDown(t *testing.T) {
	for body, want := range map[string]int{unreachable: 0, `{"errors":["other"]}`: 1} {
		a, b := t.TempDir(), t.TempDir()
		tp := newTap(a, nil, nil)
		tp.write(filepath.Join(a, "000001"), "request.json", mustJSON(recordedRequest{Seq: 1, Method: "POST", Path: "/"}))
		tp.write(filepath.Join(a, "000001"), "response.json", mustJSON(recordedResponse{Status: 503, Body: body}))
		var out bytes.Buffer
		if code := compare([]string{a, b}, &out); code != want {
			t.Errorf("%s: exit %d\n%s", body, code, out.String())
		}
	}
}

// An unreachable upstream must look like a dropped connection, not like a 502.
func TestForwardUpstreamDown(t *testing.T) {
	up, _ := url.Parse("http://127.0.0.1:1")
	dir := t.TempDir()
	srv := httptest.NewServer(newTap(dir, up, &sink{}))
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
