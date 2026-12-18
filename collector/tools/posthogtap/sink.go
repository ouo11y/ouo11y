package main

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

// fault makes the sink fail: Status instead of the normal answer (with Body,
// when set, as its JSON body), or no answer at all (Hang), on the path prefixes in Paths (empty: every path) and for the
// next Count requests (0: until cleared).
type fault struct {
	Status int      `json:"status"`
	Body   string   `json:"body"`
	Hang   bool     `json:"hang"`
	Count  int      `json:"count"`
	Paths  []string `json:"paths"`
}

type sink struct {
	assets string
	cache  string
	client *http.Client
	mu     sync.Mutex
	fault  fault
}

func newSink(assets, cache string, f fault) *sink {
	return &sink{assets: strings.TrimRight(assets, "/"), cache: cache, fault: f, client: &http.Client{Timeout: 30 * time.Second}}
}

func (s *sink) setFault(w http.ResponseWriter, r *http.Request) {
	var f fault
	if err := json.NewDecoder(r.Body).Decode(&f); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	s.mu.Lock()
	s.fault = f
	s.mu.Unlock()
	w.WriteHeader(http.StatusNoContent)
}

// takeFault returns the fault that applies to this path and uses up one count.
func (s *sink) takeFault(path string) (fault, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	f := s.fault
	if f.Status == 0 && !f.Hang {
		return f, false
	}
	hit := len(f.Paths) == 0
	for _, p := range f.Paths {
		hit = hit || strings.HasPrefix(path, p)
	}
	if hit && f.Count > 0 {
		if s.fault.Count--; s.fault.Count == 0 {
			s.fault = fault{}
		}
	}
	return f, hit
}

var configPath = regexp.MustCompile(`^/array/([^/]+)/config(\.js)?$`)

func (s *sink) answer(r *http.Request, body []byte) answer {
	h := cors(r)
	if r.Method == http.MethodOptions {
		return answer{status: http.StatusOK, header: h}
	}
	if f, ok := s.takeFault(r.URL.Path); ok {
		if f.Hang {
			<-r.Context().Done()
			return answer{err: "hang"}
		}
		if f.Body != "" {
			h.Set("Content-Type", "application/json")
			return answer{status: f.Status, header: h, body: []byte(f.Body)}
		}
		h.Set("Content-Type", "text/plain; charset=utf-8")
		return answer{status: f.Status, header: h, body: []byte("posthogtap sink configured to fail")}
	}
	js := func(v string) answer {
		h.Set("Content-Type", "application/json")
		return answer{status: http.StatusOK, header: h, body: []byte(v)}
	}
	path := strings.TrimRight(r.URL.Path, "/")
	switch {
	case path == "/i/v1/analytics/events" || path == "/i/v1/ai/events":
		return js(captureV1Results(body))
	case path == "/i/v1/logs":
		return js(`{}`)
	case capturePaths[path]:
		if r.URL.Query().Get("beacon") == "1" {
			return answer{status: http.StatusNoContent, header: h}
		}
		return js(`{"status":"Ok"}`)
	case path == "/flags" || path == "/decide":
		// v=2 and later (posthog-js 1.467 asks for v=4) answer "flags"; older ones the two maps.
		if v, _ := strconv.Atoi(r.URL.Query().Get("v")); path == "/flags" && v >= 2 {
			return js(`{"errorsWhileComputingFlags":false,"flags":{}}`)
		}
		return js(`{"errorsWhileComputingFlags":false,"featureFlags":{},"featureFlagPayloads":{}}`)
	case path == "/api/surveys":
		return js(`{"surveys":[]}`)
	case strings.HasPrefix(path, "/static/"):
		return s.static(r, h)
	}
	if m := configPath.FindStringSubmatch(path); m != nil {
		cfg := remoteConfig(m[1])
		if m[2] == "" {
			return js(cfg)
		}
		h.Set("Content-Type", "application/javascript")
		return answer{status: http.StatusOK, header: h, body: fmt.Appendf(nil,
			"(function() {\n  window._POSTHOG_REMOTE_CONFIG = window._POSTHOG_REMOTE_CONFIG || {};\n  window._POSTHOG_REMOTE_CONFIG['%s'] = {\n    config: %s,\n    siteApps: []\n  }\n})();", m[1], cfg)}
	}
	h.Set("Content-Type", "text/plain; charset=utf-8")
	return answer{status: http.StatusNotFound, header: h, body: []byte("not found")}
}

