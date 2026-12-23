// Command datadogtap records Datadog SDK traffic for the Datadog bridge
// (ADR-0031, docs/specs/datadog-bridge.md). It is the sibling of sentrytap and
// posthogtap and stores captures in the same layout.
//
// Three modes:
//
//	datadogtap -listen :4600 -dir caps/A -forward http://localhost:4322   record, then forward raw bytes and record the response
//	datadogtap -listen :4601 -dir caps/B -sink                            record and answer like Datadog's intake
//	datadogtap compare caps/A caps/B                                      prove B received exactly what A saw
//
// Each request is stored as <dir>/<NNNNNN>/request.json (method, path, raw
// query, headers, body length and sha256), body.bin (raw bytes as received,
// still compressed when the client compressed them) and response.json.
//
// A browser SDK with a "proxy" sends every request to the proxy's own URL with
// the intake path and query in ?ddforward=. compare reads A's target from there,
// because a proxy asks the intake for that target and not for its own URL.
//
// The sink can fail: -status 500 or -hang, on -fail-paths (prefixes of the
// intake path, default all) and for the first -fail-count requests (default
// all). The same fault can be set and cleared while it runs: POST /__tap/fault
// {"status":500,"hang":false,"count":2,"paths":["/api/v2/rum"]}, and {} to
// clear. Control requests are not recorded. Standard library only.
package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

type recordedRequest struct {
	Seq        int64               `json:"seq"`
	Time       time.Time           `json:"time"`
	Method     string              `json:"method"`
	Path       string              `json:"path"`
	RawQuery   string              `json:"raw_query"`
	Header     map[string][]string `json:"header"`
	BodyLen    int                 `json:"body_len"`
	BodySHA256 string              `json:"body_sha256"`
}

type recordedResponse struct {
	Status     int                 `json:"status"`
	Header     map[string][]string `json:"header"`
	Body       string              `json:"body"`
	BodyLen    int                 `json:"body_len"`
	BodySHA256 string              `json:"body_sha256"`
	DurationMS float64             `json:"duration_ms"`
	Error      string              `json:"error,omitempty"`
}

type tap struct {
	dir     string
	forward *url.URL // nil: sink
	sink    *sink
	client  *http.Client
	seq     atomic.Int64
	mu      sync.Mutex
}

// hopHeaders are not forwarded (RFC 9110 section 7.6.1) and not compared.
var hopHeaders = map[string]bool{
	"Connection": true, "Keep-Alive": true, "Proxy-Connection": true, "Te": true,
	"Trailer": true, "Transfer-Encoding": true, "Upgrade": true,
	"Proxy-Authenticate": true, "Proxy-Authorization": true,
}

func main() {
	if len(os.Args) > 1 && os.Args[1] == "compare" {
		os.Exit(compare(os.Args[2:], os.Stdout))
	}
	listen := flag.String("listen", ":4600", "listen address")
	dir := flag.String("dir", "captures", "capture directory")
	forward := flag.String("forward", "", "forward to this base URL (scheme://host:port), keeping path and query")
	sinkMode := flag.Bool("sink", false, "answer requests like Datadog's intake instead of forwarding")
	status := flag.Int("status", 0, "sink: answer this status instead of the normal answer")
	hang := flag.Bool("hang", false, "sink: never answer; the connection stays open until the client gives up")
	count := flag.Int("fail-count", 0, "sink: apply -status / -hang to this many requests only (0: all)")
	paths := flag.String("fail-paths", "", "sink: apply -status / -hang only to these path prefixes (comma separated)")
	flag.Parse()
	if (*forward == "") == !*sinkMode {
		log.Fatal("exactly one of -forward or -sink is required")
	}
	if err := os.MkdirAll(*dir, 0o755); err != nil {
		log.Fatal(err)
	}
	f := fault{Status: *status, Hang: *hang, Count: *count}
	if *paths != "" {
		f.Paths = strings.Split(*paths, ",")
	}
	var up *url.URL
	if *forward != "" {
		var err error
		if up, err = url.Parse(strings.TrimRight(*forward, "/")); err != nil || up.Host == "" {
			log.Fatalf("-forward %q is not a base URL", *forward)
		}
	}
	t := newTap(*dir, up, &sink{fault: f})
	log.Printf("datadogtap listening on %s, dir %s, forward %q", *listen, *dir, *forward)
	log.Fatal(http.ListenAndServe(*listen, t))
}

