package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
)

// fault makes the sink fail: Status instead of the normal answer, or no answer
// at all (Hang), on the intake path prefixes in Paths (empty: every path) and
// for the next Count requests (0: until cleared).
type fault struct {
	Status int      `json:"status"`
	Hang   bool     `json:"hang"`
	Count  int      `json:"count"`
	Paths  []string `json:"paths"`
}

type sink struct {
	mu    sync.Mutex
	fault fault
	n     atomic.Int64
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

// answer is the intake's: 202 with a request id, any origin allowed
// (project/kb/vendor-internals/datadog/wire-format/intake-and-batching.md).
func (s *sink) answer(r *http.Request) answer {
	h := http.Header{}
	h.Set("Access-Control-Allow-Origin", "*")
	h.Set("Cross-Origin-Resource-Policy", "cross-origin")
	if r.Method == http.MethodOptions {
		h.Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		h.Set("Access-Control-Allow-Headers", r.Header.Get("Access-Control-Request-Headers"))
		return answer{status: http.StatusOK, header: h}
	}
	path, _ := target(r.URL.Path, r.URL.RawQuery)
	h.Set("Content-Type", "application/json")
	if f, ok := s.takeFault(path); ok {
		if f.Hang {
			<-r.Context().Done()
			return answer{err: "hang"}
		}
		return answer{status: f.Status, header: h, body: []byte(`{"errors":["datadogtap sink configured to fail"]}`)}
	}
	if !strings.HasPrefix(path, "/api/v2/") {
		return answer{status: http.StatusNotFound, header: h, body: []byte(`{"errors":["not found"]}`)}
	}
	return answer{status: http.StatusAccepted, header: h, body: fmt.Appendf(nil, `{"request_id":"%032x"}`, s.n.Add(1))}
}