// capturePaths answer {"status":"Ok"} (docs/specs/posthog-bridge.md section 2).
var capturePaths = map[string]bool{
	"/e": true, "/i/v0/e": true, "/batch": true, "/capture": true, "/track": true, "/engage": true,
	"/s": true, "/i/v0/s": true,
}

// captureV1Results answers capture V1 with one "ok" per event. A 2xx without
// "results" makes posthog-ios and posthog-android 4.x throw the batch away.
func captureV1Results(body []byte) string {
	var req struct {
		Batch []struct {
			UUID string `json:"uuid"`
		} `json:"batch"`
	}
	_ = json.Unmarshal(gunzip(body), &req)
	results := map[string]map[string]string{}
	for _, e := range req.Batch {
		results[e.UUID] = map[string]string{"result": "ok"}
	}
	b, _ := json.Marshal(map[string]any{"results": results})
	return string(b)
}

// gunzip returns the body inflated when it is gzip, else as it is.
func gunzip(b []byte) []byte {
	zr, err := gzip.NewReader(bytes.NewReader(b))
	if err != nil {
		return b
	}
	out, err := io.ReadAll(zr)
	if err != nil {
		return b
	}
	return out
}

// cors answers like PostHog's capture service: origin and requested headers
// echoed, credentials allowed. Observed on us.i.posthog.com on 2026-12-18.
func cors(r *http.Request) http.Header {
	h := http.Header{}
	origin := r.Header.Get("Origin")
	if origin == "" {
		return h
	}
	h.Set("Access-Control-Allow-Origin", origin)
	h.Set("Access-Control-Allow-Credentials", "true")
	h.Set("Vary", "origin, access-control-request-method, access-control-request-headers")
	if r.Method == http.MethodOptions {
		h.Set("Access-Control-Allow-Methods", "GET,POST,OPTIONS")
		if rh := r.Header.Get("Access-Control-Request-Headers"); rh != "" {
			h.Set("Access-Control-Allow-Headers", rh)
		}
	}
	return h
}

// remoteConfig is a project with replay, console recording, exception
// autocapture, web vitals, dead clicks and console logs on. The keys are those
// of posthog/models/remote_config.py (kb: web-sdk/observed-capture.md).
func remoteConfig(token string) string {
	return fmt.Sprintf(`{"token":%q,"supportedCompression":["gzip","gzip-js"],"hasFeatureFlags":true,"captureDeadClicks":true,`+
		`"capturePerformance":{"network_timing":true,"web_vitals":true,"web_vitals_allowed_metrics":null},"autocapture_opt_out":false,`+
		`"autocaptureExceptions":true,"analytics":{"endpoint":"/i/v0/e/"},"elementsChainAsString":true,`+
		`"errorTracking":{"autocaptureExceptions":true,"suppressionRules":[]},"logs":{"captureConsoleLogs":true},"heatmaps":true,`+
		`"surveys":false,"productTours":false,"defaultIdentifiedOnly":true,"siteApps":[],`+
		`"sessionRecording":{"endpoint":"/s/","consoleLogRecordingEnabled":true,"recorderVersion":"v2","sampleRate":null,`+
		`"minimumDurationMilliseconds":null,"linkedFlag":null,"networkPayloadCapture":{"recordHeaders":true,"recordBody":false},`+
		`"masking":null,"urlTriggers":[],"urlBlocklist":[],"eventTriggers":[],"triggerMatchType":null,"scriptConfig":null}}`, token)
}

// static serves PostHog's public scripts, fetched once and kept in the cache folder.
func (s *sink) static(r *http.Request, h http.Header) answer {
	file := filepath.Join(s.cache, filepath.FromSlash(filepath.Clean(r.URL.Path)))
	b, err := os.ReadFile(file)
	if err != nil {
		resp, err := s.client.Get(s.assets + r.URL.EscapedPath())
		if err != nil {
			return answer{err: err.Error()}
		}
		defer resp.Body.Close()
		if b, err = io.ReadAll(resp.Body); err != nil {
			return answer{err: err.Error()}
		}
		if resp.StatusCode != http.StatusOK {
			return answer{status: resp.StatusCode, header: h, body: b}
		}
		if err := os.MkdirAll(filepath.Dir(file), 0o755); err == nil {
			_ = os.WriteFile(file, b, 0o644)
		}
	}
	h.Set("Content-Type", "application/javascript")
	h.Set("Cache-Control", "public, max-age=31536000, immutable")
	// The scripts are loaded with crossorigin, so any origin is allowed as the CDN does.
	h.Set("Access-Control-Allow-Origin", "*")
	h.Del("Access-Control-Allow-Credentials")
	return answer{status: http.StatusOK, header: h, body: b}
}