func newTap(dir string, forward *url.URL, s *sink) *tap {
	t := &tap{dir: dir, forward: forward, sink: s, client: &http.Client{
		Timeout: 60 * time.Second,
		// Show the upstream's answer as it is: no redirect followed, no gunzip.
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		Transport:     &http.Transport{DisableCompression: true, Proxy: http.ProxyFromEnvironment},
	}}
	// Continue numbering after an existing capture so restarts do not overwrite.
	if entries, err := os.ReadDir(dir); err == nil {
		t.seq.Store(int64(len(entries)))
	}
	return t
}

func (t *tap) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path == "/__tap/fault" {
		t.sink.setFault(w, r)
		return
	}
	start := time.Now()
	body, err := io.ReadAll(r.Body)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	seq := t.seq.Add(1)
	reqDir := filepath.Join(t.dir, fmt.Sprintf("%06d", seq))
	t.write(reqDir, "request.json", mustJSON(recordedRequest{Seq: seq, Time: start.UTC(), Method: r.Method,
		Path: r.URL.Path, RawQuery: r.URL.RawQuery, Header: cleanHeader(r.Header), BodyLen: len(body), BodySHA256: sum(body)}))
	t.write(reqDir, "body.bin", body)

	var a answer
	if t.forward == nil {
		a = t.sink.answer(r)
	} else {
		a = t.proxy(r, body)
	}
	resp := recordedResponse{Status: a.status, Header: cleanHeader(a.header), Body: string(a.body), BodyLen: len(a.body),
		BodySHA256: sum(a.body), DurationMS: float64(time.Since(start).Microseconds()) / 1000, Error: a.err}
	t.write(reqDir, "response.json", mustJSON(resp))
	path, _ := target(r.URL.Path, r.URL.RawQuery)
	log.Printf("#%d %s %s %dB -> %d %s(%.1f ms)", seq, r.Method, path, len(body), a.status, a.err, resp.DurationMS)
	if a.status == 0 {
		panic(http.ErrAbortHandler) // connection dropped, like the upstream did
	}
	for k, vs := range a.header {
		if !hopHeaders[k] {
			w.Header()[k] = vs
		}
	}
	w.WriteHeader(a.status)
	_, _ = w.Write(a.body)
}

// answer is what the SDK gets back. Status 0 means the connection is dropped.
type answer struct {
	status int
	header http.Header
	body   []byte
	err    string
}

// target is what the request asks the intake for: the path and query in
// ddforward when there is one, else the request's own.
func target(path, rawQuery string) (string, string) {
	for _, p := range strings.Split(rawQuery, "&") {
		if v, ok := strings.CutPrefix(p, "ddforward="); ok {
			if t, err := url.PathUnescape(v); err == nil {
				path, rawQuery, _ = strings.Cut(t, "?")
				return path, rawQuery
			}
		}
	}
	return path, rawQuery
}

func (t *tap) proxy(r *http.Request, body []byte) answer {
	target := t.forward.String() + r.URL.EscapedPath()
	if r.URL.RawQuery != "" {
		target += "?" + r.URL.RawQuery
	}
	out, err := http.NewRequestWithContext(r.Context(), r.Method, target, bytes.NewReader(body))
	if err != nil {
		return answer{err: err.Error()}
	}
	for k, vs := range r.Header {
		if !hopHeaders[k] {
			out.Header[k] = vs
		}
	}
	if r.Header.Get("User-Agent") == "" {
		out.Header["User-Agent"] = nil // keep Go from adding its own
	}
	resp, err := t.client.Do(out)
	if err != nil {
		// Mirror the failure instead of inventing a 502: the client must see
		// the same dropped connection it would see without the tap.
		return answer{err: err.Error()}
	}
	defer resp.Body.Close()
	rb, err := io.ReadAll(resp.Body)
	if err != nil {
		return answer{err: err.Error()}
	}
	return answer{status: resp.StatusCode, header: resp.Header, body: rb}
}

func (t *tap) write(dir, name string, b []byte) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		log.Print(err)
		return
	}
	if err := os.WriteFile(filepath.Join(dir, name), b, 0o644); err != nil {
		log.Print(err)
	}
}

func cleanHeader(h http.Header) map[string][]string {
	out := map[string][]string{}
	for k, vs := range h {
		if !hopHeaders[k] {
			out[k] = append([]string(nil), vs...)
		}
	}
	return out
}

func sum(b []byte) string {
	s := sha256.Sum256(b)
	return hex.EncodeToString(s[:])
}

func mustJSON(v any) []byte {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	_ = enc.Encode(v)
	return buf.Bytes()
}
